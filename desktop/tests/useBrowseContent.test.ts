// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CMSCategory, CMSPage } from '../src/core/cmsModels'
import { deriveSourceCapabilities } from '../src/core/sourceCapabilities'
import type { ScopedSearchResult } from '../src/core/scopedSearch'
import type { SiteView } from '../src/shared/ipc'
import { useBrowseContent } from '../src/renderer/src/useBrowseContent'

const api = vi.hoisted(() => {
  const macbox = {
    cmsCategories: vi.fn(),
    cmsVideos: vi.fn(),
    cmsSearchScoped: vi.fn(),
    cancelScopedSearch: vi.fn().mockResolvedValue(undefined)
  }
  Object.assign(window, { macbox })
  return macbox
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type BrowseContent = ReturnType<typeof useBrowseContent>

let current: BrowseContent

function Probe(props: Parameters<typeof useBrowseContent>[0]): null {
  current = useBrowseContent(props)
  return null
}

function makeSite(id: string, kind: 'appleCMSJSON' | 'jsSpider'): SiteView {
  const source = {
    searchable: true,
    quickSearch: false,
    filterable: false,
    compatibility: kind === 'jsSpider'
      ? { kind }
      : { kind, baseURL: `https://${id}.example.com/api/` }
  }
  return {
    id,
    configId: 'config-a',
    configName: '测试仓',
    key: id,
    name: id,
    api: 'fixture',
    ...source,
    compatibility: source.compatibility as SiteView['compatibility'],
    capabilities: deriveSourceCapabilities(source as never),
    runtimeSupport: { supported: true },
    ...(kind === 'jsSpider' ? { spiderEnabled: true } : {})
  }
}

const cmsSite = makeSite('site-a', 'appleCMSJSON')
const otherCmsSite = makeSite('site-b', 'appleCMSJSON')
const spiderSite = makeSite('site-spider', 'jsSpider')
const categories: CMSCategory[] = [{ id: '1', name: '电影' }, { id: '2', name: '电视剧' }]
const page = (ids: string[], pageNumber = 1): CMSPage => ({
  items: ids.map((id) => ({ id, name: id })),
  page: pageNumber,
  pageCount: 3
})
const emptySearch: ScopedSearchResult = { items: [], page: 1, pageCount: 1, failures: [], searchedRepositoryCount: 1 }

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** Lets pending promises and the effects they trigger run to completion. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function mount(site: SiteView): Promise<void> {
  await act(async () => {
    root.render(createElement(Probe, {
      selectedSite: site,
      effectiveSourceIds: [site.id],
      effectiveSourceKey: site.id,
      searchSourceCount: 1,
      reloadKey: 0,
      onShowBrowse: () => undefined,
      onSearchCommitted: () => undefined
    }))
  })
  await settle()
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.clearAllMocks()
  api.cmsCategories.mockResolvedValue(categories)
  api.cmsVideos.mockResolvedValue(page(['home-1']))
  api.cmsSearchScoped.mockResolvedValue(emptySearch)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('useBrowseContent category request failures', () => {
  it('keeps the failure reason and recovers through retry', async () => {
    api.cmsCategories.mockRejectedValueOnce(new Error('Spider 脚本下载失败：HTTP 404'))
    await mount(cmsSite)

    expect(current.categoriesError).toBe('Spider 脚本下载失败：HTTP 404')
    expect(current.categories).toEqual([])
    // A failed category request does not fail the video list.
    expect(current.listError).toBeUndefined()
    expect(current.listPage?.items).toHaveLength(1)

    await act(async () => current.retryCategories())
    await settle()

    expect(current.categoriesError).toBeUndefined()
    expect(current.categories).toEqual(categories)
    expect(api.cmsCategories).toHaveBeenCalledTimes(2)
  })

  it('never requests categories for a source kind that cannot list them', async () => {
    const unsupported = {
      ...cmsSite,
      compatibility: {
        kind: 'unsupported',
        reason: { kind: 'xmlCMS', code: 'XML_CMS', message: 'XML is unsupported' }
      } as SiteView['compatibility'],
      capabilities: deriveSourceCapabilities({
        searchable: true,
        compatibility: { kind: 'unsupported', reason: { kind: 'xmlCMS', code: 'XML_CMS', message: 'x' } }
      } as never)
    }
    await mount(unsupported)

    expect(current.categoriesSupported).toBe(false)
    expect(current.categoriesError).toBeUndefined()
    expect(api.cmsCategories).not.toHaveBeenCalled()
  })

  it('does not browse a runtime-unsupported Python source even if previously enabled', async () => {
    const unsupportedPython: SiteView = {
      ...spiderSite,
      compatibility: { kind: 'pythonSpider' },
      capabilities: deriveSourceCapabilities({
        searchable: true,
        compatibility: { kind: 'pythonSpider' }
      }, 'win32'),
      runtimeSupport: { supported: false, reason: 'Python Spider 当前仅支持 macOS' },
      spiderEnabled: true
    }
    await mount(unsupportedPython)

    expect(current.categoriesSupported).toBe(false)
    expect(current.latestSupported).toBe(false)
    expect(api.cmsCategories).not.toHaveBeenCalled()
    expect(api.cmsVideos).not.toHaveBeenCalled()
    expect(api.cmsSearchScoped).not.toHaveBeenCalled()
  })
})

describe('useBrowseContent source without a home list', () => {
  it('opens the first real category main answered with and keeps paging inside it', async () => {
    api.cmsVideos.mockImplementation(async (query: { categoryId?: string; page: number }) =>
      query.categoryId ? page([`${query.categoryId}-${query.page}`], query.page) : { ...page([]), fallbackCategory: categories[0] })
    await mount(spiderSite)

    expect(current.homeListUnavailable).toBe(true)
    expect(current.selectedCategoryId).toBe('1')
    expect(current.listPage?.items.map((item) => item.id)).toEqual(['1-1'])
    expect(current.latestSupported).toBe(false)
    expect(api.cmsVideos).toHaveBeenLastCalledWith({ siteId: 'site-spider', categoryId: '1', page: 1 })

    await act(async () => current.changePage(2))
    await settle()

    expect(current.selectedCategoryId).toBe('1')
    expect(current.listPage?.items.map((item) => item.id)).toEqual(['1-2'])
    expect(api.cmsVideos).toHaveBeenLastCalledWith({ siteId: 'site-spider', categoryId: '1', page: 2 })
  })

  it('stays on the named category when that category is empty too', async () => {
    api.cmsVideos.mockImplementation(async (query: { categoryId?: string }) =>
      query.categoryId ? page([]) : { ...page([]), fallbackCategory: categories[0] })
    await mount(spiderSite)

    expect(current.selectedCategoryId).toBe('1')
    expect(current.homeListUnavailable).toBe(true)
    expect(current.listPage?.items).toEqual([])
    expect(current.listError).toBeUndefined()
  })

  it('learns that a Spider source has no latest list when its home is empty', async () => {
    api.cmsVideos.mockResolvedValue({ ...page([]), fallbackCategory: undefined })
    await mount(spiderSite)

    expect(current.homeListUnavailable).toBe(false)
    expect(current.latestSupported).toBe(false)
    expect(current.listPage?.items).toEqual([])
  })

  it('learns that a Spider source has a latest list once its home loads', async () => {
    await mount(spiderSite)

    expect(current.homeListUnavailable).toBe(false)
    expect(current.latestSupported).toBe(true)
  })
})

describe('useBrowseContent empty search and failures', () => {
  it('leaves an empty search empty: no category, no fallback, no latest list claimed', async () => {
    await mount(cmsSite)
    api.cmsVideos.mockClear()

    await act(async () => current.selectKeyword('不存在的影片'))
    await settle()

    expect(current.searchKeyword).toBe('不存在的影片')
    expect(current.listPage?.items).toEqual([])
    expect(current.listError).toBeUndefined()
    expect(current.selectedCategoryId).toBe('')
    // The empty search page never triggers a browse request.
    expect(api.cmsVideos).not.toHaveBeenCalled()
  })

  it('keeps a failed list request as an error and retries it', async () => {
    api.cmsVideos.mockRejectedValueOnce(new Error('Spider 首页列表执行超时'))
    await mount(spiderSite)

    expect(current.listError).toBe('Spider 首页列表执行超时')
    expect(current.listPage).toBeNull()
    expect(current.listLoading).toBe(false)
    expect(current.latestSupported).toBe(false)

    await act(async () => current.retryList())
    await settle()

    expect(current.listError).toBeUndefined()
    expect(current.listPage?.items).toHaveLength(1)
  })

  it('keeps a failed home request as an error instead of switching to a category', async () => {
    api.cmsVideos.mockRejectedValue(new Error('首页接口超时'))
    await mount(spiderSite)

    expect(current.listError).toBe('首页接口超时')
    expect(current.homeListUnavailable).toBe(false)
    expect(current.selectedCategoryId).toBe('')
  })
})

describe('useBrowseContent late responses', () => {
  it('ignores categories of the previous source that arrive after switching', async () => {
    const late = deferred<CMSCategory[]>()
    api.cmsCategories.mockImplementation((siteId: string) =>
      siteId === 'site-a' ? late.promise : Promise.resolve([{ id: '9', name: '乙站分类' }]))
    await mount(cmsSite)
    api.cmsVideos.mockResolvedValue(page(['site-b-1']))
    await mount(otherCmsSite)
    await settle()

    expect(current.categories).toEqual([{ id: '9', name: '乙站分类' }])

    await act(async () => late.resolve([{ id: '1', name: '甲站分类' }]))
    await settle()

    expect(current.categories).toEqual([{ id: '9', name: '乙站分类' }])
    expect(current.categoriesError).toBeUndefined()
  })

  it('ignores a late category failure of the previous source', async () => {
    const late = deferred<CMSCategory[]>()
    api.cmsCategories.mockImplementation((siteId: string) =>
      siteId === 'site-a' ? late.promise : Promise.resolve(categories))
    await mount(cmsSite)
    await mount(otherCmsSite)
    await settle()

    await act(async () => late.reject(new Error('甲站分类加载失败')))
    await settle()

    expect(current.categories).toEqual(categories)
    expect(current.categoriesError).toBeUndefined()
  })

  it('ignores a list of the previous source that arrives after switching', async () => {
    const late = deferred<CMSPage>()
    api.cmsVideos.mockImplementation((query: { siteId: string }) =>
      query.siteId === 'site-a' ? late.promise : Promise.resolve(page(['site-b-1'])))
    await mount(cmsSite)
    await mount(otherCmsSite)
    await settle()

    expect(current.listPage?.items.map((item) => item.id)).toEqual(['site-b-1'])

    await act(async () => late.resolve(page(['site-a-1'])))
    await settle()

    expect(current.listPage?.items.map((item) => item.id)).toEqual(['site-b-1'])
  })

  it('drops the previous source fallback state when switching sources', async () => {
    api.cmsVideos.mockImplementation(async (query: { categoryId?: string }) =>
      query.categoryId ? page(['c']) : { ...page([]), fallbackCategory: categories[0] })
    await mount(spiderSite)
    expect(current.homeListUnavailable).toBe(true)

    api.cmsVideos.mockResolvedValue(page(['site-b-1']))
    await mount(otherCmsSite)
    await settle()

    expect(current.homeListUnavailable).toBe(false)
    expect(current.selectedCategoryId).toBe('')
    expect(current.listPage?.items.map((item) => item.id)).toEqual(['site-b-1'])
  })
})
