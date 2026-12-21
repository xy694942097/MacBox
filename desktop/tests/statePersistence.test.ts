import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))

import { StateStore } from '../src/main/store'

describe('desktop local persistence protocol', () => {
  let stateDir: string
  const previousStateDir = process.env.MACBOX_STATE_DIR
  const previousDefaults = process.env.MACBOX_DISABLE_AUTO_DEFAULTS

  beforeEach(async () => {
    stateDir = await mkdtemp(path.join(os.tmpdir(), 'macbox-persistence-'))
    process.env.MACBOX_STATE_DIR = stateDir
    delete process.env.MACBOX_DISABLE_AUTO_DEFAULTS
  })

  afterEach(async () => {
    if (previousStateDir === undefined) delete process.env.MACBOX_STATE_DIR
    else process.env.MACBOX_STATE_DIR = previousStateDir
    if (previousDefaults === undefined) delete process.env.MACBOX_DISABLE_AUTO_DEFAULTS
    else process.env.MACBOX_DISABLE_AUTO_DEFAULTS = previousDefaults
    await rm(stateDir, { recursive: true, force: true })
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

  it('does not reinterpret or overwrite an incompatible Swift state file', async () => {
    process.env.MACBOX_DISABLE_AUTO_DEFAULTS = '1'
    const legacy = JSON.stringify({ configurations: [], selection: null, didSeedDefaultSources: true })
    await writeFile(path.join(stateDir, 'state.json'), legacy, 'utf8')
    const store = new StateStore()
    await store.init()
    expect(store.bootstrapPayload().configs).toEqual([])
    expect(store.bootstrapPayload().stateWarning).toContain('旧版状态无法迁移')
    expect(await readFile(path.join(stateDir, 'state.json'), 'utf8')).toBe(legacy)
    expect(JSON.parse(await readFile(path.join(stateDir, 'desktop-state.json'), 'utf8')).configs).toEqual([])
  })
})
