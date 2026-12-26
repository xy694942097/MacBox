/**
 * What MacBox can do with each parsed site.
 *
 * These are local adapter capabilities, not repository types or guarantees
 * about the upstream service. Spider operations stay runtime-dependent until
 * the user authorizes that site and its rule finishes loading.
 */

import { isSpiderSourceKind, type TVBoxSite } from './tvbox'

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

export interface SourceRuntimeSupport {
  supported: boolean
  reason?: string
}

export function deriveSourceRuntimeSupport(
  site: Pick<TVBoxSite, 'compatibility'>,
  platform: NodeJS.Platform
): SourceRuntimeSupport {
  if (site.compatibility.kind === 'pythonSpider' && platform !== 'darwin') {
    return { supported: false, reason: 'Python Spider 当前仅支持 macOS' }
  }
  return { supported: true }
}

export type SourceCapabilityInput = Pick<TVBoxSite, 'searchable' | 'compatibility'>

export function deriveSourceCapabilities(
  site: SourceCapabilityInput,
  platform?: NodeJS.Platform
): SourceCapabilities {
  if (platform !== undefined && !deriveSourceRuntimeSupport(site, platform).supported) {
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
  const kind = site.compatibility.kind
  if (isSpiderSourceKind(kind)) {
    return {
      operations: {
        categories: 'runtime-dependent',
        browse: 'runtime-dependent',
        search: site.searchable ? 'runtime-dependent' : 'unsupported',
        detail: 'runtime-dependent',
        playback: 'runtime-dependent'
      }
    }
  }

  switch (kind) {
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
    default: {
      const unhandledKind: never = kind
      throw new Error(`Unclassified source kind: ${String(unhandledKind)}`)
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
