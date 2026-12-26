import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '/unused', getName: () => 'MacBox' } }))

import type { HttpClient } from '../src/core'
import { StateStore } from '../src/main/store'

function unusedNetworkClient(): HttpClient {
  return {
    async send() {
      throw new Error('runtime support 测试不应访问网络')
    }
  }
}

describe('source runtime support', () => {
  let stateDir: string
  const previousStateDir = process.env.MACBOX_STATE_DIR
  const previousDefaults = process.env.MACBOX_DISABLE_AUTO_DEFAULTS

  beforeEach(async () => {
    stateDir = await mkdtemp(path.join(os.tmpdir(), 'macbox-runtime-support-'))
    process.env.MACBOX_STATE_DIR = stateDir
    process.env.MACBOX_DISABLE_AUTO_DEFAULTS = '1'
  })

  afterEach(async () => {
    if (previousStateDir === undefined) delete process.env.MACBOX_STATE_DIR
    else process.env.MACBOX_STATE_DIR = previousStateDir
    if (previousDefaults === undefined) delete process.env.MACBOX_DISABLE_AUTO_DEFAULTS
    else process.env.MACBOX_DISABLE_AUTO_DEFAULTS = previousDefaults
    await rm(stateDir, { recursive: true, force: true })
  })

  it('marks Windows Python unsupported and skips it in search and automatic selection', async () => {
    const configPath = path.join(stateDir, 'sources.json')
    await writeFile(configPath, JSON.stringify({
      name: '混合配置',
      sites: [
        { key: 'python', name: 'Python 源', type: 3, api: 'https://example.test/spider.py', searchable: 1 },
        { key: 'cms', name: 'CMS 源', type: 1, api: 'https://cms.example.test/api.php/provide/vod/', searchable: 1 }
      ]
    }))
    const store = new StateStore(unusedNetworkClient, 'win32')
    await store.init()
    await store.importLocalConfig(configPath)

    const initial = store.bootstrapPayload()
    const python = initial.sites.find((site) => site.key === 'python')!
    const cms = initial.sites.find((site) => site.key === 'cms')!
    expect(initial.selectedSiteId).toBe(cms.id)
    expect(python.runtimeSupport).toEqual({ supported: false, reason: 'Python Spider 当前仅支持 macOS' })
    expect(python.capabilities.operations).toEqual({
      categories: 'unsupported',
      browse: 'unsupported',
      search: 'unsupported',
      detail: 'unsupported',
      playback: 'unsupported'
    })
    expect(cms.runtimeSupport).toEqual({ supported: true })
    expect(initial.configs[0]).toMatchObject({ siteCount: 2, supportedCount: 2, unsupportedCount: 0 })
    expect(store.scopedSearchInputs().repositories.find((site) => site.id === python.id)?.searchAvailable).toBe(false)
    expect(store.scopedSearchInputs().repositories.find((site) => site.id === cms.id)?.searchAvailable).toBe(true)

    await expect(store.setSpiderEnabled(python.id, true)).rejects.toThrow('Python Spider 当前仅支持 macOS')
    // Selecting an unsupported source is allowed only to inspect its platform reason.
    await store.selectSite(python.id)
    expect(store.bootstrapPayload().selectedSiteId).toBe(python.id)

    // Simulate an authorization persisted on macOS before the same config is opened on Windows.
    await store.updatePreferences({ enabledSpiderSiteIds: [python.id] })
    const enabled = store.bootstrapPayload()
    expect(enabled.sites.find((site) => site.id === python.id)).toMatchObject({
      spiderEnabled: true,
      runtimeSupport: { supported: false, reason: 'Python Spider 当前仅支持 macOS' }
    })
    expect(store.scopedSearchInputs().repositories.find((site) => site.id === python.id)?.searchAvailable).toBe(false)
    expect(enabled.configs[0]).toMatchObject({ siteCount: 2, supportedCount: 2, unsupportedCount: 0 })

    const macStore = new StateStore(unusedNetworkClient, 'darwin')
    await macStore.init()
    const macPython = macStore.bootstrapPayload().sites.find((site) => site.id === python.id)!
    expect(macPython).toMatchObject({ spiderEnabled: true, runtimeSupport: { supported: true } })
    expect(macStore.scopedSearchInputs().repositories.find((site) => site.id === python.id)?.searchAvailable).toBe(true)
    await macStore.selectSite(python.id)
    expect(macStore.bootstrapPayload().selectedSiteId).toBe(python.id)
  })
})
