import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '/unused', getName: () => 'MacBox' } }))

import { HttpClient, HttpResponse, parseTVBoxConfigText } from '../src/core'
import { normalizeStoredConfig } from '../src/main/configCatalog'
import { StateStore, type PersistedState } from '../src/main/store'

const encoder = new TextEncoder()

function response(body: string, status = 200): HttpResponse {
  return { status, body: encoder.encode(body) }
}

function unusedNetworkClient(): HttpClient {
  return {
    async send() {
      throw new Error('本地配置测试不应访问网络')
    }
  }
}

describe('configuration catalog management', () => {
  let stateDir: string
  const previousStateDir = process.env.MACBOX_STATE_DIR
  const previousDefaults = process.env.MACBOX_DISABLE_AUTO_DEFAULTS

  beforeEach(async () => {
    stateDir = await mkdtemp(path.join(os.tmpdir(), 'macbox-config-catalog-'))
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

  it('persists a remote tree, preserves cache and authorization on refresh, and cleans up on removal', async () => {
    const rootURL = 'https://configs.example.test/root'
    const jsURL = 'https://configs.example.test/js-child'
    const cmsURL = 'https://configs.example.test/cms-child'
    let failJS = false
    const requested: string[] = []
    const client: HttpClient = {
      async send(request) {
        requested.push(request.url)
        if (request.url === rootURL) {
          return response(JSON.stringify({
            name: '远程目录',
            urls: [
              { name: 'JS 子配置', url: './js-child' },
              { name: 'CMS 子配置', url: './cms-child' }
            ]
          }))
        }
        if (request.url === jsURL) {
          if (failJS) return response('upstream failed', 500)
          return response(JSON.stringify({
            sites: [{ key: 'public-js', name: '公开 JS', type: 3, api: './rule.js', searchable: 1 }]
          }))
        }
        if (request.url === cmsURL) {
          return response(JSON.stringify({
            sites: [{ key: 'cms', name: 'CMS 站点', type: 1, api: 'https://cms.example.test/api.php/provide/vod/' }]
          }))
        }
        throw new Error(`Unexpected request ${request.url}`)
      }
    }
    const factory = () => client
    const store = new StateStore(factory)
    await store.init()
    await store.addRemoteConfig(rootURL)

    const initial = store.bootstrapPayload()
    expect(initial.configs.map((config) => [config.name, config.kind, config.origin])).toEqual([
      ['远程目录', 'repository', 'remote'],
      ['JS 子配置', 'remote', 'remote'],
      ['CMS 子配置', 'remote', 'remote']
    ])
    expect(initial.configs[1].parentId).toBe(initial.configs[0].id)
    expect(initial.configs[2].parentId).toBe(initial.configs[0].id)
    const rootID = initial.configs[0].id
    const jsSite = initial.sites.find((site) => site.name === '公开 JS')!
    expect(jsSite.spiderEnabled).toBe(false)
    expect(jsSite.capabilities).toMatchObject({
      operations: { browse: 'runtime-dependent', search: 'runtime-dependent' }
    })
    expect(store.scopedSearchInputs().repositories.find((source) => source.id === jsSite.id)).toMatchObject({
      searchAvailable: false
    })
    await store.setSpiderEnabled(jsSite.id, true)
    expect(store.scopedSearchInputs().repositories.find((source) => source.id === jsSite.id)).toMatchObject({
      searchAvailable: true
    })
    await store.selectSite(jsSite.id)

    const persisted = JSON.parse(
      await readFile(path.join(stateDir, 'desktop-state.json'), 'utf8')
    ) as PersistedState
    expect(persisted.version).toBe(1)
    expect(persisted.configs).toHaveLength(3)
    expect(persisted.configs[0].rawContent).toContain('远程目录')
    for (const config of persisted.configs) {
      for (const site of config.sites) expect(site).not.toHaveProperty('capabilities')
    }
    expect(persisted.preferences?.enabledSpiderSiteIds).toEqual([jsSite.id])

    const restored = new StateStore(factory)
    await restored.init()
    expect(restored.isSpiderEnabled(jsSite.id)).toBe(true)
    await restored.setConfigEnabled(rootID, false)
    expect(restored.bootstrapPayload().sites).toEqual([])
    await restored.setConfigEnabled(rootID, true)
    await restored.selectSite(jsSite.id)

    failJS = true
    await restored.refreshConfigs()
    const refreshed = restored.bootstrapPayload()
    const failedChild = refreshed.configs.find((config) => config.name === 'JS 子配置')!
    expect(failedChild.lastError).toContain('500')
    expect(refreshed.sites.find((site) => site.id === jsSite.id)).toMatchObject({
      name: '公开 JS',
      spiderEnabled: true
    })
    expect(refreshed.selectedSiteId).toBe(jsSite.id)
    expect(restored.isSpiderEnabled(jsSite.id)).toBe(true)

    await restored.removeConfig(rootID)
    expect(restored.bootstrapPayload().configs).toEqual([])
    expect(restored.bootstrapPayload().sites).toEqual([])
    expect(restored.bootstrapPayload().preferences.enabledSpiderSiteIds).toEqual([])
    expect(requested).toEqual([
      rootURL, jsURL, cmsURL,
      rootURL, jsURL, cmsURL
    ])
  })

  it('uses the same tree/cache lifecycle for local files without JSON suffixes', async () => {
    const rootPath = path.join(stateDir, 'catalog.cfg')
    const childPath = path.join(stateDir, 'child.cfg')
    await writeFile(rootPath, JSON.stringify({
      name: '本地目录',
      urls: [{ name: '本地子配置', url: './child.cfg' }]
    }))
    await writeFile(childPath, `{
      // JSONC remains content-driven regardless of the filename suffix.
      "sites": [{"key":"local","name":"本地 CMS","type":1,"api":"https://cms.example.test/api.php/provide/vod/"}]
    }`)

    const store = new StateStore(unusedNetworkClient)
    await store.init()
    await store.importLocalConfig(rootPath)
    const initial = store.bootstrapPayload()
    expect(initial.configs).toHaveLength(2)
    expect(initial.configs[0]).toMatchObject({ name: '本地目录', kind: 'repository', origin: 'local' })
    expect(initial.configs[1]).toMatchObject({ name: '本地子配置', kind: 'local', parentId: initial.configs[0].id })
    expect(initial.sites).toHaveLength(1)
    const cachedSite = initial.sites[0]

    await writeFile(childPath, '<html>temporary upstream error</html>')
    await store.refreshConfigs()
    const refreshed = store.bootstrapPayload()
    expect(refreshed.configs[1].lastError).toContain('HTML')
    expect(refreshed.sites).toHaveLength(1)
    expect(refreshed.sites[0].id).toBe(cachedSite.id)
    expect(refreshed.sites[0].name).toBe('本地 CMS')
  })

  it('keeps source IDs and authorization when refresh reorders and renames entries', async () => {
    const configPath = path.join(stateDir, 'reorder.json')
    const js = { key: 'public-js', name: '原始 JS', type: 3, api: './rule.js', searchable: 1 }
    const cms = { key: 'cms', name: 'CMS', type: 1, api: 'https://cms.example.test/api.php/provide/vod/' }
    await writeFile(configPath, JSON.stringify({ sites: [js, cms] }))

    const store = new StateStore(unusedNetworkClient)
    await store.init()
    await store.importLocalConfig(configPath)
    const initial = store.bootstrapPayload()
    const initialJS = initial.sites.find((site) => site.key === js.key)!
    const initialCMS = initial.sites.find((site) => site.key === cms.key)!
    await store.setSpiderEnabled(initialJS.id, true)
    await store.selectSite(initialJS.id)
    await store.updatePreferences({ searchSourceIds: [initialJS.id] })

    await writeFile(configPath, JSON.stringify({ sites: [cms, { ...js, name: '改名 JS' }] }))
    await store.refreshConfigs()
    const refreshed = store.bootstrapPayload()
    const refreshedJS = refreshed.sites.find((site) => site.key === js.key)!
    const refreshedCMS = refreshed.sites.find((site) => site.key === cms.key)!
    expect(refreshed.sites.map((site) => site.key)).toEqual([cms.key, js.key])
    expect(refreshedJS).toMatchObject({
      id: initialJS.id,
      name: '改名 JS',
      spiderEnabled: true
    })
    expect(refreshedCMS.id).toBe(initialCMS.id)
    expect(refreshed.selectedSiteId).toBe(initialJS.id)
    expect(refreshed.preferences.searchSourceIds).toEqual([initialJS.id])
  })
})

it('preserves an Android object ext and restores it only for the same rule and JAR', () => {
  const ext = { categories: ['电影', '剧集'], page: 1, flags: { live: false } }
  const rawContent = JSON.stringify({ spider: './rules.jar', sites: [
    { type: 3, key: 'fixture', api: 'csp_XBPQ', ext }
  ] })
  const site = parseTVBoxConfigText(rawContent).sites[0]
  expect(site.ext).toBe(JSON.stringify(ext))
  const missing = { ...site, ext: undefined }
  const restore = (entry: typeof site) => normalizeStoredConfig({ id: 'fixture', rawContent, sites: [entry] }).sites[0]
  expect(restore(missing).ext).toBe(JSON.stringify(ext))
  expect(restore({ ...missing, jar: './other.jar' }).ext).toBeUndefined()
  expect(restore({ ...missing, key: 'other' }).ext).toBeUndefined()
  expect(restore({ ...missing, api: 'csp_Other' }).ext).toBeUndefined()
  expect(restore({ ...missing, ext: 'explicit' }).ext).toBe('explicit')
})

it('recovers missing Python ext only from the same raw site, including legacy records', () => {
  const ext = { site: ['https://example.test'] }
  const rawContent = JSON.stringify({ sites: [{ type: 3, key: 'py', name: 'Fixture', api: './fixture.py', ext }] })
  const site = parseTVBoxConfigText(rawContent).sites[0]
  const restore = (entry: typeof site) => normalizeStoredConfig({ id: 'fixture', rawContent, sites: [entry] }).sites[0]
  const missing = { ...site, ext: undefined }
  expect(restore(missing).ext).toBe(JSON.stringify(ext))
  expect(restore({ ...missing, compatibility: { kind: 'huyaLive', baseURL: 'https://www.huya.com/' } }))
    .toMatchObject({ compatibility: { kind: 'pythonSpider' }, ext: JSON.stringify(ext) })
  expect(restore({ ...missing, key: 'other' }).ext).toBeUndefined()
  expect(restore({ ...missing, api: './other.py' }).ext).toBeUndefined()
  expect(restore({ ...site, ext: 'explicit' }).ext).toBe('explicit')
  expect(missing.ext).toBeUndefined()
})
