import { describe, expect, it, vi } from 'vitest'
import type { TVBoxSite } from '../src/core'
import { catalogPageHasMore } from '../src/core/catalog'
import { parseCatalogPage, parseSourceCategories } from '../src/core/catalogParsing'
import { huyaCategories } from '../src/core/huya'
import type { CMSCache } from '../src/main/cmsCache'
import { SourceGateway } from '../src/main/sourceGateway'
import { SourceLocator, type SourceLocatorStore } from '../src/main/sourceLocator'
import type { SourceRuntimeServices } from '../src/main/sourceRuntime'

interface SiteFixture {
  id: string
  kind: string
  baseURL?: string
}

function site({ id, kind, baseURL }: SiteFixture): TVBoxSite {
  return {
    key: id,
    name: `${id} name`,
    type: 3,
    api: `${id}.js`,
    compatibility: kind === 'appleCMSJSON'
      ? { kind, baseURL: baseURL ?? `https://${id}.example.test/api.php` }
      : { kind }
  } as unknown as TVBoxSite
}

function locatorFor(fixtures: SiteFixture[], enabledSpiderIds: string[] = []): SourceLocator {
  const enabled = new Set(enabledSpiderIds)
  const store: SourceLocatorStore = {
    findSite: vi.fn((siteId: string) => {
      const index = fixtures.findIndex((fixture) => fixture.id === siteId)
      if (index < 0) return undefined
      return {
        site: site(fixtures[index]),
        index,
        config: { url: 'https://config.example.test/tv.json', sourcePath: '/fixtures/tv.json' }
      }
    }) as unknown as SourceLocatorStore['findSite'],
    isSpiderEnabled: vi.fn((siteId: string) => enabled.has(siteId))
  }
  return new SourceLocator(store)
}

function cacheWith(overrides: Record<string, unknown>): CMSCache {
  return overrides as unknown as CMSCache
}

function servicesWith(overrides: Record<string, unknown>): SourceRuntimeServices {
  return overrides as unknown as SourceRuntimeServices
}

function emptyCache(): Record<string, unknown> {
  return {
    getCategories: vi.fn().mockResolvedValue(undefined),
    setCategories: vi.fn().mockResolvedValue(true),
    getVideos: vi.fn().mockResolvedValue(undefined),
    setVideos: vi.fn().mockResolvedValue(true),
    getSearch: vi.fn().mockResolvedValue(undefined),
    setSearch: vi.fn().mockResolvedValue(true)
  }
}

describe('Catalog models and tolerant parsing', () => {
  it('keeps source-defined categories and opaque resource metadata without global type inference', () => {
    const categories = parseSourceCategories(JSON.stringify({
      class: [
        { type_id: 'romance-local', type_name: '爱情片' },
        { type_id: 'action-local', type_name: '动作片' },
        { type_id: 'live-match', type_name: '赛事直播' }
      ]
    }))
    expect(categories).toEqual([
      { id: 'romance-local', name: '爱情片' },
      { id: 'action-local', name: '动作片' },
      { id: 'live-match', name: '赛事直播' }
    ])

    const page = parseCatalogPage(JSON.stringify({
      page: 3,
      pagecount: 9,
      total: 81,
      limit: 10,
      list: [{ vod_id: 'v1', vod_name: '源内资源', type_name: '爱情片', type_id: 'romance-local' }]
    }))
    expect(page.items[0]).toMatchObject({
      id: 'v1',
      name: '源内资源',
      typeName: '爱情片',
      categoryId: 'romance-local'
    })
    expect(page.items[0]).not.toHaveProperty('kind')
    expect(page).toMatchObject({ page: 3, pageCount: 9, total: 81, limit: 10 })
    expect(catalogPageHasMore(page)).toBe(true)
  })
})

