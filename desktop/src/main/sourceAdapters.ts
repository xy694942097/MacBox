import type { ResourceDetail, SiteCompatibility } from '../core'
import type { CatalogPage, SourceCategory } from '../core/catalog'
import { huyaCategories } from '../core/huya'
import type { CMSCategoryFilterFallback } from './categoryFilterFallback'
import type { JSSpiderTarget } from './jsSpider'
import type { CspSpiderTarget } from './cspSpider'
import type { CMSCache } from './cmsCache'
import type {
  CatalogBrowseQuery as SourceVideosQuery,
  CatalogSearchQuery as SourceSearchQuery,
  SourceCatalog
} from './sourceCatalog'
import { spiderCacheKey, type SourceLocator } from './sourceLocator'
import type { SourceRuntimeServices } from './sourceRuntime'
import { optionalString, requirePage, requireString } from './validation'

export type {
  CatalogBrowseQuery as SourceVideosQuery,
  CatalogSearchQuery as SourceSearchQuery
} from './sourceCatalog'

export interface SourceDetailQuery {
  siteId: string
  videoId: unknown
}

/** One adapter per source kind; Catalog discovery and detail remain explicit contracts. */
export interface SourceAdapter extends SourceCatalog {
  detail(query: SourceDetailQuery): Promise<ResourceDetail>
}

export interface SourceAdapterDependencies {
  locator: SourceLocator
  cache: CMSCache
  services: SourceRuntimeServices
  categoryFilterFallback: CMSCategoryFilterFallback
}

async function cacheThenLoad<T>(
  read: () => Promise<T | undefined>,
  write: (value: T) => Promise<boolean>,
  load: () => Promise<T>
): Promise<T> {
  try {
    const cached = await read()
    if (cached !== undefined) return cached
  } catch {
    // Cache reads must never break a live request.
  }
  const value = await load()
  try {
    await write(value)
  } catch {
    // Cache writes must never break a live response.
  }
  return value
}

class AppleCMSAdapter implements SourceAdapter {
  constructor(private readonly deps: SourceAdapterDependencies) {}

  async categories(siteId: string): Promise<SourceCategory[]> {
    const baseURL = this.deps.locator.resolveAppleCMSBaseURL(siteId)
    return cacheThenLoad(
      () => this.deps.cache.getCategories(baseURL),
      (value) => this.deps.cache.setCategories(baseURL, value),
      () => this.deps.services.cms.fetchCategories(baseURL)
    )
  }

  async videos(query: SourceVideosQuery): Promise<CatalogPage> {
    const categoryId = optionalString(query.categoryId, 200)
    const page = requirePage(query.page)
    const baseURL = this.deps.locator.resolveAppleCMSBaseURL(query.siteId)
    return this.deps.categoryFilterFallback.load(baseURL, categoryId, page, (requestedCategoryId, requestedPage) =>
      cacheThenLoad(
        () => this.deps.cache.getVideos(baseURL, requestedCategoryId, requestedPage),
        (value) => this.deps.cache.setVideos(baseURL, requestedCategoryId, requestedPage, value),
        () => this.deps.services.cms.fetchVideos(baseURL, requestedCategoryId, requestedPage)
      )
    )
  }

  async search(query: SourceSearchQuery, signal?: AbortSignal): Promise<CatalogPage> {
    const keyword = requireString(query.keyword, '搜索关键词', 200)
    const page = requirePage(query.page)
    const baseURL = this.deps.locator.resolveAppleCMSBaseURL(query.siteId)
    return cacheThenLoad(
      () => this.deps.cache.getSearch(baseURL, keyword, page),
      (value) => this.deps.cache.setSearch(baseURL, keyword, page, value),
      () => signal === undefined
        ? this.deps.services.cms.search(baseURL, keyword, page)
        : this.deps.services.cms.search(baseURL, keyword, page, signal)
    )
  }

  async detail(query: SourceDetailQuery): Promise<ResourceDetail> {
    const videoId = requireString(query.videoId, '影片 ID', 200)
    const baseURL = this.deps.locator.resolveAppleCMSBaseURL(query.siteId)
    return cacheThenLoad(
      () => this.deps.cache.getDetail(baseURL, videoId),
      (value) => this.deps.cache.setDetail(baseURL, videoId, value),
      () => this.deps.services.cms.fetchDetail(baseURL, videoId)
    )
  }
}

