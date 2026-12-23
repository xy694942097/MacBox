import type { CatalogResourceSummary } from './catalog'

/** One selectable episode. rawURL is resolved later by the owning source adapter. */
export interface ResourceEpisode {
  /** Zero-based position inside its play source. */
  id: number
  title: string
  /** Opaque adapter input; media type and cloud provider are derived per episode. */
  rawURL: string
}

/** A playback line or one cloud-drive share belonging to a resource. */
export interface ResourcePlaySource {
  /** Zero-based position inside the detail's play sources. */
  id: number
  /** A line label or share title, not a media format or provider contract. */
  name: string
  episodes: ResourceEpisode[]
}

/** Resource metadata and its playback catalog. */
export interface ResourceDetail {
  summary: CatalogResourceSummary
  content?: string
  director?: string
  actors?: string
  area?: string
  language?: string
  score?: string
  updatedAt?: string
  playSources: ResourcePlaySource[]
}
