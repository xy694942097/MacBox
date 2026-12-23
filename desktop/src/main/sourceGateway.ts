import { CMSCategoryFilterFallback } from './categoryFilterFallback'
import type { CMSCache } from './cmsCache'
import {
  createSourceAdapterRegistry,
  type SourceAdapter,
  type SourceAdapterRegistry,
  type SourceDetailQuery,
  type SourceSearchQuery,
  type SourceVideosQuery
} from './sourceAdapters'
import type { SourceLocator } from './sourceLocator'
import type { SourceRuntimeServices } from './sourceRuntime'

export type { SourceDetailQuery, SourceSearchQuery, SourceVideosQuery } from './sourceAdapters'

/** Selects a content adapter; episode playback resources are a separate dimension. */
export class SourceGateway {
  private readonly adapters: SourceAdapterRegistry

  constructor(
    private readonly locator: SourceLocator,
    cache: CMSCache,
    services: SourceRuntimeServices
  ) {
    this.adapters = createSourceAdapterRegistry({
      locator,
      cache,
      services,
      categoryFilterFallback: new CMSCategoryFilterFallback()
    })
  }

  private adapter(siteId: string): SourceAdapter {
    const site = this.locator.resolveSite(siteId)
    return this.adapters[site.compatibility.kind]
  }

  async categories(siteId: string) {
    return this.adapter(siteId).categories(siteId)
  }

  async videos(query: SourceVideosQuery) {
    return this.adapter(query.siteId).videos(query)
  }

  async search(query: SourceSearchQuery, signal?: AbortSignal) {
    return this.adapter(query.siteId).search(query, signal)
  }

  async detail(query: SourceDetailQuery) {
    return this.adapter(query.siteId).detail(query)
  }
}
