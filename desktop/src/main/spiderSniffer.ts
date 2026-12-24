import { BrowserWindow, session, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import type { MediaFormat } from '../core'
import { assertSpiderHttpURL } from './jsSpider'
import { proxyConfigFromEnvironment } from './proxyConfig'
import {
  filterSpiderPlaybackHeaders,
  isSpiderMediaCandidate,
  spiderMediaFormat,
  spiderPlaybackHeaderText,
  type SpiderPlaybackHeaders
} from './spiderPlayback'

export interface SpiderSniffRequest {
  url: string
  headers?: SpiderPlaybackHeaders
  timeoutMs?: number
}

export interface SpiderSniffResult {
  url: string
  headers: SpiderPlaybackHeaders
  format: MediaFormat
}

const MAX_SNIFF_REQUESTS = 300

export async function sniffSpiderPlayback(request: SpiderSniffRequest): Promise<SpiderSniffResult> {
  const target = assertSpiderHttpURL(request.url)
  const initialHeaders = filterSpiderPlaybackHeaders(request.headers)
  // Box/FongMi parse in Android WebView, whose default UA is mobile. Electron's
  // desktop UA can select a different player implementation on the same page.
  if (!initialHeaders['User-Agent']) {
    initialHeaders['User-Agent'] = `Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Mobile Safari/537.36`
  }
  const isolated: Session = session.fromPartition(`macbox-spider-sniff-${randomUUID()}`, { cache: false })
  // Same egress as the Spider HTTP bridge: the process proxy variables when set, else the system proxy.
  const proxy = proxyConfigFromEnvironment(process.env)
  if (proxy) await isolated.setProxy(proxy)
  isolated.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  isolated.setPermissionCheckHandler(() => false)

  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 720,
    webPreferences: {
      session: isolated,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      plugins: false,
      offscreen: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  })
  window.webContents.setAudioMuted(true)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  isolated.on('will-download', (event) => event.preventDefault())

  let timer: NodeJS.Timeout | undefined
  const requestHeaders = new Map<number, SpiderPlaybackHeaders>()
  let requestCount = 0
  let settled = false

  try {
    return await new Promise<SpiderSniffResult>((resolve, reject) => {
      const done = (action: () => void): void => {
        if (settled) return
        settled = true
        action()
      }
      const fail = (message: string): void => done(() => reject(new Error(message)))

      isolated.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
        if (details.resourceType === 'image' || details.resourceType === 'font' || details.resourceType === 'ping') {
          callback({ cancel: true })
          return
        }
        requestCount += 1
        if (requestCount > MAX_SNIFF_REQUESTS) {
          callback({ cancel: true })
          fail('Spider 网页解析请求数超过限制')
          return
        }
        try {
          assertSpiderHttpURL(details.url)
          callback({})
        } catch {
          callback({ cancel: true })
          if (details.resourceType === 'mainFrame') fail('Spider 网页解析目标不是允许的公网 HTTP(S) 地址')
        }
      })

      isolated.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
        const headers = filterSpiderPlaybackHeaders(details.requestHeaders)
        requestHeaders.set(details.id, headers)
        // Box/FongMi detect media in shouldInterceptRequest, before the WebView
        // downloads it. Electron exposes the real request headers at this point.
        if (isSpiderMediaCandidate(details.url)) {
          try {
            const parsed = assertSpiderHttpURL(details.url)
            const format = spiderMediaFormat(parsed.toString())
            if (format.kind !== 'unsupported') {
              callback({ cancel: true })
              done(() => resolve({ url: parsed.toString(), headers, format }))
              return
            }
          } catch {
            callback({ cancel: true })
            return
          }
        }
        callback({ requestHeaders: details.requestHeaders })
      })

      isolated.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
        const status = details.statusCode ?? 0
        if (details.resourceType === 'mainFrame' && status >= 400) {
          callback({ cancel: true })
          fail(`Spider 播放页返回 HTTP ${status}，未尝试绕过`)
          return
        }
        const contentType = details.responseHeaders?.['content-type']?.[0]
          ?? details.responseHeaders?.['Content-Type']?.[0]
          ?? ''
        if (status >= 200 && status < 300 && isSpiderMediaCandidate(details.url, contentType)) {
          try {
            const parsed = assertSpiderHttpURL(details.url)
            const format = spiderMediaFormat(parsed.toString(), contentType)
            if (format.kind !== 'unsupported') {
              const result = {
                url: parsed.toString(),
                headers: requestHeaders.get(details.id) ?? {},
                format
              }
              callback({ cancel: true })
              done(() => resolve(result))
              return
            }
          } catch {
            callback({ cancel: true })
            return
          }
        }
        callback({})
      })

      window.webContents.on('will-navigate', (event, url) => {
        try {
          assertSpiderHttpURL(url)
        } catch {
          event.preventDefault()
          fail('Spider 网页解析导航目标不是允许的公网 HTTP(S) 地址')
        }
      })
      window.webContents.on('did-fail-load', (_event, errorCode, _description, _validatedURL, isMainFrame) => {
        if (isMainFrame && errorCode !== -3 && !settled) fail(`Spider 播放页加载失败（${errorCode}）`)
      })
      window.webContents.on('render-process-gone', () => fail('Spider 网页解析进程已退出'))
      window.webContents.on('did-finish-load', () => {
        if (settled) return
        void window.webContents.executeJavaScript(`
          (function() {
            if (window.__macboxSpiderPlaybackObserver) return true;
            function playVideos() {
              document.querySelectorAll('video').forEach(function(video) {
                video.muted = true;
                const promise = video.play();
                if (promise && promise.catch) promise.catch(function() {});
              });
            }
            window.__macboxSpiderPlaybackObserver = new MutationObserver(playVideos);
            window.__macboxSpiderPlaybackObserver.observe(document.documentElement, { childList: true, subtree: true });
            playVideos();
            return true;
          })();
        `).catch(() => undefined)
      })

      timer = setTimeout(() => fail('Spider 网页解析超时，未找到可播放的 MP4/M3U8'), request.timeoutMs ?? 20_000)
      const loadOptions: Parameters<BrowserWindow['loadURL']>[1] = {}
      if (initialHeaders['User-Agent']) loadOptions.userAgent = initialHeaders['User-Agent']
      if (initialHeaders.Referer) loadOptions.httpReferrer = initialHeaders.Referer
      const extraHeaders = spiderPlaybackHeaderText(initialHeaders)
      if (extraHeaders) loadOptions.extraHeaders = extraHeaders
      void window.loadURL(target.toString(), loadOptions).catch(() => {
        if (!settled) fail('Spider 播放页加载失败')
      })
    })
  } finally {
    if (timer) clearTimeout(timer)
    isolated.webRequest.onBeforeRequest(null)
    isolated.webRequest.onBeforeSendHeaders(null)
    isolated.webRequest.onHeadersReceived(null)
    if (!window.isDestroyed()) window.destroy()
    await isolated.clearCache().catch(() => undefined)
    await isolated.clearStorageData().catch(() => undefined)
    await isolated.clearAuthCache().catch(() => undefined)
  }
}