class HuyaLiveAdapter implements SourceAdapter {
  constructor(private readonly services: SourceRuntimeServices) {}

  async categories(): Promise<SourceCategory[]> {
    return huyaCategories
  }

  async videos(query: SourceVideosQuery): Promise<CatalogPage> {
    const categoryId = optionalString(query.categoryId, 200)
    const page = requirePage(query.page)
    return this.services.huya.fetchVideos(categoryId, page)
  }

  async search(query: SourceSearchQuery): Promise<CatalogPage> {
    const keyword = requireString(query.keyword, '搜索关键词', 200)
    const page = requirePage(query.page)
    // Public Huya room search is not cached because rooms change constantly.
    return this.services.huya.search(keyword, page)
  }

  async detail(query: SourceDetailQuery): Promise<ResourceDetail> {
    const videoId = requireString(query.videoId, '影片 ID', 200)
    return this.services.huya.fetchDetail(videoId)
  }
}

class WoggCloudAdapter implements SourceAdapter {
  constructor(private readonly services: SourceRuntimeServices) {}

  async categories(): Promise<SourceCategory[]> {
    return this.services.wogg.categories()
  }

  async videos(query: SourceVideosQuery): Promise<CatalogPage> {
    const categoryId = optionalString(query.categoryId, 200)
    const page = requirePage(query.page)
    return this.services.wogg.videos(categoryId, page)
  }

  async search(query: SourceSearchQuery, signal?: AbortSignal): Promise<CatalogPage> {
    const keyword = requireString(query.keyword, '搜索关键词', 200)
    requirePage(query.page)
    return signal === undefined
      ? this.services.wogg.search(keyword)
      : this.services.wogg.search(keyword, signal)
  }

  async detail(query: SourceDetailQuery): Promise<ResourceDetail> {
    const videoId = requireString(query.videoId, '影片 ID', 200)
    return this.services.wogg.fetchDetail(videoId)
  }
}

class JSSpiderAdapter implements SourceAdapter {
  constructor(private readonly deps: SourceAdapterDependencies) {}

  async categories(siteId: string): Promise<SourceCategory[]> {
    const key = spiderCacheKey(siteId)
    return cacheThenLoad(
      () => this.deps.cache.getCategories(key),
      (value) => this.deps.cache.setCategories(key, value),
      () => this.deps.services.jsSpider.categories(this.deps.locator.resolveJSSpiderTarget(siteId))
    )
  }

  async videos(query: SourceVideosQuery): Promise<CatalogPage> {
    const categoryId = optionalString(query.categoryId, 200)
    const page = requirePage(query.page)
    const target = this.deps.locator.resolveJSSpiderTarget(query.siteId)
    if (categoryId || page > 1) return this.loadCategoryPage(query.siteId, target, categoryId, page)
    return this.loadHomePage(query.siteId, target)
  }

  /** Many JS rules have no home list; such a source opens on its first real category instead. */
  private async loadHomePage(siteId: string, target: JSSpiderTarget): Promise<CatalogPage> {
    const key = spiderCacheKey(siteId)
    const home = await cacheThenLoad(
      () => this.deps.cache.getVideos(key, undefined, 1),
      (value) => this.deps.cache.setVideos(key, undefined, 1, value),
      () => this.deps.services.jsSpider.videos(target, undefined, 1)
    )
    if (home.items.length > 0) return home
    const firstCategory = (await this.categories(siteId))[0]
    if (!firstCategory) return home
    const categoryPage = await this.loadCategoryPage(siteId, target, firstCategory.id, 1)
    // The hint stays off the cached category page: it describes this home request only.
    return { ...categoryPage, fallbackCategory: firstCategory }
  }

