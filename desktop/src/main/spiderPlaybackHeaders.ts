import { session } from 'electron'
import { assertSpiderHttpURL } from './jsSpider'
import {
  createSpiderPlaybackChildTicket,
  createSpiderPlaybackProxyURL,
  createSpiderPlaybackTicket,
  isSpiderPlaybackProxyURL,
  removeSpiderPlaybackProxyTicket,
  type SpiderPlaybackProxyTicket
} from './spiderPlaybackProxy'
import {
  sanitizeSpiderPlaybackHeaders,
  type SpiderPlaybackHeaders
} from './spiderPlayback'

interface ActivePlayback {
  ticket: SpiderPlaybackProxyTicket
}

const active = new Map<number, ActivePlayback>()
const generations = new Map<number, number>()
let installed = false

function install(): void {
  if (installed) return
  installed = true
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const id = details.webContentsId
      const playback = id === undefined ? undefined : active.get(id)
      if (!playback) {
        callback({})
        return
      }
      if (details.resourceType !== 'media' && details.resourceType !== 'xhr') {
        callback({})
        return
      }
      // Chromium only connects to the loopback proxy. The proxy performs the
      // actual request through Node with a pinned, prevalidated DNS answer.
      if (isSpiderPlaybackProxyURL(details.url)) {
        callback({})
        return
      }
      try {
        assertSpiderHttpURL(details.url)
      } catch {
        callback({ cancel: true })
        return
      }
      const child = createSpiderPlaybackChildTicket(playback.ticket, details.url)
      void createSpiderPlaybackProxyURL(child, details.url)
        .then((redirectURL) => callback({ redirectURL }))
        .catch(() => callback({ cancel: true }))
    }
  )
}

export function beginSpiderPlaybackResolution(webContentsId: number): number {
  const generation = (generations.get(webContentsId) ?? 0) + 1
  generations.set(webContentsId, generation)
  clearActiveSpiderPlayback(webContentsId)
  return generation
}

export function registerSpiderPlaybackHeaders(
  webContentsId: number,
  generation: number,
  rawURL: string,
  rawHeaders: unknown
): SpiderPlaybackHeaders {
  if (generations.get(webContentsId) !== generation) throw new Error('Spider 播放解析已过期')
  const headers = sanitizeSpiderPlaybackHeaders(rawHeaders)
  const url = assertSpiderHttpURL(rawURL).toString()
  clearActiveSpiderPlayback(webContentsId)
  active.set(webContentsId, {
    ticket: createSpiderPlaybackTicket(url, headers)
  })
  install()
  return headers
}

/** Replace the renderer-facing URL so all media and HLS subrequests use the pinned proxy. */
export async function resolveSpiderPlaybackProxyURL(webContentsId: number, generation: number): Promise<string> {
  if (generations.get(webContentsId) !== generation) throw new Error('Spider 播放解析已过期')
  const playback = active.get(webContentsId)
  if (!playback) {
    throw new Error('Spider 播放上下文已失效')
  }
  return createSpiderPlaybackProxyURL(playback.ticket)
}

function clearActiveSpiderPlayback(webContentsId: number): void {
  const playback = active.get(webContentsId)
  if (playback) removeSpiderPlaybackProxyTicket(playback.ticket)
  active.delete(webContentsId)
}

export function clearSpiderPlaybackHeaders(webContentsId: number): void {
  generations.set(webContentsId, (generations.get(webContentsId) ?? 0) + 1)
  clearActiveSpiderPlayback(webContentsId)
}

export function destroySpiderPlaybackHeaders(webContentsId: number): void {
  clearActiveSpiderPlayback(webContentsId)
  generations.delete(webContentsId)
}
