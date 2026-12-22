import { session } from 'electron'
import { assertSpiderHttpURL } from './jsSpider'
import {
  mergeSpiderPlaybackHeaders,
  sanitizeSpiderPlaybackHeaders,
  type SpiderPlaybackHeaders
} from './spiderPlayback'

interface ActivePlayback {
  url: string
  origin: string
  origins: Set<string>
  headers: SpiderPlaybackHeaders
  expiresAt: number
}

const active = new Map<number, ActivePlayback>()
let installed = false
const TTL_MS = 30 * 60 * 1000

function install(): void {
  if (installed) return
  installed = true
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const id = details.webContentsId
      const playback = id === undefined ? undefined : active.get(id)
      if (!playback || playback.expiresAt < Date.now()) {
        if (id !== undefined) active.delete(id)
        callback({ requestHeaders: details.requestHeaders })
        return
      }
      if (details.resourceType !== 'media' && details.resourceType !== 'xhr') {
        callback({ requestHeaders: details.requestHeaders })
        return
      }
      try {
        const target = assertSpiderHttpURL(details.url)
        const referrerOrigin = details.referrer ? new URL(details.referrer).origin : ''
        const matches = target.toString() === playback.url
          || playback.origins.has(target.origin)
          || (referrerOrigin !== '' && playback.origins.has(referrerOrigin))
        if (!matches) {
          callback({ requestHeaders: details.requestHeaders })
          return
        }
        playback.origins.add(target.origin)
        callback({ requestHeaders: mergeSpiderPlaybackHeaders(details.requestHeaders, playback.headers) })
      } catch {
        callback({ requestHeaders: details.requestHeaders })
      }
    }
  )
}

export function registerSpiderPlaybackHeaders(
  webContentsId: number,
  rawURL: string,
  rawHeaders: unknown
): SpiderPlaybackHeaders {
  const headers = sanitizeSpiderPlaybackHeaders(rawHeaders)
  if (Object.keys(headers).length === 0) {
    active.delete(webContentsId)
    return headers
  }
  const url = assertSpiderHttpURL(rawURL).toString()
  const origin = new URL(url).origin
  active.set(webContentsId, {
    url,
    origin,
    origins: new Set([origin]),
    headers,
    expiresAt: Date.now() + TTL_MS
  })
  install()
  return headers
}

export function clearSpiderPlaybackHeaders(webContentsId: number): void {
  active.delete(webContentsId)
}
