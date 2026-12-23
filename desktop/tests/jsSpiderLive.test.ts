import { describe, expect, it } from 'vitest'
import { createFetchHttpClient } from '../src/core'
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

// The rule imports TVBox's built-in assets:// Cheerio/CryptoJS modules. MacBox
// supplies those exact names from pinned local packages; no repository fallback
// or third-party asset host is involved.
const httpClient = createFetchHttpClient({ maxBytes: 2 * 1024 * 1024 })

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
