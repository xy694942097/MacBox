import type { CatalogPage, SourceCategory } from '../core/catalog'

export interface CatalogBrowseQuery {
  siteId: string
  categoryId: unknown
  page: unknown
}

export interface CatalogSearchQuery {
  siteId: string
  keyword: unknown
  page: unknown
}

/** Discovery operations implemented by each existing source adapter. */
export interface SourceCatalog {
  categories(siteId: string): Promise<SourceCategory[]>
  videos(query: CatalogBrowseQuery): Promise<CatalogPage>
  search(query: CatalogSearchQuery, signal?: AbortSignal): Promise<CatalogPage>
}