describe('source Catalog behavior', () => {
  it('isolates Apple CMS categories by source and preserves browse/search pagination and cancellation', async () => {
    const fixtures: SiteFixture[] = [
      { id: 'cms-a', kind: 'appleCMSJSON' },
      { id: 'cms-b', kind: 'appleCMSJSON' }
    ]
    const categoriesA = [{ id: 'a-romance', name: '甲站爱情片' }]
    const categoriesB = [{ id: 'b-action', name: '乙站动作片' }]
    const browsePage = {
      items: [{ id: 'browse', name: '分类结果', typeName: '甲站爱情片', categoryId: 'a-romance' }],
      page: 2,
      pageCount: 4
    }
    const searchPage = { items: [{ id: 'search', name: '搜索结果' }], page: 3, pageCount: 5 }
    const cache = emptyCache()
    const fetchCategories = vi.fn(async (baseURL: string) => baseURL.includes('cms-a') ? categoriesA : categoriesB)
    const fetchVideos = vi.fn().mockResolvedValue(browsePage)
    const search = vi.fn().mockResolvedValue(searchPage)
    const gateway = new SourceGateway(
      locatorFor(fixtures),
      cacheWith(cache),
      servicesWith({ cms: { fetchCategories, fetchVideos, search } })
    )

    await expect(gateway.categories('cms-a')).resolves.toBe(categoriesA)
    await expect(gateway.categories('cms-b')).resolves.toBe(categoriesB)
    await expect(gateway.videos({ siteId: 'cms-a', categoryId: 'a-romance', page: 2 })).resolves.toBe(browsePage)
    const controller = new AbortController()
    await expect(gateway.search(
      { siteId: 'cms-a', keyword: '星海', page: 3 },
      controller.signal
    )).resolves.toBe(searchPage)

    expect(cache.getCategories).toHaveBeenNthCalledWith(1, 'https://cms-a.example.test/api.php')
    expect(cache.getCategories).toHaveBeenNthCalledWith(2, 'https://cms-b.example.test/api.php')
    expect(fetchVideos).toHaveBeenCalledWith('https://cms-a.example.test/api.php', 'a-romance', 2)
    expect(cache.getVideos).toHaveBeenCalledWith('https://cms-a.example.test/api.php', 'a-romance', 2)
    expect(search).toHaveBeenCalledWith('https://cms-a.example.test/api.php', '星海', 3, controller.signal)
    expect(cache.getSearch).toHaveBeenCalledWith('https://cms-a.example.test/api.php', '星海', 3)
  })

  it('treats Huya categories as live-room groupings and keeps room pagination uncached', async () => {
    const roomPage = {
      items: [{ id: '518518', name: '公开直播间', typeName: '英雄联盟', categoryId: '1' }],
      page: 2,
      pageCount: 3
    }
    const fetchVideos = vi.fn().mockResolvedValue(roomPage)
    const search = vi.fn().mockResolvedValue(roomPage)
    const gateway = new SourceGateway(
      locatorFor([{ id: 'huya', kind: 'huyaLive' }]),
      cacheWith({}),
      servicesWith({ huya: { fetchVideos, search } })
    )

    await expect(gateway.categories('huya')).resolves.toBe(huyaCategories)
    expect(huyaCategories).toContainEqual({ id: '1', name: '英雄联盟' })
    await expect(gateway.videos({ siteId: 'huya', categoryId: '1', page: 2 })).resolves.toBe(roomPage)
    await expect(gateway.search({ siteId: 'huya', keyword: '主播', page: 2 })).resolves.toBe(roomPage)
    expect(fetchVideos).toHaveBeenCalledWith('1', 2)
    expect(search).toHaveBeenCalledWith('主播', 2)
  })

  it('routes Wogg homepage/category discovery while preserving search cancellation', async () => {
    const sourceCategories = [{ id: '2', name: '玩偶剧集' }]
    const homePage = { items: [{ id: 'home', name: '首页推荐' }], page: 1, pageCount: 1 }
    const categoryPage = { items: [{ id: 'cloud', name: '云盘资源' }], page: 2, pageCount: 3 }
    const searchPage = { items: [{ id: 'cloud', name: '云盘资源' }], page: 1, pageCount: 1 }
    const categories = vi.fn().mockResolvedValue(sourceCategories)
    const videos = vi.fn(async (categoryId: string | undefined) => categoryId ? categoryPage : homePage)
    const search = vi.fn().mockResolvedValue(searchPage)
    const gateway = new SourceGateway(
      locatorFor([{ id: 'wogg', kind: 'woggCloud' }]),
      cacheWith({}),
      servicesWith({ wogg: { categories, videos, search } })
    )
    const controller = new AbortController()

    await expect(gateway.categories('wogg')).resolves.toBe(sourceCategories)
    await expect(gateway.videos({ siteId: 'wogg', categoryId: undefined, page: 1 })).resolves.toBe(homePage)
    await expect(gateway.videos({ siteId: 'wogg', categoryId: '2', page: 2 })).resolves.toBe(categoryPage)
    await expect(gateway.search(
      { siteId: 'wogg', keyword: '云盘', page: 7 },
      controller.signal
    )).resolves.toBe(searchPage)
    expect(videos).toHaveBeenNthCalledWith(1, undefined, 1)
    expect(videos).toHaveBeenNthCalledWith(2, '2', 2)
    expect(search).toHaveBeenCalledWith('云盘', controller.signal)
    expect(search.mock.calls[0]).toHaveLength(2)
  })

  it.each([
    { kind: 'jsSpider', serviceKey: 'jsSpider', categoryName: 'JS 源自定义分类' },
    { kind: 'androidSpider', serviceKey: 'cspSpider', categoryName: 'Android 源自定义分类' }
  ])('keeps $kind Catalog targets, source cache keys, pagination and cancellation', async (
    { kind, serviceKey, categoryName }
  ) => {
    const categories = [{ id: 'source-only', name: categoryName }]
    const browsePage = { items: [], page: 2, pageCount: 4 }
    const searchPage = { items: [], page: 3, pageCount: 6 }
    const cache = emptyCache()
    const runtime = {
      categories: vi.fn().mockResolvedValue(categories),
      videos: vi.fn().mockResolvedValue(browsePage),
      search: vi.fn().mockResolvedValue(searchPage)
    }
    const gateway = new SourceGateway(
      locatorFor([{ id: 'spider-source', kind }], ['spider-source']),
      cacheWith(cache),
      servicesWith({ [serviceKey]: runtime })
    )
    const controller = new AbortController()

    await expect(gateway.categories('spider-source')).resolves.toBe(categories)
    await expect(gateway.videos(
      { siteId: 'spider-source', categoryId: 'source-only', page: 2 }
    )).resolves.toBe(browsePage)
    await expect(gateway.search(
      { siteId: 'spider-source', keyword: '关键词', page: 3 },
      controller.signal
    )).resolves.toBe(searchPage)

    expect(cache.getCategories).toHaveBeenCalledWith('spider:spider-source')
    expect(cache.getVideos).toHaveBeenCalledWith('spider:spider-source', 'source-only', 2)
    expect(cache.getSearch).toHaveBeenCalledWith('spider:spider-source', '关键词', 3)
    expect(runtime.categories).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'spider-source' }))
    expect(runtime.videos).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'spider-source' }),
      'source-only',
      2
    )
    expect(runtime.search).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'spider-source' }),
      '关键词',
      3,
      controller.signal
    )
  })

  it.each([
    { kind: 'jsSpider', serviceKey: 'jsSpider', message: '该 JS Spider 尚未启用' },
    { kind: 'androidSpider', serviceKey: 'cspSpider', message: '该 Android Spider 尚未启用' }
  ])('requires per-source authorization before $kind categories and browse run', async (
    { kind, serviceKey, message }
  ) => {
    const cache = emptyCache()
    const runtime = { categories: vi.fn(), videos: vi.fn() }
    const gateway = new SourceGateway(
      locatorFor([{ id: 'unauthorized-spider', kind }]),
      cacheWith(cache),
      servicesWith({ [serviceKey]: runtime })
    )

    await expect(gateway.categories('unauthorized-spider')).rejects.toThrow(message)
    await expect(gateway.videos(
      { siteId: 'unauthorized-spider', categoryId: 'source-only', page: 1 }
    )).rejects.toThrow(message)
    expect(runtime.categories).not.toHaveBeenCalled()
    expect(runtime.videos).not.toHaveBeenCalled()
    expect(cache.setCategories).not.toHaveBeenCalled()
    expect(cache.setVideos).not.toHaveBeenCalled()
  })
})
