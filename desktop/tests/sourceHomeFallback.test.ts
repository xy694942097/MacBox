import { describe, expect, it, vi } from 'vitest'
import type { HttpClient, HttpRequestInit, HttpResponse } from '../src/core'
import type { TVBoxSite } from '../src/core'
import type { CatalogPage } from '../src/core/catalog'
import { JSSpiderService, type JSSpiderTarget } from '../src/main/jsSpider'
import type { CspSpiderTarget } from '../src/main/cspSpider'
import type { CMSCache } from '../src/main/cmsCache'
import { SourceGateway } from '../src/main/sourceGateway'
import { SourceLocator, type SourceLocatorStore } from '../src/main/sourceLocator'
import type { SourceRuntimeServices } from '../src/main/sourceRuntime'

const encoder = new TextEncoder()

function fixtureClient(scripts: Record<string, string>): HttpClient {
  return {
    async send(request): Promise<HttpResponse> {
      const body = scripts[request.url]
      if (body === undefined) return { status: 404, body: encoder.encode(''), headers: {}, finalUrl: request.url }
      return {
        status: 200,
        body: encoder.encode(body),
        headers: { 'content-type': 'text/plain' },
        finalUrl: request.url
      }
    }
  }
}

function rule(code: string): { target: JSSpiderTarget; client: HttpClient } {
  return {
    target: { siteId: 'fixture', name: 'Fixture', api: 'https://fixture.test/rule.js' },
    client: fixtureClient({ 'https://fixture.test/rule.js': code })
  }
}

const categoryOnlyRule = `
  globalThis.spider = {
    home() { return { class: [{ type_id: '1', type_name: '电影' }] } },
    category(id, page) { return { list: [{ vod_id: id + page, vod_name: '分类影片' }] } }
  }
`

describe('JSSpiderService empty list answers', () => {
  it('reads a rule without homeVod() as a source with an empty home list', async () => {
    const { target, client } = rule(categoryOnlyRule)
    const service = new JSSpiderService({ httpClient: client })

    expect(await service.videos(target, undefined, 1)).toEqual({ items: [], page: 1, pageCount: 1 })
    // The rule still browses by category and by later unfiltered pages.
    expect((await service.videos(target, '1', 1)).items).toHaveLength(1)
    expect((await service.videos(target, undefined, 2)).items).toHaveLength(1)
  })

  it.each(['homeVod', 'category', 'search'] as const)('reads "{}" from %s as an empty page, not a broken response', async (method) => {
    const { target, client } = rule(`
      globalThis.spider = {
        home() { return { class: [] } },
        homeVod() { return {} },
        category() { return {} },
        search() { return {} }
      }
    `)
    const service = new JSSpiderService({ httpClient: client })
    const call = {
      homeVod: () => service.videos(target, undefined, 1),
      category: () => service.videos(target, '1', 1),
      search: () => service.search(target, '关键词', 1)
    }[method]

    expect(await call()).toEqual({ items: [], page: 1, pageCount: 1 })
  })

  it('still reports a rule answer without any list and a failing homeVod() as errors', async () => {
    const odd = rule(`
      globalThis.spider = {
        home() { return { class: [] } },
        homeVod() { return { unrelated: true } },
        search() { return { error: '搜索接口维护中' } }
      }
    `)
    const oddService = new JSSpiderService({ httpClient: odd.client })
    await expect(oddService.videos(odd.target, undefined, 1)).rejects.toThrow('响应缺少 list 数组')
    await expect(oddService.search(odd.target, '关键词', 1)).rejects.toThrow('搜索接口维护中')

    const failing = rule(`
      globalThis.spider = {
        home() { return { class: [] } },
        homeVod() { throw new Error('首页接口返回了异常数据') }
      }
    `)
    const failingService = new JSSpiderService({ httpClient: failing.client })
    await expect(failingService.videos(failing.target, undefined, 1)).rejects.toThrow('首页接口返回了异常数据')
  })
})

function jsSite(): TVBoxSite {
  return {
    key: 'fixture',
    name: 'Fixture',
    type: 3,
    api: 'fixture.js',
    compatibility: { kind: 'jsSpider' }
  } as unknown as TVBoxSite
}

/** In-memory stand-in for CMSCache that records what was written. */
function memoryCache(): CMSCache & { videos: Map<string, CatalogPage> } {
  const videos = new Map<string, CatalogPage>()
  const key = (categoryId: string | undefined, page: number) => `${categoryId ?? ''}/${page}`
  return {
    videos,
    async getVideos(_site: string, categoryId: string | undefined, page: number) {
      return videos.get(key(categoryId, page))
    },
    async setVideos(_site: string, categoryId: string | undefined, page: number, value: CatalogPage) {
      videos.set(key(categoryId, page), value)
      return true
    }
  } as unknown as CMSCache & { videos: Map<string, CatalogPage> }
}

const categories = [{ id: '1', name: '电影' }, { id: '2', name: '电视剧' }]