  private loadCategoryPage(
    siteId: string,
    target: JSSpiderTarget,
    categoryId: string | undefined,
    page: number
  ): Promise<CatalogPage> {
    const key = spiderCacheKey(siteId)
    return cacheThenLoad(
      () => this.deps.cache.getVideos(key, categoryId, page),
      (value) => this.deps.cache.setVideos(key, categoryId, page, value),
      () => this.deps.services.jsSpider.videos(target, categoryId, page)
    )
  }

  async search(query: SourceSearchQuery, signal?: AbortSignal): Promise<CatalogPage> {
    const keyword = requireString(query.keyword, '搜索关键词', 200)
    const page = requirePage(query.page)
    const key = spiderCacheKey(query.siteId)
    return cacheThenLoad(
      () => this.deps.cache.getSearch(key, keyword, page),
      (value) => this.deps.cache.setSearch(key, keyword, page, value),
      () => signal === undefined
        ? this.deps.services.jsSpider.search(
          this.deps.locator.resolveJSSpiderTarget(query.siteId),
          keyword,
          page
        )
        : this.deps.services.jsSpider.search(
          this.deps.locator.resolveJSSpiderTarget(query.siteId),
          keyword,
          page,
          signal
        )
    )
  }

  async detail(query: SourceDetailQuery): Promise<ResourceDetail> {
    const videoId = requireString(query.videoId, '影片 ID', 200)
    const key = spiderCacheKey(query.siteId)
    return cacheThenLoad(
      () => this.deps.cache.getDetail(key, videoId),
      (value) => this.deps.cache.setDetail(key, videoId, value),
      () => this.deps.services.jsSpider.detail(this.deps.locator.resolveJSSpiderTarget(query.siteId), videoId)
    )
  }
}

class AndroidSpiderAdapter implements SourceAdapter {
  constructor(private readonly deps: SourceAdapterDependencies) {}

  async categories(siteId: string): Promise<SourceCategory[]> {
    const key = spiderCacheKey(siteId)
    return cacheThenLoad(
      () => this.deps.cache.getCategories(key),
      (value) => this.deps.cache.setCategories(key, value),
      () => this.deps.services.cspSpider.categories(this.deps.locator.resolveCspSpiderTarget(siteId))
    )
  }

  async videos(query: SourceVideosQuery): Promise<CatalogPage> {
    const categoryId = optionalString(query.categoryId, 200)
    const page = requirePage(query.page)
    const target = this.deps.locator.resolveCspSpiderTarget(query.siteId)
    if (categoryId || page > 1) return this.loadCategoryPage(query.siteId, target, categoryId, page)
    return this.loadHomePage(query.siteId, target)
  }

  /** CatVod spiders keep homeVideoContent() empty; open on the first real category instead. */
  private async loadHomePage(siteId: string, target: CspSpiderTarget): Promise<CatalogPage> {
    const key = spiderCacheKey(siteId)
    const home = await cacheThenLoad(
      () => this.deps.cache.getVideos(key, undefined, 1),
      (value) => this.deps.cache.setVideos(key, undefined, 1, value),
      () => this.deps.services.cspSpider.videos(target, undefined, 1)
    )
    if (home.items.length > 0) return home
    const firstCategory = (await this.categories(siteId))[0]
    if (!firstCategory) return home
    const categoryPage = await this.loadCategoryPage(siteId, target, firstCategory.id, 1)
    // The hint stays off the cached category page: it describes this home request only.
    return { ...categoryPage, fallbackCategory: firstCategory }
  }

  private loadCategoryPage(
    siteId: string,
    target: CspSpiderTarget,
    categoryId: string | undefined,
    page: number
  ): Promise<CatalogPage> {
    const key = spiderCacheKey(siteId)
    return cacheThenLoad(
      () => this.deps.cache.getVideos(key, categoryId, page),
      (value) => this.deps.cache.setVideos(key, categoryId, page, value),
      () => this.deps.services.cspSpider.videos(target, categoryId, page)
    )
  }

