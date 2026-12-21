import { describe, expect, it } from 'vitest'
import { createFetchHttpClient, type HttpClient } from '../src/core'
import { JSSpiderService, type JSSpiderTarget } from '../src/main/jsSpider'

const enabled = process.env.MACBOX_LIVE_SPIDER === '1'
const configURL = 'https://raw.githubusercontent.com/ccnuzw/tvbox/73bac3cf36a3fd3411fdad94d0d8fa736a8fac08/dianshi.json'
const publicTarget: JSSpiderTarget = {
  siteId: 'public-drpy2-caiji',
  name: '公开采集 drpy2 只读验证',
  api: './lib/drpy2.min.js',
  ext: './js/caiji.js',
  configURL
}

// The rule imports TVBox's built-in assets:// Cheerio/CryptoJS modules, which
// are absent from the configuration repository. This opt-in test explicitly
// maps only those requests to pinned plain-JavaScript canonical TVBox assets.
// Production has no implicit third-party dependency fallback.
const sourceRoot = new URL('.', configURL).toString()
const assetRoot = 'https://raw.githubusercontent.com/takagen99/Box/1398df9e517205d996df40a7d3b369b3c272f8f9/app/src/main/assets/js/lib/'
const assetURLs = new Map([
  [`${sourceRoot}js/lib/cheerio.min.js`, `${assetRoot}cheerio.min.js`],
  [`${sourceRoot}js/lib/crypto-js.js`, `${assetRoot}crypto-js.js`]
])
const fetchClient = createFetchHttpClient({ maxBytes: 2 * 1024 * 1024 })
const httpClient: HttpClient = {
  send(request) {
    return fetchClient.send({ ...request, url: assetURLs.get(request.url) ?? request.url })
  }
}

// Explicit opt-in executes public remote JavaScript only inside JSSpiderService's
// fresh QuickJS/WASM sandbox. No credentials, playback URLs or page bodies are logged.
describe('public drpy2 Spider read-only smoke', () => {
  it.skipIf(!enabled)('loads home, search and detail through the bounded sandbox', async () => {
    const service = new JSSpiderService({ httpClient })
    const categories = await service.categories(publicTarget)
    const home = await service.videos(publicTarget, undefined, 1)
    const search = await service.search(publicTarget, '电影', 1)
    const first = search.items[0] ?? home.items[0]
    expect(categories.length).toBeGreaterThan(0)
    expect(home.items.length + search.items.length).toBeGreaterThan(0)
    expect(first).toBeDefined()
    const detail = await service.detail(publicTarget, first!.id)
    expect(detail.summary.id).toBeTruthy()
    expect(detail.summary.name).toBeTruthy()
    console.log('public drpy2 counts', {
      categories: categories.length,
      home: home.items.length,
      search: search.items.length,
      playSources: detail.playSources.length
    })
  }, 120_000)
})
