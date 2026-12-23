/** CMS compatibility models. Catalog, detail and source errors own their canonical definitions. */

import type { MediaFormat } from './media'

// Compatibility names for the existing preload/Renderer, persistence and source contracts.
export type {
  SourceCategory as CMSCategory,
  CatalogResourceSummary as CMSVideoSummary,
  CatalogPage as CMSPage
} from './catalog'
export { catalogPageHasMore as pageHasMore } from './catalog'
export type {
  ResourceDetail as CMSVideoDetail,
  ResourceEpisode as CMSEpisode,
  ResourcePlaySource as CMSPlaySource
} from './resourceDetail'

export {
  SourceError as CMSError,
  formatSourceError as formatCMSError
} from './sourceError'
export type { SourceErrorCode as CMSErrorCode } from './sourceError'

export interface EpisodeMediaInfo {
  format: MediaFormat
  playable: boolean
}
