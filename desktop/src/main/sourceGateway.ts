import { huyaCategories } from '../core/huya'
import { CMSCategoryFilterFallback } from './categoryFilterFallback'
import type { CMSCache } from './cmsCache'
import { SourceLocator, spiderCacheKey } from './sourceLocator'
import type { SourceRuntimeServices } from './sourceRuntime'
import { optionalString, requirePage, requireString } from './validation'

export interface SourceVideosQuery {
  siteId: string
  categoryId: unknown
  page: unknown
}

export interface SourceSearchQuery {
  siteId: string
  keyword: unknown
  page: unknown
}

export interface SourceDetailQuery {
  siteId: string
  videoId: unknown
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

/** Coordinates the existing source services without changing their contracts. */
export class SourceGateway {
  private readonly categoryFilterFallback = new CMSCategoryFilterFallback()

  constructor(
    private readonly locator: SourceLocator,
    private readonly cache: CMSCache,
    private readonly services: SourceRuntimeServices
  ) {}

  async categories(siteId: string) {
    const site = this.locator.resolveSite(siteId)
    if (site.compatibility.kind === 'huyaLive') return huyaCategories
    if (site.compatibility.kind === 'woggCloud') return []
    if (site.compatibility.kind === 'jsSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => this.cache.getCategories(key),
        (value) => this.cache.setCategories(key, value),
        () => this.services.jsSpider.categories(this.locator.resolveJSSpiderTarget(siteId))
      )
    }
    if (site.compatibility.kind === 'androidSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => this.cache.getCategories(key),
        (value) => this.cache.setCategories(key, value),
        () => this.services.cspSpider.categories(this.locator.resolveCspSpiderTarget(siteId))
      )
    }
    const baseURL = this.locator.resolveAppleCMSBaseURL(siteId)
    return cacheThenLoad(
      () => this.cache.getCategories(baseURL),
      (value) => this.cache.setCategories(baseURL, value),
      () => this.services.cms.fetchCategories(baseURL)
    )
  }

  async videos(query: SourceVideosQuery) {
    const { siteId } = query
    const site = this.locator.resolveSite(siteId)
    if (site.compatibility.kind === 'woggCloud') {
      throw new Error('玩偶哥哥源仅支持搜索，不支持分类列表浏览')
    }
    const categoryId = optionalString(query.categoryId, 200)
    const page = requirePage(query.page)
    if (site.compatibility.kind === 'huyaLive') return this.services.huya.fetchVideos(categoryId, page)
    if (site.compatibility.kind === 'jsSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => this.cache.getVideos(key, categoryId, page),
        (value) => this.cache.setVideos(key, categoryId, page, value),
        () => this.services.jsSpider.videos(this.locator.resolveJSSpiderTarget(siteId), categoryId, page)
      )
    }
    if (site.compatibility.kind === 'androidSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => this.cache.getVideos(key, categoryId, page),
        (value) => this.cache.setVideos(key, categoryId, page, value),
        () => this.services.cspSpider.videos(this.locator.resolveCspSpiderTarget(siteId), categoryId, page)
      )
    }
    const baseURL = this.locator.resolveAppleCMSBaseURL(siteId)
    return this.categoryFilterFallback.load(baseURL, categoryId, page, (requestedCategoryId, requestedPage) =>
      cacheThenLoad(
        () => this.cache.getVideos(baseURL, requestedCategoryId, requestedPage),
        (value) => this.cache.setVideos(baseURL, requestedCategoryId, requestedPage, value),
        () => this.services.cms.fetchVideos(baseURL, requestedCategoryId, requestedPage)
      )
    )
  }

  async search(query: SourceSearchQuery, signal?: AbortSignal) {
    const { siteId } = query
    const site = this.locator.resolveSite(siteId)
    const keyword = requireString(query.keyword, '搜索关键词', 200)
    const page = requirePage(query.page)
    if (site.compatibility.kind === 'huyaLive') {
      // Public Huya room search; results are not cached because rooms change constantly.
      return this.services.huya.search(keyword, page)
    }
    if (site.compatibility.kind === 'woggCloud') {
      return signal === undefined
        ? this.services.wogg.search(keyword)
        : this.services.wogg.search(keyword, signal)
    }
    if (site.compatibility.kind === 'jsSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => this.cache.getSearch(key, keyword, page),
        (value) => this.cache.setSearch(key, keyword, page, value),
        () => signal === undefined
          ? this.services.jsSpider.search(this.locator.resolveJSSpiderTarget(siteId), keyword, page)
          : this.services.jsSpider.search(this.locator.resolveJSSpiderTarget(siteId), keyword, page, signal)
      )
    }
    if (site.compatibility.kind === 'androidSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => this.cache.getSearch(key, keyword, page),
        (value) => this.cache.setSearch(key, keyword, page, value),
        () => signal === undefined
          ? this.services.cspSpider.search(this.locator.resolveCspSpiderTarget(siteId), keyword, page)
          : this.services.cspSpider.search(this.locator.resolveCspSpiderTarget(siteId), keyword, page, signal)
      )
    }
    const baseURL = this.locator.resolveAppleCMSBaseURL(siteId)
    return cacheThenLoad(
      () => this.cache.getSearch(baseURL, keyword, page),
      (value) => this.cache.setSearch(baseURL, keyword, page, value),
      () => signal === undefined
        ? this.services.cms.search(baseURL, keyword, page)
        : this.services.cms.search(baseURL, keyword, page, signal)
    )
  }

  async detail(query: SourceDetailQuery) {
    const { siteId } = query
    const site = this.locator.resolveSite(siteId)
    const videoId = requireString(query.videoId, '影片 ID', 200)
    if (site.compatibility.kind === 'huyaLive') return this.services.huya.fetchDetail(videoId)
    if (site.compatibility.kind === 'woggCloud') {
      return this.services.wogg.fetchDetail(videoId)
    }
    if (site.compatibility.kind === 'jsSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => this.cache.getDetail(key, videoId),
        (value) => this.cache.setDetail(key, videoId, value),
        () => this.services.jsSpider.detail(this.locator.resolveJSSpiderTarget(siteId), videoId)
      )
    }
    if (site.compatibility.kind === 'androidSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => this.cache.getDetail(key, videoId),
        (value) => this.cache.setDetail(key, videoId, value),
        () => this.services.cspSpider.detail(this.locator.resolveCspSpiderTarget(siteId), videoId)
      )
    }
    const baseURL = this.locator.resolveAppleCMSBaseURL(siteId)
    return cacheThenLoad(
      () => this.cache.getDetail(baseURL, videoId),
      (value) => this.cache.setDetail(baseURL, videoId, value),
      () => this.services.cms.fetchDetail(baseURL, videoId)
    )
  }
}
