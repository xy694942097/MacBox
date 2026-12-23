/**
 * Static, per-site capability profile derived from parsed TVBox declarations.
 *
 * These values describe MacBox's local adapters, not a repository type and not
 * a guarantee about upstream availability. Spider rules are only known after
 * their explicitly authorized runtime loads them, so their operations remain
 * runtime-dependent instead of being optimistically marked as supported.
 */

import type { TVBoxSite } from './tvbox'

export type SourceOperationSupport = 'supported' | 'runtime-dependent' | 'unsupported'

export interface SourceOperationCapabilities {
  categories: SourceOperationSupport
  browse: SourceOperationSupport
  search: SourceOperationSupport
  detail: SourceOperationSupport
  playback: SourceOperationSupport
}

export interface SourceCapabilities {
  /** Capabilities provided by the selected local adapter. */
  operations: SourceOperationCapabilities
  /** Original TVBox flags, retained separately from actual adapter behavior. */
  declared: {
    searchable: boolean
    quickSearch: boolean
    filterable: boolean
  }
  /** True means no rule/JAR/DEX may be loaded before this site's explicit opt-in. */
  requiresSpiderAuthorization: boolean
}

export type SourceCapabilityInput = Pick<
  TVBoxSite,
  'searchable' | 'quickSearch' | 'filterable' | 'compatibility'
>

function operations(
  categories: SourceOperationSupport,
  browse: SourceOperationSupport,
  search: SourceOperationSupport,
  detail: SourceOperationSupport,
  playback: SourceOperationSupport
): SourceOperationCapabilities {
  return { categories, browse, search, detail, playback }
}

export function deriveSourceCapabilities(site: SourceCapabilityInput): SourceCapabilities {
  const declared = {
    searchable: site.searchable,
    quickSearch: site.quickSearch,
    filterable: site.filterable
  }
  switch (site.compatibility.kind) {
    case 'appleCMSJSON':
      return {
        operations: operations('supported', 'supported', site.searchable ? 'supported' : 'unsupported', 'supported', 'supported'),
        declared,
        requiresSpiderAuthorization: false
      }
    case 'huyaLive':
      return {
        // The native adapter implements public room search independently of the
        // drpy2 declaration used to recognize the source.
        operations: operations('supported', 'supported', 'supported', 'supported', 'supported'),
        declared,
        requiresSpiderAuthorization: false
      }
    case 'woggCloud':
      return {
        operations: operations('unsupported', 'unsupported', 'supported', 'supported', 'supported'),
        declared,
        requiresSpiderAuthorization: false
      }
    case 'jsSpider':
    case 'androidSpider':
      return {
        operations: operations(
          'runtime-dependent',
          'runtime-dependent',
          site.searchable ? 'runtime-dependent' : 'unsupported',
          'runtime-dependent',
          'runtime-dependent'
        ),
        declared,
        requiresSpiderAuthorization: true
      }
    case 'unsupported':
      return {
        operations: operations('unsupported', 'unsupported', 'unsupported', 'unsupported', 'unsupported'),
        declared,
        requiresSpiderAuthorization: false
      }
  }
}

/** Runtime-dependent operations become available only after per-site authorization. */
export function sourceOperationAvailable(
  support: SourceOperationSupport,
  runtimeAuthorized: boolean
): boolean {
  return support === 'supported' || (support === 'runtime-dependent' && runtimeAuthorized)
}