  async search(query: SourceSearchQuery, signal?: AbortSignal): Promise<CatalogPage> {
    const keyword = requireString(query.keyword, '搜索关键词', 200)
    const page = requirePage(query.page)
    const key = spiderCacheKey(query.siteId)
    return cacheThenLoad(
      () => this.deps.cache.getSearch(key, keyword, page),
      (value) => this.deps.cache.setSearch(key, keyword, page, value),
      () => signal === undefined
        ? this.deps.services.cspSpider.search(
          this.deps.locator.resolveCspSpiderTarget(query.siteId),
          keyword,
          page
        )
        : this.deps.services.cspSpider.search(
          this.deps.locator.resolveCspSpiderTarget(query.siteId),
          keyword,
          page,
          signal
        )
    )
  }

  async detail(query: SourceDetailQuery): Promise<ResourceDetail> {
    const videoId = requireString(query.videoId, '影片 ID', 200)
    const key = spiderCacheKey(query.siteId)
    return cacheThenLoad(
      () => this.deps.cache.getDetail(key, videoId),
      (value) => this.deps.cache.setDetail(key, videoId, value),
      () => this.deps.services.cspSpider.detail(this.deps.locator.resolveCspSpiderTarget(query.siteId), videoId)
    )
  }
}

class PythonSpiderAdapter implements SourceAdapter {
  constructor(private readonly deps: SourceAdapterDependencies) {}

  async categories(siteId: string): Promise<SourceCategory[]> {
    const key = spiderCacheKey(siteId)
    return cacheThenLoad(
      () => this.deps.cache.getCategories(key),
      (value) => this.deps.cache.setCategories(key, value),
      () => this.deps.services.pythonSpider.categories(this.deps.locator.resolvePythonSpiderTarget(siteId))
    )
  }

  async videos(query: SourceVideosQuery): Promise<CatalogPage> {
    const categoryId = optionalString(query.categoryId, 200)
    const page = requirePage(query.page)
    const key = spiderCacheKey(query.siteId)
    return cacheThenLoad(
      () => this.deps.cache.getVideos(key, categoryId, page),
      (value) => this.deps.cache.setVideos(key, categoryId, page, value),
      () => this.deps.services.pythonSpider.videos(
        this.deps.locator.resolvePythonSpiderTarget(query.siteId),
        categoryId,
        page
      )
    )
  }

  async search(query: SourceSearchQuery, signal?: AbortSignal): Promise<CatalogPage> {
    const keyword = requireString(query.keyword, '搜索关键词', 200)
    const page = requirePage(query.page)
    const key = spiderCacheKey(query.siteId)
    return cacheThenLoad(
      () => this.deps.cache.getSearch(key, keyword, page),
      (value) => this.deps.cache.setSearch(key, keyword, page, value),
      () => signal === undefined
        ? this.deps.services.pythonSpider.search(
          this.deps.locator.resolvePythonSpiderTarget(query.siteId),
          keyword,
          page
        )
        : this.deps.services.pythonSpider.search(
          this.deps.locator.resolvePythonSpiderTarget(query.siteId),
          keyword,
          page,
          signal
        )
    )
  }

  async detail(query: SourceDetailQuery): Promise<ResourceDetail> {
    const videoId = requireString(query.videoId, '影片 ID', 200)
    const key = spiderCacheKey(query.siteId)
    return cacheThenLoad(
      () => this.deps.cache.getDetail(key, videoId),
      (value) => this.deps.cache.setDetail(key, videoId, value),
      () => this.deps.services.pythonSpider.detail(this.deps.locator.resolvePythonSpiderTarget(query.siteId), videoId)
    )
  }
}

export type SourceAdapterRegistry = Record<SiteCompatibility['kind'], SourceAdapter>

/** Explicit registry: no runtime registration, decorators or container lookup. */
export function createSourceAdapterRegistry(
  deps: SourceAdapterDependencies
): SourceAdapterRegistry {
  const appleCMS = new AppleCMSAdapter(deps)
  return {
    appleCMSJSON: appleCMS,
    huyaLive: new HuyaLiveAdapter(deps.services),
    woggCloud: new WoggCloudAdapter(deps.services),
    jsSpider: new JSSpiderAdapter(deps),
    androidSpider: new AndroidSpiderAdapter(deps),
    pythonSpider: new PythonSpiderAdapter(deps),
    // SourceLocator retains the established unsupported-source error and validation order.
    unsupported: appleCMS
  }
}
