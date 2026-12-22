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

import { StateStore } from '../src/main/store'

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
    expect(store.scopedSearchInputs().repositories.find((item) => item.id === site.id)?.isSupported).toBe(false)

    await store.setSpiderEnabled(site.id, true)
    await store.selectSite(site.id)
    expect(store.isSpiderEnabled(site.id)).toBe(true)
    expect(store.scopedSearchInputs().repositories.find((item) => item.id === site.id)?.isSupported).toBe(true)

    const restored = new StateStore()
    await restored.init()
    expect(restored.isSpiderEnabled(site.id)).toBe(true)
    expect(restored.bootstrapPayload().sites.find((item) => item.id === site.id)?.spiderEnabled).toBe(true)
    await restored.setSpiderEnabled(site.id, false)
    expect(restored.bootstrapPayload().selectedSiteId).toBeUndefined()
    expect(restored.scopedSearchInputs().repositories.find((item) => item.id === site.id)?.isSupported).toBe(false)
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
