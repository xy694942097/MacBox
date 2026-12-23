import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const testPaths = vi.hoisted(() => ({ homeDir: '/unused-home', userDataDir: '/unused-user-data' }))
vi.mock('electron', () => ({
  app: { getPath: () => testPaths.userDataDir, getName: () => 'MacBox' }
}))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  const mocked = { ...actual, homedir: () => testPaths.homeDir }
  return { ...mocked, default: mocked }
})

import { StateStore, type PersistedState, type StoredConfig } from '../src/main/store'
import { buildConfigDisplayInfo } from '../src/core/sourceLibrary'

describe('desktop local persistence protocol', () => {
  let stateDir: string
  let migrationDirs: string[] = []
  const previousStateDir = process.env.MACBOX_STATE_DIR
  const previousDefaults = process.env.MACBOX_DISABLE_AUTO_DEFAULTS

  beforeEach(async () => {
    stateDir = await mkdtemp(path.join(os.tmpdir(), 'macbox-persistence-'))
    migrationDirs = []
    process.env.MACBOX_STATE_DIR = stateDir
    delete process.env.MACBOX_DISABLE_AUTO_DEFAULTS
  })

  afterEach(async () => {
    if (previousStateDir === undefined) delete process.env.MACBOX_STATE_DIR
    else process.env.MACBOX_STATE_DIR = previousStateDir
    if (previousDefaults === undefined) delete process.env.MACBOX_DISABLE_AUTO_DEFAULTS
    else process.env.MACBOX_DISABLE_AUTO_DEFAULTS = previousDefaults
    await rm(stateDir, { recursive: true, force: true })
    await Promise.all(migrationDirs.map((directory) => rm(directory, { recursive: true, force: true })))
  })

  async function readPersistedState(): Promise<PersistedState> {
    return JSON.parse(await readFile(path.join(stateDir, 'desktop-state.json'), 'utf8')) as PersistedState
  }

  async function writePersistedState(state: PersistedState): Promise<void> {
    await writeFile(path.join(stateDir, 'desktop-state.json'), JSON.stringify(state, null, 2), 'utf8')
  }

  async function seedPersistedState(): Promise<PersistedState> {
    const store = new StateStore()
    await store.init()
    return readPersistedState()
  }

  function presetConfig(state: PersistedState): StoredConfig {
    const config = state.configs.find((item) => item.id === 'preset-default')
    if (!config) throw new Error('Missing preset-default fixture')
    return config
  }

  it('uses 内置 for fresh built-in state and its display name', async () => {
    const store = new StateStore()
    await store.init()
    const boot = store.bootstrapPayload()
    expect(boot.configs).toHaveLength(1)
    expect(boot.configs[0]).toMatchObject({ id: 'preset-default', name: '内置', kind: 'preset' })
    expect(buildConfigDisplayInfo(boot.configs, boot.preferences).get('preset-default')?.displayName).toBe('内置')

    const persisted = presetConfig(await readPersistedState())
    expect(persisted.name).toBe('内置')
    expect(JSON.parse(persisted.rawContent).name).toBe('内置')
  })

  it.each([
    '默认真实源（2026-12-21 实测）',
    '默认仓（2026-12-21 实测）',
    '默认真实源',
    '默认仓'
  ])('migrates and persists legacy built-in name %s without touching other state', async (legacyName) => {
    const state = await seedPersistedState()
    const preset = presetConfig(state)
    const originalPresetSites = preset.sites
    const raw = JSON.parse(preset.rawContent) as Record<string, unknown>
    raw.name = legacyName
    raw.migrationMarker = { keep: true }
    preset.name = legacyName
    preset.rawContent = JSON.stringify(raw)

    const otherConfig: StoredConfig = {
      ...preset,
      id: 'remote-other',
      name: '其他配置',
      kind: 'remote',
      url: 'https://example.com/other.json',
      rawContent: JSON.stringify({ name: '其他配置', migrationMarker: 'untouched' }),
      sites: preset.sites.map((site) => ({ ...site, compatibility: { ...site.compatibility } })),
      warnings: ['保留警告'],
      fetchedAt: '2026-12-20T00:00:00.000Z'
    }
    state.configs.push(otherConfig)
    state.preferences = {
      ...state.preferences!,
      accentTheme: 'teal',
      hiddenRepoIds: ['remote-other'],
      configAliases: { 'remote-other': '其他仓别名' }
    }
    state.playbackPreferences = { ...state.playbackPreferences, playbackRate: 1.25 }
    state.searchHistory = [{ keyword: '保留搜索', lastUsedAt: '2026-12-20T00:00:00.000Z' }]
    const selectedSiteId = state.selectedSiteId!
    state.playbackHistory = [{
      id: JSON.stringify([selectedSiteId, 'video-1', 0, 0]),
      siteId: selectedSiteId,
      videoId: 'video-1',
      sourceIndex: 0,
      episodeIndex: 0,
      siteName: '淘片采集',
      videoTitle: '保留播放',
      sourceName: '主线路',
      episodeTitle: '第 1 集',
      positionSeconds: 12,
      durationSeconds: 120,
      updatedAt: '2026-12-20T00:00:00.000Z',
      completed: false
    }]
    await writePersistedState(state)

    const restored = new StateStore()
    await restored.init()
    const persisted = await readPersistedState()
    const migrated = presetConfig(persisted)
    expect(migrated.name).toBe('内置')
    expect(JSON.parse(migrated.rawContent)).toEqual({ ...raw, name: '内置' })
    expect(migrated.sites).toEqual(originalPresetSites)
    expect(persisted.configs.find((config) => config.id === 'remote-other')).toEqual(otherConfig)
    expect(persisted.preferences).toEqual(state.preferences)
    expect(persisted.playbackPreferences).toEqual(state.playbackPreferences)
    expect(persisted.searchHistory).toEqual(state.searchHistory)
    expect(persisted.playbackHistory).toEqual(state.playbackHistory)
    expect(persisted.selectedSiteId).toBe(selectedSiteId)

    const boot = restored.bootstrapPayload()
    expect(buildConfigDisplayInfo(boot.configs, boot.preferences).get('preset-default')?.displayName).toBe('内置')
    const restarted = new StateStore()
    await restarted.init()
    expect(restarted.bootstrapPayload().configs.find((config) => config.id === 'preset-default')?.name).toBe('内置')
  })

  it('keeps a custom alias authoritative while migrating the legacy built-in name', async () => {
    const state = await seedPersistedState()
    const preset = presetConfig(state)
    const raw = JSON.parse(preset.rawContent) as Record<string, unknown>
    raw.name = '默认真实源（2026-12-21 实测）'
    preset.name = '默认真实源（2026-12-21 实测）'
    preset.rawContent = JSON.stringify(raw)
    state.preferences = {
      ...state.preferences!,
      configAliases: { 'preset-default': '我的默认仓' }
    }
    await writePersistedState(state)

    const store = new StateStore()
    await store.init()
    const boot = store.bootstrapPayload()
    const presetView = boot.configs.find((config) => config.id === 'preset-default')!
    const display = buildConfigDisplayInfo(boot.configs, boot.preferences).get('preset-default')
    expect(presetView.name).toBe('内置')
    expect(presetView.alias).toBe('我的默认仓')
    expect(display).toMatchObject({ displayName: '我的默认仓', originalName: '内置', alias: '我的默认仓' })

    const persisted = await readPersistedState()
    expect(persisted.preferences?.configAliases).toEqual({ 'preset-default': '我的默认仓' })
    expect(JSON.parse(presetConfig(persisted).rawContent).name).toBe('内置')
  })

  it('does not overwrite a custom non-legacy preset name or raw content', async () => {
    const state = await seedPersistedState()
    const preset = presetConfig(state)
    const rawContent = JSON.stringify({ name: '我的内容配置', custom: { keep: true } }, null, 2)
    preset.name = '我的自定义内置仓'
    preset.rawContent = rawContent
    await writePersistedState(state)

    const store = new StateStore()
    await store.init()
    const persisted = presetConfig(await readPersistedState())
    expect(persisted.name).toBe('我的自定义内置仓')
    expect(persisted.rawContent).toBe(rawContent)
  })

  it('leaves malformed preset raw content unchanged while migrating its legacy display name', async () => {
    const state = await seedPersistedState()
    const preset = presetConfig(state)
    preset.name = '默认仓（2026-12-21 实测）'
    preset.rawContent = '{not-json'
    await writePersistedState(state)

    const store = new StateStore()
    await store.init()
    const persisted = presetConfig(await readPersistedState())
    expect(persisted.name).toBe('内置')
    expect(persisted.rawContent).toBe('{not-json')
  })

  it('migrates warehouses, aliases, histories and preferences without rewriting legacy state', async () => {
    const first = new StateStore()
    await first.init()
    const selected = first.bootstrapPayload().sites.find((site) => site.id === first.bootstrapPayload().selectedSiteId)
    expect(selected).toBeDefined()
    await first.updatePreferences({
      configAliases: { 'preset-default': '我的默认仓' },
      accentTheme: 'teal',
      sidebarCollapsed: true
    })
    await first.updatePlaybackPreferences({ playbackRate: 1.5, volume: 0.75 })
    await first.recordSearch('持久化搜索')
    await first.savePlaybackProgress({
      siteId: selected!.id,
      siteName: selected!.name,
      videoId: 'persisted-video',
      videoTitle: '持久化影片',
      sourceIndex: 0,
      sourceName: '主线路',
      episodeIndex: 0,
      episodeTitle: '第 1 集',
      positionSeconds: 42,
      durationSeconds: 120
    })

    const currentFile = first.getStatePath()
    expect(path.basename(currentFile)).toBe('desktop-state.json')
    await rename(currentFile, path.join(stateDir, 'state.json'))
    const legacyBefore = await readFile(path.join(stateDir, 'state.json'), 'utf8')

    const restored = new StateStore()
    await restored.init()
    const boot = restored.bootstrapPayload()
    expect(boot.configs).toHaveLength(1)
    expect(boot.preferences.configAliases['preset-default']).toBe('我的默认仓')
    expect(boot.preferences.accentTheme).toBe('teal')
    expect(boot.preferences.sidebarCollapsed).toBe(true)
    expect(boot.playbackPreferences.playbackRate).toBe(1.5)
    expect(boot.playbackPreferences.volume).toBe(0.75)
    expect(boot.searchHistory.some((entry) => entry.keyword === '持久化搜索')).toBe(true)
    expect(boot.playbackHistory.some((entry) => entry.videoId === 'persisted-video' && entry.positionSeconds === 42)).toBe(true)
    expect(JSON.parse(await readFile(path.join(stateDir, 'desktop-state.json'), 'utf8')).version).toBe(1)
    expect(await readFile(path.join(stateDir, 'state.json'), 'utf8')).toBe(legacyBefore)
  })

  it('migrates index-based source IDs together with preferences and playback history', async () => {
    const state = await seedPersistedState()
    const preset = presetConfig(state)
    expect(preset.sites.length).toBeGreaterThan(1)
    const selectedIndex = preset.sites.findIndex((site) => site.compatibility.kind !== 'unsupported')
    const otherIndex = selectedIndex === 0 ? 1 : 0
    const legacyIds = preset.sites.map((site, index) =>
      `${preset.id}::${index}::${site.key}|${site.api}|${site.name}`
    )
    const selectedLegacyId = legacyIds[selectedIndex]
    const otherLegacyId = legacyIds[otherIndex]
    state.selectedSiteId = selectedLegacyId
    state.preferences = {
      ...state.preferences!,
      hiddenSiteIds: [otherLegacyId, 'unknown-site-id'],
      searchSourceIds: [selectedLegacyId],
      enabledSpiderSiteIds: legacyIds,
      siteOrderByRepo: { [preset.id]: [...legacyIds].reverse() }
    }
    state.playbackHistory = [{
      id: JSON.stringify([selectedLegacyId, 'video-1', 0, 0]),
      siteId: selectedLegacyId,
      videoId: 'video-1',
      sourceIndex: 0,
      episodeIndex: 0,
      siteName: '旧源',
      videoTitle: '续播影片',
      sourceName: '主线路',
      episodeTitle: '第 1 集',
      positionSeconds: 12,
      durationSeconds: 120,
      updatedAt: '2026-12-20T00:00:00.000Z',
      completed: false
    }]
    await writePersistedState(state)

    const restored = new StateStore()
    await restored.init()
    const boot = restored.bootstrapPayload()
    const migratedIds = boot.sites.map((site) => site.id)
    const selectedId = migratedIds[selectedIndex]
    const otherId = migratedIds[otherIndex]
    expect(boot.selectedSiteId).toBe(selectedId)
    expect(selectedId).not.toBe(selectedLegacyId)
    expect(boot.preferences.hiddenSiteIds).toEqual([otherId, 'unknown-site-id'])
    expect(boot.preferences.searchSourceIds).toEqual([selectedId])
    expect(boot.preferences.enabledSpiderSiteIds).toEqual(migratedIds)
    expect(boot.preferences.siteOrderByRepo[preset.id]).toEqual([...migratedIds].reverse())
    expect(boot.playbackHistory[0]).toMatchObject({
      id: JSON.stringify([selectedId, 'video-1', 0, 0]),
      siteId: selectedId,
      videoTitle: '续播影片'
    })

    const persisted = await readPersistedState()
    expect(persisted.version).toBe(1)
    expect(persisted.selectedSiteId).toBe(selectedId)
    expect(persisted.preferences?.searchSourceIds).toEqual([selectedId])
    expect(persisted.playbackHistory[0].siteId).toBe(selectedId)

    const restarted = new StateStore()
    await restarted.init()
    expect(restarted.bootstrapPayload().sites.map((site) => site.id)).toEqual(migratedIds)
    expect(restarted.bootstrapPayload().preferences).toEqual(boot.preferences)
  })

  it('requires explicit per-source JS authorization and persists it', async () => {
    process.env.MACBOX_DISABLE_AUTO_DEFAULTS = '1'
    const configPath = path.join(stateDir, 'fixture.json')
    await writeFile(configPath, JSON.stringify({
      sites: [{ key: 'csp_public', name: '公开 JS', type: 3, api: './rule.js', searchable: 1 }]
    }))
    const store = new StateStore()
    await store.init()
    await store.importLocalConfig(configPath)
    const first = store.bootstrapPayload()
    const site = first.sites.find((item) => item.name === '公开 JS')!
    expect(site.compatibility.kind).toBe('jsSpider')
    expect(site.spiderEnabled).toBe(false)
    expect(first.selectedSiteId).toBeUndefined()
    expect(store.scopedSearchInputs().repositories.find((item) => item.id === site.id)?.searchAvailable).toBe(false)

    await store.setSpiderEnabled(site.id, true)
    await store.selectSite(site.id)
    expect(store.isSpiderEnabled(site.id)).toBe(true)
    expect(store.scopedSearchInputs().repositories.find((item) => item.id === site.id)?.searchAvailable).toBe(true)

    const restored = new StateStore()
    await restored.init()
    expect(restored.isSpiderEnabled(site.id)).toBe(true)
    expect(restored.bootstrapPayload().sites.find((item) => item.id === site.id)?.spiderEnabled).toBe(true)
    await restored.setSpiderEnabled(site.id, false)
    expect(restored.bootstrapPayload().selectedSiteId).toBeUndefined()
    expect(restored.scopedSearchInputs().repositories.find((item) => item.id === site.id)?.searchAvailable).toBe(false)
  })

  it('migrates Application Support state and credentials to ~/.macbox without deleting or overwriting', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'macbox-home-migration-'))
    migrationDirs.push(root)
    const homeDir = path.join(root, 'home')
    const previousDir = path.join(root, 'Library', 'Application Support', 'MacBox')
    await mkdir(previousDir, { recursive: true })
    process.env.MACBOX_STATE_DIR = previousDir
    const previous = new StateStore()
    await previous.init()
    await previous.updatePreferences({ configAliases: { 'preset-default': '迁移仓' } })
    await previous.recordSearch('迁移历史')
    const previousState = await readFile(path.join(previousDir, 'desktop-state.json'), 'utf8')
    await mkdir(path.join(previousDir, 'credentials'), { recursive: true })
    await writeFile(path.join(previousDir, 'credentials', 'quark.bin'), 'old-quark-ciphertext')
    await writeFile(path.join(previousDir, 'credentials', 'aliyun.bin'), 'old-aliyun-ciphertext')

    const existingCredentials = path.join(homeDir, '.macbox', 'credentials')
    await mkdir(existingCredentials, { recursive: true })
    await writeFile(path.join(existingCredentials, 'quark.bin'), 'current-quark-ciphertext')
    delete process.env.MACBOX_STATE_DIR
    testPaths.homeDir = homeDir
    testPaths.userDataDir = path.dirname(previousDir)

    const migrated = new StateStore()
    await migrated.init()
    expect(migrated.getStatePath()).toBe(path.join(homeDir, '.macbox', 'desktop-state.json'))
    expect(migrated.bootstrapPayload().preferences.configAliases['preset-default']).toBe('迁移仓')
    expect(migrated.bootstrapPayload().searchHistory.some((entry) => entry.keyword === '迁移历史')).toBe(true)
    expect(await readFile(path.join(existingCredentials, 'quark.bin'), 'utf8')).toBe('current-quark-ciphertext')
    expect(await readFile(path.join(existingCredentials, 'aliyun.bin'), 'utf8')).toBe('old-aliyun-ciphertext')
    expect(await readFile(path.join(previousDir, 'credentials', 'quark.bin'), 'utf8')).toBe('old-quark-ciphertext')
    expect(await readFile(path.join(previousDir, 'desktop-state.json'), 'utf8')).toBe(previousState)
  })

  it('does not fall back to Application Support when ~/.macbox state is malformed', async () => {
    process.env.MACBOX_DISABLE_AUTO_DEFAULTS = '1'
    const root = await mkdtemp(path.join(os.tmpdir(), 'macbox-invalid-new-state-'))
    migrationDirs.push(root)
    const homeDir = path.join(root, 'home')
    const previousDir = path.join(root, 'MacBox')
    process.env.MACBOX_STATE_DIR = previousDir
    const previous = new StateStore()
    await previous.init()
    await previous.recordSearch('不能回退到这条旧历史')

    const newStateFile = path.join(homeDir, '.macbox', 'desktop-state.json')
    await mkdir(path.dirname(newStateFile), { recursive: true })
    await writeFile(newStateFile, '{broken', 'utf8')
    delete process.env.MACBOX_STATE_DIR
    testPaths.homeDir = homeDir
    testPaths.userDataDir = path.dirname(previousDir)

    const current = new StateStore()
    await current.init()
    expect(current.bootstrapPayload().configs).toEqual([])
    expect(current.bootstrapPayload().searchHistory).toEqual([])
    expect(current.bootstrapPayload().stateWarning).toContain('状态文件损坏')
    expect(JSON.parse(await readFile(newStateFile, 'utf8')).configs).toEqual([])
  })
})
