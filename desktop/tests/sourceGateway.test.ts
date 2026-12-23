import { describe, expect, it, vi } from 'vitest'
import type { TVBoxSite } from '../src/core'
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

  it('keeps Wogg browse rejection ahead of category parameter validation', async () => {
    const gateway = new SourceGateway(
      locatorFor(site('woggCloud')),
      cacheWith({}),
      servicesWith({})
    )
    await expect(gateway.videos({ siteId: 'wogg', categoryId: 42, page: 'invalid' })).rejects.toThrow(
      '玩偶哥哥源仅支持搜索，不支持分类列表浏览'
    )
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
})
