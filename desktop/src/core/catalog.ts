/** Source-scoped content discovery models. Details and playback live outside Catalog. */

export interface SourceCategory {
  /** Opaque category ID supplied by one source, not a repository or global content type. */
  id: string
  /** Display name supplied by the source, for example 爱情片 or 英雄联盟. */
  name: string
}

export interface CatalogResourceSummary {
  id: string
  name: string
  posterURL?: string
  remarks?: string
  year?: string
  /** Upstream metadata only; never inferred as a global movie/series/anime type. */
  typeName?: string
  /** Upstream category metadata; its meaning remains scoped to the source. */
  categoryId?: string
}

export interface CatalogPage<T extends CatalogResourceSummary = CatalogResourceSummary> {
  items: T[]
  page: number
  pageCount: number
  total?: number
  limit?: number
  /** Main-process capability hint; never supplied by or cached as upstream data. */
  categoryFilterUnsupported?: boolean
  /**
   * Main-process hint: the source has no home list, so page 1 of this real
   * category was returned instead. Never supplied by or cached as upstream data.
   */
  fallbackCategory?: SourceCategory
}

export function catalogPageHasMore(page: Pick<CatalogPage, 'page' | 'pageCount'>): boolean {
  return page.page < page.pageCount
}
