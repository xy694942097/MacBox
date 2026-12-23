import { describe, expect, it, vi } from 'vitest'
import type { TVBoxSite } from '../src/core'
import { huyaCategories } from '../src/core/huya'
import type { CMSCache } from '../src/main/cmsCache'
import { SourceGateway } from '../src/main/sourceGateway'
import { SourceLocator, type SourceLocatorStore } from '../src/main/sourceLocator'
import type { SourceRuntimeServices } from '../src/main/sourceRuntime'

function site(kind: string): TVBoxSite {
  return {
    key: 'fixture',
    name: 'Fixture',
    type: 3,
    api: 'fixture.js',
    compatibility: kind === 'appleCMSJSON'
      ? { kind, baseURL: 'https://cms.example.test/api.php' }
      : { kind }
  } as unknown as TVBoxSite
}

function locatorFor(value: TVBoxSite, enabled = true): SourceLocator {
  const found = {
    site: value,
    index: 0,
    config: { url: 'https://config.example.test/tv.json', sourcePath: '/fixtures/tv.json' }
  }
  const store: SourceLocatorStore = {
    findSite: vi.fn(() => found) as unknown as SourceLocatorStore['findSite'],
    isSpiderEnabled: vi.fn(() => enabled)
  }
  return new SourceLocator(store)
}

function cacheWith(overrides: Record<string, unknown>): CMSCache {
  return overrides as unknown as CMSCache
}

function servicesWith(overrides: Record<string, unknown>): SourceRuntimeServices {
  return overrides as unknown as SourceRuntimeServices
}

describe('SourceLocator', () => {
  it('keeps per-source JS Spider authorization before target construction', () => {
    const locator = locatorFor(site('jsSpider'), false)
    expect(() => locator.resolveJSSpiderTarget('js-source')).toThrow(
      '该 JS Spider 尚未启用；请在源列表中明确启用后才会加载远程脚本'
    )
  })
})