function gatewayWith(
  videos: ReturnType<typeof vi.fn>,
  cache = memoryCache(),
  sourceCategories = categories
): {
  gateway: SourceGateway
  videos: ReturnType<typeof vi.fn>
} {
  const locator = new SourceLocator({
    findSite: () => ({
      site: jsSite(),
      index: 0,
      config: { url: 'https://config.example.test/tv.json', sourcePath: '/fixtures/tv.json' }
    }),
    isSpiderEnabled: () => true
  } as unknown as SourceLocatorStore)
  const services = {
    jsSpider: {
      videos,
      categories: vi.fn().mockResolvedValue(sourceCategories)
    }
  } as unknown as SourceRuntimeServices
  return { gateway: new SourceGateway(locator, cache, services), videos }
}

const homePage = (count: number): CatalogPage => ({
  items: Array.from({ length: count }, (_, index) => ({ id: `home-${index}`, name: `首页影片 ${index}` })),
  page: 1,
  pageCount: 1
})

describe('JS Spider home list fallback', () => {
  it('opens on page 1 of the first real category when the home list is empty', async () => {
    const categoryPage = { items: [{ id: 'c1', name: '分类影片' }], page: 1, pageCount: 3 }
    const videos = vi.fn(async (_target: JSSpiderTarget, categoryId?: string): Promise<CatalogPage> =>
      categoryId ? categoryPage : homePage(0))
    const cache = memoryCache()
    const { gateway } = gatewayWith(videos, cache)

    const page = await gateway.videos({ siteId: 'js-source', categoryId: undefined, page: 1 })

    expect(page.items).toEqual(categoryPage.items)
    expect(page.fallbackCategory).toEqual({ id: '1', name: '电影' })
    expect(videos.mock.calls.map((call) => call[1])).toEqual([undefined, '1'])
    // The category page is cached on its own; the fallback hint is not upstream data.
    expect(cache.videos.get('1/1')).toEqual(categoryPage)
  })

  it('returns an empty page without a category hint when the source has no categories either', async () => {
    const videos = vi.fn().mockResolvedValue(homePage(0))
    const { gateway } = gatewayWith(videos, memoryCache(), [])

    const page = await gateway.videos({ siteId: 'js-source', categoryId: undefined, page: 1 })

    expect(page).toEqual(homePage(0))
    expect(videos).toHaveBeenCalledTimes(1)
  })

  it('still names the first category when that category is empty too', async () => {
    const videos = vi.fn().mockResolvedValue(homePage(0))
    const { gateway } = gatewayWith(videos)

    const page = await gateway.videos({ siteId: 'js-source', categoryId: undefined, page: 1 })

    expect(page.items).toEqual([])
    expect(page.fallbackCategory).toEqual({ id: '1', name: '电影' })
  })

  it('keeps a home list that has content and never asks for a category then', async () => {
    const videos = vi.fn().mockResolvedValue(homePage(2))
    const { gateway } = gatewayWith(videos)

    const page = await gateway.videos({ siteId: 'js-source', categoryId: undefined, page: 1 })

    expect(page).toEqual(homePage(2))
    expect(videos).toHaveBeenCalledTimes(1)
  })

  it('does not turn a failed home request or a failed first category into an empty page', async () => {
    const failingHome = vi.fn().mockRejectedValue(new Error('首页接口超时'))
    const homeGateway = gatewayWith(failingHome).gateway
    await expect(homeGateway.videos({ siteId: 'js-source', categoryId: undefined, page: 1 })).rejects.toThrow('首页接口超时')
    expect(failingHome).toHaveBeenCalledTimes(1)

    const failingCategory = vi.fn(async (_target: JSSpiderTarget, categoryId?: string): Promise<CatalogPage> => {
      if (categoryId === '1') throw new Error('分类接口 503')
      return homePage(0)
    })
    const categoryGateway = gatewayWith(failingCategory).gateway
    await expect(categoryGateway.videos({ siteId: 'js-source', categoryId: undefined, page: 1 })).rejects.toThrow('分类接口 503')
  })

  it('leaves category pages and later unfiltered pages on their own requests', async () => {
    const videos = vi.fn(async (_target: JSSpiderTarget, categoryId?: string, page = 1): Promise<CatalogPage> => ({
      items: [{ id: `${categoryId}-${page}`, name: '影片' }],
      page,
      pageCount: 2
    }))
    const { gateway } = gatewayWith(videos)

    const category = await gateway.videos({ siteId: 'js-source', categoryId: '2', page: 2 })
    const second = await gateway.videos({ siteId: 'js-source', categoryId: undefined, page: 2 })

    expect(category.fallbackCategory).toBeUndefined()
    expect(second.fallbackCategory).toBeUndefined()
    expect(videos.mock.calls.map((call) => [call[1], call[2]])).toEqual([['2', 2], [undefined, 2]])
  })

  it('does not answer a later unfiltered first page from a cached empty home without the fallback', async () => {
    const cache = memoryCache()
    cache.videos.set('/1', homePage(0))
    const videos = vi.fn().mockResolvedValue({ items: [{ id: 'c1', name: '分类影片' }], page: 1, pageCount: 1 })
    const { gateway } = gatewayWith(videos, cache)

    const page = await gateway.videos({ siteId: 'js-source', categoryId: undefined, page: 1 })

    expect(page.items).toHaveLength(1)
    expect(page.fallbackCategory).toEqual({ id: '1', name: '电影' })
    expect(videos.mock.calls.map((call) => call[1])).toEqual(['1'])
  })
})

