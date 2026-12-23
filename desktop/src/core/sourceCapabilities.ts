/**
 * What MacBox can do with each parsed site.
 *
 * These are local adapter capabilities, not repository types or guarantees
 * about the upstream service. Spider operations stay runtime-dependent until
 * the user authorizes that site and its rule finishes loading.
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
  operations: SourceOperationCapabilities
}

export type SourceCapabilityInput = Pick<TVBoxSite, 'searchable' | 'compatibility'>

export function deriveSourceCapabilities(site: SourceCapabilityInput): SourceCapabilities {
  switch (site.compatibility.kind) {
    case 'appleCMSJSON':
      return {
        operations: {
          categories: 'supported',
          browse: 'supported',
          search: site.searchable ? 'supported' : 'unsupported',
          detail: 'supported',
          playback: 'supported'
        }
      }
    case 'huyaLive':
      return {
        operations: {
          categories: 'supported',
          browse: 'supported',
          // The native Huya adapter can search public rooms even when the old
          // drpy2 declaration says that the original rule cannot search.
          search: 'supported',
          detail: 'supported',
          playback: 'supported'
        }
      }
    case 'woggCloud':
      return {
        operations: {
          categories: 'supported',
          browse: 'supported',
          search: 'supported',
          detail: 'supported',
          playback: 'supported'
        }
      }
    case 'jsSpider':
    case 'androidSpider':
    case 'pythonSpider':
      return {
        operations: {
          categories: 'runtime-dependent',
          browse: 'runtime-dependent',
          search: site.searchable ? 'runtime-dependent' : 'unsupported',
          detail: 'runtime-dependent',
          playback: 'runtime-dependent'
        }
      }
    case 'unsupported':
      return {
        operations: {
          categories: 'unsupported',
          browse: 'unsupported',
          search: 'unsupported',
          detail: 'unsupported',
          playback: 'unsupported'
        }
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
