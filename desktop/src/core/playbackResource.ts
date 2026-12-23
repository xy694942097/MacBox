import { resolveMediaURL, type DirectMediaFormat } from './media'
import type { SiteCompatibility } from './tvbox'
import { WoggEpisodeURL } from './wogg'

export type PlaybackTransport = 'native' | 'hls' | 'flv'

export interface ReadyPlaybackResource {
  resolution: 'ready'
  kind: 'mp4' | 'hls' | 'flv' | 'httpOther'
  transport: PlaybackTransport
  url: string
  format: DirectMediaFormat
}

export interface DeferredPlaybackResource {
  resolution: 'deferred'
  kind: 'cloudDrive' | 'huyaLive' | 'jsSpider' | 'androidSpider' | 'pythonSpider'
  rawURL: string
}

export interface UnsupportedPlaybackResource {
  resolution: 'unsupported'
  kind: 'webPage' | 'unsupported'
  rawURL: string
  reason: string
  format: { kind: 'unsupported'; reason: string }
}

export type PlaybackResource =
  | ReadyPlaybackResource
  | DeferredPlaybackResource
  | UnsupportedPlaybackResource

const DIRECT_RESOURCE_STRATEGIES = {
  mp4: { kind: 'mp4', transport: 'native' },
  m3u8: { kind: 'hls', transport: 'hls' },
  flv: { kind: 'flv', transport: 'flv' },
  httpOther: { kind: 'httpOther', transport: 'native' }
} as const

function isWebPage(rawURL: string): boolean {
  try {
    const url = new URL(rawURL)
    return (url.protocol === 'http:' || url.protocol === 'https:') && /\.html?$/i.test(url.pathname)
  } catch {
    return false
  }
}

/**
 * Describes one episode without retaining source-level media assumptions.
 * Deferred source kinds keep their existing priority over URL inspection.
 */
export function describePlaybackResource(
  rawURL: string,
  sourceKind: SiteCompatibility['kind']
): PlaybackResource {
  if (
    sourceKind === 'jsSpider' ||
    sourceKind === 'androidSpider' ||
    sourceKind === 'pythonSpider' ||
    sourceKind === 'huyaLive'
  ) {
    return { resolution: 'deferred', kind: sourceKind, rawURL }
  }
  if (WoggEpisodeURL.parse(rawURL) !== undefined) {
    return { resolution: 'deferred', kind: 'cloudDrive', rawURL }
  }

  const resolved = resolveMediaURL(rawURL)
  if (resolved.ok) {
    const strategy = DIRECT_RESOURCE_STRATEGIES[resolved.format.kind]
    return {
      resolution: 'ready',
      kind: strategy.kind,
      transport: strategy.transport,
      url: resolved.url,
      format: resolved.format
    }
  }
  return {
    resolution: 'unsupported',
    kind: isWebPage(rawURL) ? 'webPage' : 'unsupported',
    rawURL,
    reason: resolved.reason,
    format: { kind: 'unsupported', reason: resolved.reason }
  }
}