function androidSite(): TVBoxSite {
  return {
    key: 'fixture',
    name: 'Fixture',
    type: 3,
    api: 'csp_Dm84',
    compatibility: { kind: 'androidSpider' }
  } as unknown as TVBoxSite
}

function androidGatewayWith(
  videos: ReturnType<typeof vi.fn>,
  sourceCategories = categories
): { gateway: SourceGateway; videos: ReturnType<typeof vi.fn> } {
  const locator = new SourceLocator({
    findSite: () => ({
      site: androidSite(),
      index: 0,
      config: { url: 'https://config.example.test/tv.json', sourcePath: '/fixtures/tv.json' }
    }),
    isSpiderEnabled: () => true
  } as unknown as SourceLocatorStore)
  const services = {
    cspSpider: {
      videos,
      categories: vi.fn().mockResolvedValue(sourceCategories)
    }
  } as unknown as SourceRuntimeServices
  return { gateway: new SourceGateway(locator, memoryCache(), services), videos }
}

describe('Android Spider home list fallback', () => {
  it('opens on page 1 of the first real category when the home list is empty', async () => {
    const categoryPage = { items: [{ id: 'c1', name: '分类影片' }], page: 1, pageCount: 3 }
    const videos = vi.fn(async (_target: CspSpiderTarget, categoryId?: string): Promise<CatalogPage> =>
      categoryId ? categoryPage : homePage(0))
    const { gateway } = androidGatewayWith(videos)

    const page = await gateway.videos({ siteId: 'csp-source', categoryId: undefined, page: 1 })

    expect(page.items).toEqual(categoryPage.items)
    expect(page.fallbackCategory).toEqual({ id: '1', name: '电影' })
    expect(videos.mock.calls.map((call) => call[1])).toEqual([undefined, '1'])
  })

  it('returns an empty page without a category hint when the source has no categories either', async () => {
    const videos = vi.fn().mockResolvedValue(homePage(0))
    const { gateway } = androidGatewayWith(videos, [])

    const page = await gateway.videos({ siteId: 'csp-source', categoryId: undefined, page: 1 })

    expect(page).toEqual(homePage(0))
    expect(videos).toHaveBeenCalledTimes(1)
  })

  it('keeps a home list that has content and never asks for a category then', async () => {
    const videos = vi.fn().mockResolvedValue(homePage(2))
    const { gateway } = androidGatewayWith(videos)

    const page = await gateway.videos({ siteId: 'csp-source', categoryId: undefined, page: 1 })

    expect(page).toEqual(homePage(2))
    expect(videos).toHaveBeenCalledTimes(1)
  })
})

describe('SourceGateway category request failures', () => {
  it('passes a failed category request to the caller instead of answering "no categories"', async () => {
    const locator = new SourceLocator({
      findSite: () => ({
        site: {
          key: 'fixture',
          name: 'Fixture',
          type: 3,
          api: 'https://cms.example.test/api.php',
          compatibility: { kind: 'appleCMSJSON', baseURL: 'https://cms.example.test/api.php' }
        } as unknown as TVBoxSite,
        index: 0,
        config: { url: 'https://config.example.test/tv.json', sourcePath: '/fixtures/tv.json' }
      }),
      isSpiderEnabled: () => true
    } as unknown as SourceLocatorStore)
    const services = { cms: { fetchCategories: vi.fn().mockRejectedValue(new Error('HTTP 502')) } } as unknown as SourceRuntimeServices
    const cache = memoryCache()
    const gateway = new SourceGateway(locator, cache, services)

    await expect(gateway.categories('cms')).rejects.toThrow('HTTP 502')
  })
})

it('uses the same cached first-category fallback for Python and checks authorization on cache hits', async () => {
  const cache = memoryCache()
  let enabled = true
  const locator = new SourceLocator({
    findSite: () => ({
      site: { ...jsSite(), api: 'fixture.py', compatibility: { kind: 'pythonSpider' } },
      index: 0, config: { url: 'https://config.example.test/tv.json' }
    }),
    isSpiderEnabled: () => enabled
  } as unknown as SourceLocatorStore)
  const videos = vi.fn(async (_target, id) => homePage(id ? 1 : 0))
  const gateway = new SourceGateway(locator, cache, {
    pythonSpider: { videos, categories: async () => categories }
  } as unknown as SourceRuntimeServices)
  const query = { siteId: 'py', categoryId: undefined, page: 1 }
  expect(await gateway.videos(query)).toEqual({ ...homePage(1), fallbackCategory: categories[0] })
  expect(cache.videos.get('1/1')).toEqual(homePage(1))
  expect(await gateway.videos(query)).toEqual({ ...homePage(1), fallbackCategory: categories[0] })
  expect(videos).toHaveBeenCalledTimes(2)
  enabled = false
  await expect(gateway.videos(query)).rejects.toThrow('尚未启用')
})
