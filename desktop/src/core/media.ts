/**
 * Media URL classification so the Electron renderer never pretends to
 * support containers the active PlaybackEngine cannot decode.
 */

export type MediaFormat =
  | { kind: 'mp4' }
  | { kind: 'm3u8' }
  | { kind: 'flv' }
  | { kind: 'remux' }
  | { kind: 'httpOther' }
  | { kind: 'unsupported'; reason: string }

export type DirectMediaFormat = Extract<MediaFormat, { kind: 'mp4' | 'm3u8' | 'flv' | 'httpOther' }>
type UnsupportedMediaFormat = Extract<MediaFormat, { kind: 'unsupported' }>

const UNSUPPORTED_EXTENSIONS = new Set([
  'avi',
  'mkv',
  'rmvb',
  'rm',
  'wmv',
  'mpg',
  'mpeg',
  'ts',
  'm2ts',
  'webm',
  '3gp',
  'vob'
])

export function isPlayableFormat(format: MediaFormat): boolean {
  return format.kind !== 'unsupported'
}

export function mediaFormatBadge(format: MediaFormat): string {
  switch (format.kind) {
    case 'mp4':
      return 'MP4'
    case 'm3u8':
      return 'M3U8'
    case 'flv':
      return 'FLV'
    case 'remux':
      return 'MKV→MP4'
    case 'httpOther':
      return 'HTTP'
    case 'unsupported':
      return '不支持'
  }
}

export function unsupportedReason(format: MediaFormat): string | undefined {
  return format.kind === 'unsupported' ? format.reason : undefined
}

function parseUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw)
    const scheme = url.protocol.replace(/:$/, '').toLowerCase()
    if (!scheme) return undefined
    if (scheme === 'http' || scheme === 'https') {
      if (!url.hostname) return undefined
    }
    return url
  } catch {
    return undefined
  }
}

function pathExtension(pathname: string): string {
  const lastSegment = pathname.split('/').pop() ?? ''
  const dot = lastSegment.lastIndexOf('.')
  if (dot <= 0 || dot === lastSegment.length - 1) return ''
  return lastSegment.slice(dot + 1).toLowerCase()
}

export function classifyMediaURL(rawURL: string): MediaFormat {
  const trimmed = rawURL.trim()
  if (trimmed === '') {
    return { kind: 'unsupported', reason: '缺少播放地址' }
  }
  const url = parseUrl(trimmed)
  if (!url) {
    return { kind: 'unsupported', reason: '播放地址不是有效的 URL' }
  }
  return classifyUrl(url)
}

function classifyUrl(url: URL): DirectMediaFormat | UnsupportedMediaFormat {
  const scheme = url.protocol.replace(/:$/, '').toLowerCase()
  if (!scheme) return { kind: 'unsupported', reason: '播放地址缺少协议' }
  if (scheme !== 'http' && scheme !== 'https') {
    return { kind: 'unsupported', reason: `不支持的播放协议：${scheme}` }
  }
  if (!url.hostname) {
    return { kind: 'unsupported', reason: '播放地址缺少主机名' }
  }
  const ext = pathExtension(url.pathname)
  if (ext === 'mp4' || ext === 'm4v' || ext === 'mov') return { kind: 'mp4' }
  if (ext === 'm3u8') return { kind: 'm3u8' }
  if (ext === 'flv') return { kind: 'flv' }
  if (UNSUPPORTED_EXTENSIONS.has(ext)) {
    return { kind: 'unsupported', reason: `当前版本仅支持 MP4、M3U8 与 FLV，暂不支持 .${ext} 格式` }
  }
  if (ext === 'html' || ext === 'htm') {
    return {
      kind: 'unsupported',
      reason: '该线路是网页/iframe 播放页，而不是直链视频；当前版本仅支持直链 MP4、M3U8 与 FLV，请切换其他线路'
    }
  }
  return { kind: 'httpOther' }
}

export type MediaResolveResult =
  | { ok: true; url: string; format: DirectMediaFormat }
  | { ok: false; reason: string }

export function resolveMediaURL(rawURL: string): MediaResolveResult {
  const trimmed = rawURL.trim()
  if (trimmed === '') return { ok: false, reason: '缺少播放地址' }
  const parsed = parseUrl(trimmed)
  if (!parsed) return { ok: false, reason: '播放地址不是有效的 URL' }
  const format = classifyUrl(parsed)
  if (format.kind === 'unsupported') {
    return { ok: false, reason: format.reason }
  }
  return { ok: true, url: parsed.toString(), format }
}