describe('SourceGateway', () => {
  it('keeps Spider cache keys, trusted config targets and scoped-search cancellation', async () => {
    const result = { page: 2, list: [] }
    const search = vi.fn().mockResolvedValue(result)
    const getSearch = vi.fn().mockResolvedValue(undefined)
    const setSearch = vi.fn().mockResolvedValue(true)
    const gateway = new SourceGateway(
      locatorFor(site('jsSpider')),
      cacheWith({ getSearch, setSearch }),
      servicesWith({ jsSpider: { search } })
    )
    const controller = new AbortController()

    await expect(gateway.search(
      { siteId: 'js-source', keyword: 'keyword', page: 2 },
      controller.signal
    )).resolves.toBe(result)

    expect(getSearch).toHaveBeenCalledWith('spider:js-source', 'keyword', 2)
    expect(setSearch).toHaveBeenCalledWith('spider:js-source', 'keyword', 2, result)
    expect(search).toHaveBeenCalledWith({
      siteId: 'js-source',
      name: 'Fixture',
      api: 'fixture.js',
      ext: undefined,
      configURL: 'https://config.example.test/tv.json',
      configPath: '/fixtures/tv.json'
    }, 'keyword', 2, controller.signal)
  })

  it('routes Wogg homepage and category browsing after validating parameters', async () => {
    const home = { items: [], page: 1, pageCount: 1 }
    const category = { items: [], page: 2, pageCount: 3 }
    const videos = vi.fn(async (categoryId: string | undefined) => categoryId ? category : home)
    const gateway = new SourceGateway(
      locatorFor(site('woggCloud')),
      cacheWith({}),
      servicesWith({ wogg: { videos } })
    )

    await expect(gateway.videos({ siteId: 'wogg', categoryId: undefined, page: 1 })).resolves.toBe(home)
    await expect(gateway.videos({ siteId: 'wogg', categoryId: '2', page: 2 })).resolves.toBe(category)
    await expect(gateway.videos({ siteId: 'wogg', categoryId: 42, page: 'invalid' })).rejects.toThrow()
    expect(videos).toHaveBeenNthCalledWith(1, undefined, 1)
    expect(videos).toHaveBeenNthCalledWith(2, '2', 2)
    expect(videos).toHaveBeenCalledTimes(2)
  })

  it('keeps cache read/write failures non-fatal for live CMS loads', async () => {
    const categories = [{ id: '1', name: 'Movies' }]
    const fetchCategories = vi.fn().mockResolvedValue(categories)
    const gateway = new SourceGateway(
      locatorFor(site('appleCMSJSON')),
      cacheWith({
        getCategories: vi.fn().mockRejectedValue(new Error('read failed')),
        setCategories: vi.fn().mockRejectedValue(new Error('write failed'))
      }),
      servicesWith({ cms: { fetchCategories } })
    )

    await expect(gateway.categories('cms')).resolves.toBe(categories)
    expect(fetchCategories).toHaveBeenCalledWith('https://cms.example.test/api.php')
  })

  it('does not add an AbortSignal argument to ordinary CMS search', async () => {
    const search = vi.fn().mockResolvedValue({ page: 1, list: [] })
    const gateway = new SourceGateway(
      locatorFor(site('appleCMSJSON')),
      cacheWith({
        getSearch: vi.fn().mockResolvedValue(undefined),
        setSearch: vi.fn().mockResolvedValue(true)
      }),
      servicesWith({ cms: { search } })
    )

    await gateway.search({ siteId: 'cms', keyword: 'keyword', page: 1 })
    expect(search).toHaveBeenCalledWith('https://cms.example.test/api.php', 'keyword', 1)
  })

  it('routes Huya content operations to the native live adapter without caching', async () => {
    const page = { items: [], page: 2, pageCount: 3 }
    const detail = { summary: { id: '123', name: 'Room' }, playSources: [] }
    const fetchVideos = vi.fn().mockResolvedValue(page)
    const search = vi.fn().mockResolvedValue(page)
    const fetchDetail = vi.fn().mockResolvedValue(detail)
    const gateway = new SourceGateway(
      locatorFor(site('huyaLive')),
      cacheWith({}),
      servicesWith({ huya: { fetchVideos, search, fetchDetail } })
    )

    await expect(gateway.categories('huya')).resolves.toBe(huyaCategories)
    await expect(gateway.videos({ siteId: 'huya', categoryId: '1', page: 2 })).resolves.toBe(page)
    await expect(gateway.search({ siteId: 'huya', keyword: 'room', page: 2 })).resolves.toBe(page)
    await expect(gateway.detail({ siteId: 'huya', videoId: '123' })).resolves.toBe(detail)
    expect(fetchVideos).toHaveBeenCalledWith('1', 2)
    expect(search).toHaveBeenCalledWith('room', 2)
    expect(fetchDetail).toHaveBeenCalledWith('123')
  })

  it('routes Wogg search and detail while preserving scoped-search cancellation', async () => {
    const page = { items: [], page: 1, pageCount: 1 }
    const detail = { summary: { id: 'cloud', name: 'Cloud' }, playSources: [] }
    const categories = vi.fn().mockResolvedValue([{ id: '2', name: '玩偶剧集' }])
    const search = vi.fn().mockResolvedValue(page)
    const fetchDetail = vi.fn().mockResolvedValue(detail)
    const gateway = new SourceGateway(
      locatorFor(site('woggCloud')),
      cacheWith({}),
      servicesWith({ wogg: { categories, search, fetchDetail } })
    )
    const controller = new AbortController()

    await expect(gateway.categories('wogg')).resolves.toEqual([{ id: '2', name: '玩偶剧集' }])
    await expect(gateway.search(
      { siteId: 'wogg', keyword: 'cloud', page: 1 },
      controller.signal
    )).resolves.toBe(page)
    await expect(gateway.detail({ siteId: 'wogg', videoId: 'cloud' })).resolves.toBe(detail)
    expect(search).toHaveBeenCalledWith('cloud', controller.signal)
    expect(fetchDetail).toHaveBeenCalledWith('cloud')
  })

  it('keeps Android Spider authorization, cache keys and search argument order', async () => {
    const result = { items: [], page: 3, pageCount: 4 }
    const search = vi.fn().mockResolvedValue(result)
    const getSearch = vi.fn().mockResolvedValue(undefined)
    const setSearch = vi.fn().mockResolvedValue(true)
    const gateway = new SourceGateway(
      locatorFor(site('androidSpider')),
      cacheWith({ getSearch, setSearch }),
      servicesWith({ cspSpider: { search } })
    )
    const controller = new AbortController()

    await expect(gateway.search(
      { siteId: 'android-source', keyword: 'keyword', page: 3 },
      controller.signal
    )).resolves.toBe(result)

    expect(getSearch).toHaveBeenCalledWith('spider:android-source', 'keyword', 3)
    expect(setSearch).toHaveBeenCalledWith('spider:android-source', 'keyword', 3, result)
    expect(search).toHaveBeenCalledWith({
      siteId: 'android-source',
      name: 'Fixture',
      api: 'fixture.js',
      jar: undefined,
      spider: undefined,
      ext: undefined,
      configURL: 'https://config.example.test/tv.json',
      configPath: '/fixtures/tv.json'
    }, 'keyword', 3, controller.signal)
  })
})
