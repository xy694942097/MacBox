import { classifyMediaURL, type MediaFormat } from '../core'

export type SpiderPlaybackHeaders = Record<string, string>

const SAFE_HEADER_NAMES: Record<string, string> = {
  'user-agent': 'User-Agent',
  referer: 'Referer',
  origin: 'Origin',
  accept: 'Accept',
  'accept-language': 'Accept-Language',
  'cache-control': 'Cache-Control',
  pragma: 'Pragma'
}

// Credential-like header names a rule must never smuggle into playback. Only
// these fail loudly; every other unknown field is silently dropped, so common
// browser fetch-metadata headers (Sec-Fetch-*, Upgrade-Insecure-Requests, …)
// from a real Spider do not abort an otherwise playable URL.
const CREDENTIAL_HEADER_NAMES = new Set([
  'cookie',
  'set-cookie',
  'set-cookie2',
  'authorization',
  'proxy-authorization',
  'www-authenticate'
])

function isCredentialHeaderName(name: string): boolean {
  if (CREDENTIAL_HEADER_NAMES.has(name)) return true
  return /(?:token|api[_-]?key|secret|pass(?:word|wd|code)|credential)/i.test(name)
}

function validHeaderValue(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && !/[\r\n]/.test(value)
}

/** Browser-observed headers are filtered; credentials never cross into playback. */
export function filterSpiderPlaybackHeaders(input: unknown): SpiderPlaybackHeaders {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const output: SpiderPlaybackHeaders = {}
  for (const [rawName, rawValue] of Object.entries(input as Record<string, unknown>)) {
    const name = SAFE_HEADER_NAMES[rawName.trim().toLowerCase()]
    const value = Array.isArray(rawValue) ? rawValue[0] : rawValue
    if (name && validHeaderValue(value) && value.trim()) output[name] = value.trim()
  }
  return output
}

/** Rule-provided headers are strict so hidden credential propagation cannot look accidental. */
export function sanitizeSpiderPlaybackHeaders(input: unknown): SpiderPlaybackHeaders {
  if (input === undefined || input === null || input === false || input === '') return {}
  if (typeof input === 'string') {
    let parsed: unknown
    try {
      parsed = JSON.parse(input)
    } catch {
      throw new Error('Spider 播放请求头不是有效 JSON')
    }
    return sanitizeSpiderPlaybackHeaders(parsed)
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Spider 播放请求头必须是对象')
  }
  const output = filterSpiderPlaybackHeaders(input)
  for (const [rawName, rawValue] of Object.entries(input as Record<string, unknown>)) {
    const name = rawName.trim().toLowerCase()
    if (!(name in SAFE_HEADER_NAMES) && rawValue !== undefined && rawValue !== null && rawValue !== false && rawValue !== '' && isCredentialHeaderName(name)) {
      throw new Error(`Spider 播放请求头不允许字段 ${rawName.trim().slice(0, 80)}`)
    }
  }
  return output
}

export function spiderPlaybackHeaderText(headers: SpiderPlaybackHeaders): string {
  return Object.entries(headers)
    .filter(([name]) => !['user-agent', 'referer'].includes(name.toLowerCase()))
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n')
}

export function isSpiderMediaCandidate(rawURL: string, contentType = ''): boolean {
  let url: URL
  try {
    url = new URL(rawURL)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const mime = contentType.split(';', 1)[0].trim().toLowerCase()
  if (/^(?:video\/mp4|application\/vnd\.apple\.mpegurl|application\/x-mpegurl|audio\/mpegurl)$/.test(mime)) return true
  if (/^(?:text\/html|application\/json|image\/|font\/)/.test(mime)) return false
  const path = url.pathname.toLowerCase()
  if (/\.(?:html?|php|aspx?|jsp)$/.test(path)) return false
  return /\.(?:m3u8|mp4|m4v|mov)$/.test(path) || /video\/tos/i.test(rawURL)
}

export function spiderMediaFormat(rawURL: string, contentType = ''): MediaFormat {
  const mime = contentType.split(';', 1)[0].trim().toLowerCase()
  if (/^(?:application\/vnd\.apple\.mpegurl|application\/x-mpegurl|audio\/mpegurl)$/.test(mime)) {
    return { kind: 'm3u8' }
  }
  if (mime === 'video/mp4') return { kind: 'mp4' }
  return classifyMediaURL(rawURL)
}

export function mergeSpiderPlaybackHeaders(
  current: Record<string, string>,
  extra: SpiderPlaybackHeaders
): Record<string, string> {
  const output = { ...current }
  for (const [rawName, value] of Object.entries(extra)) {
    for (const existing of Object.keys(output)) {
      if (existing.toLowerCase() === rawName.toLowerCase()) delete output[existing]
    }
    output[rawName] = value
  }
  return output
}
