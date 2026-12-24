import { net, session, type ClientRequest, type IncomingMessage, type Session } from 'electron'
import { DEFAULT_TIMEOUT_MS, HttpNetworkError, type HttpClient, type HttpRequestInit, type HttpResponse } from '../core/http'
import { assertSpiderHttpURL, assertSpiderIPAddress } from './jsSpider'
import { proxyConfigFromEnvironment } from './proxyConfig'
import { resolvePublicSpiderAddresses, type SpiderDNSLookup } from './spiderNetwork'

const SPIDER_SESSION_PARTITION = 'macbox-spider'
/** Headers Chromium refuses to set on a request; the bridge already drops them. */
const HOP_BY_HOP_HEADERS = /^(host|content-length|connection|transfer-encoding|proxy-|upgrade)$/i
const REFUSED_ADDRESS_MESSAGE = 'Spider 网络地址不得指向本机、私网、链路本地或保留地址'

export interface SpiderNetHttpClientOptions {
  maxBytes: number
  lookup?: SpiderDNSLookup
}

interface SpiderNetSession {
  session: Session
  /** URLs whose connection Chromium resolves itself, so the connected address is checked. */
  direct: Set<string>
  /** URLs the connected-address check refused. */
  refused: Set<string>
}

let spiderSession: Promise<SpiderNetSession> | undefined

/**
 * One isolated Chromium session for every Python Spider request. It shares no
 * cookies or cache with browsing, follows the system proxy, and switches to the
 * process proxy variables when they are set.
 */
function openSpiderSession(): Promise<SpiderNetSession> {
  spiderSession ??= (async () => {
    const ses = session.fromPartition(SPIDER_SESSION_PARTITION, { cache: false })
    const proxy = proxyConfigFromEnvironment(process.env)
    if (proxy) await ses.setProxy(proxy)
    const state: SpiderNetSession = { session: ses, direct: new Set(), refused: new Set() }
    ses.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      // Chromium resolves the name again. On a direct connection refuse one that
      // landed on a forbidden address; through a proxy the address is the proxy's.
      // Electron reports the connected address at runtime but does not type it.
      const ip = (details as { ip?: string }).ip
      if (ip && state.direct.has(new URL(details.url).toString())) {
        try {
          assertSpiderIPAddress(ip)
        } catch {
          state.refused.add(details.url)
          callback({ cancel: true })
          return
        }
      }
      callback({})
    })
    return state
  })()
  return spiderSession
}

/**
 * Chromium decodes a compressed body itself but keeps its headers, so the
 * encoding and length would describe bytes the caller never receives. A partial
 * (206) response is not decoded and keeps both.
 */
function responseHeaders(headers: Record<string, string | string[]>, status: number): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    if (status !== 206 && (lower === 'content-encoding' || lower === 'content-length')) continue
    result[lower] = Array.isArray(value) ? value.join('\n') : value
  }
  return result
}

function spiderError(error: unknown): HttpNetworkError {
  if (error instanceof HttpNetworkError) return error
  return new HttpNetworkError(error instanceof Error ? error.message : 'Spider 网络请求失败')
}

/**
 * The Spider HTTP transport for the running app: Chromium's own network stack
 * and proxy rules instead of a Node socket. The target addresses are resolved
 * and checked first, and a direct connection is refused if Chromium then
 * connects to a forbidden address; through a proxy the proxy resolves the
 * target, so only the first check applies.
 */
export function createSpiderNetHttpClient(options: SpiderNetHttpClientOptions): HttpClient {
  return {
    async send(request: HttpRequestInit): Promise<HttpResponse> {
      const url = assertSpiderHttpURL(request.url)
      if ((request.redirect ?? 'follow') !== 'manual') {
        throw new HttpNetworkError('Spider 传输必须逐跳校验重定向')
      }
      const target = url.toString()
      await resolvePublicSpiderAddresses(url.hostname.replace(/^\[|\]$/g, ''), options.lookup)
      const state = await openSpiderSession()
      const direct = (await state.session.resolveProxy(target)) === 'DIRECT'
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(request.headers ?? {})) {
        if (!HOP_BY_HOP_HEADERS.test(name)) headers[name] = value
      }
      if (!Object.keys(headers).some((key) => key.toLowerCase() === 'user-agent')) {
        headers['User-Agent'] = request.userAgent ?? 'MacBox/0.3 (Spider restricted network)'
      }
      if (!Object.keys(headers).some((key) => key.toLowerCase() === 'accept')) {
        headers.Accept = request.accept ?? '*/*'
      }
      if (direct) state.direct.add(target)
      try {
        return await new Promise<HttpResponse>((resolve, reject) => {
          let outgoing: ClientRequest
          try {
            outgoing = net.request({
              url: target,
              method: request.method ?? 'GET',
              headers,
              session: state.session,
              redirect: 'manual',
              credentials: 'omit',
              useSessionCookies: false
            })
          } catch (error) {
            reject(error)
            return
          }
          let settled = false
          const timer = setTimeout(() => outgoing.abort(), request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
          const onAbort = (): void => outgoing.abort()
          const finish = (action: () => void): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            request.signal?.removeEventListener('abort', onAbort)
            action()
          }
          const fail = (error: unknown): void => finish(() => {
            if (state.refused.delete(target)) reject(new Error(REFUSED_ADDRESS_MESSAGE))
            else reject(error)
          })
          if (request.signal?.aborted) outgoing.abort()
          else request.signal?.addEventListener('abort', onAbort, { once: true })

          outgoing.on('error', fail)
          outgoing.on('abort', () => fail(new HttpNetworkError('Spider 网络请求已取消或超时')))
          outgoing.on('response', (incoming: IncomingMessage) => {
            const declared = Number(incoming.headers['content-length'] ?? '')
            if (Number.isFinite(declared) && declared > options.maxBytes) {
              fail(new HttpNetworkError('Spider 服务器响应内容过大'))
              outgoing.abort()
              return
            }
            const chunks: Buffer[] = []
            let received = 0
            incoming.on('data', (chunk: Buffer) => {
              received += chunk.length
              if (received > options.maxBytes) {
                fail(new HttpNetworkError('Spider 服务器响应内容过大'))
                outgoing.abort()
                return
              }
              chunks.push(chunk)
            })
            incoming.on('aborted', () => fail(new HttpNetworkError('Spider 网络连接已中断')))
            incoming.on('error', fail)
            incoming.on('end', () => finish(() => resolve({
              status: incoming.statusCode,
              headers: responseHeaders(incoming.headers, incoming.statusCode),
              body: Buffer.concat(chunks, received),
              finalUrl: target
            })))
          })

          if (request.body === undefined || request.body === '') outgoing.end()
          else outgoing.end(typeof request.body === 'string' ? request.body : Buffer.from(request.body))
        })
      } catch (error) {
        throw spiderError(error)
      } finally {
        state.direct.delete(target)
      }
    }
  }
}
