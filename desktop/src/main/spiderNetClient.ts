import { PassThrough, Readable } from 'node:stream'
import { net, session, type IncomingMessage, type Session } from 'electron'
import { DEFAULT_TIMEOUT_MS, HttpNetworkError, type HttpClient, type HttpRequestInit, type HttpResponse } from '../core/http'
import { assertSpiderHttpURL, assertSpiderIPAddress } from './jsSpider'
import { spiderProxy, spiderProxyConfig } from './proxyConfig'
import { resolvePublicSpiderAddresses, type SpiderDNSLookup } from './spiderNetwork'

const SPIDER_SESSION_PARTITION = 'macbox-spider'
/** Headers Chromium refuses to set on a request; the bridge already drops them. */
const HOP_BY_HOP_HEADERS = /^(host|content-length|connection|transfer-encoding|proxy-.*|upgrade)$/i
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

let spiderSession: { proxy: typeof spiderProxy; ready: Promise<SpiderNetSession> } | undefined

/** Serialize changes to the one in-memory partition. Drop pooled sockets on a switch. */
function openSpiderSession(): Promise<SpiderNetSession> {
  if (spiderSession?.proxy === spiderProxy) return spiderSession.ready
  const previous = spiderSession
  const config = spiderProxyConfig()
  const ready = (async () => {
    if (previous) await previous.ready.catch(() => undefined)
    const ses = session.fromPartition(SPIDER_SESSION_PARTITION, { cache: false })
    if (config || previous) await ses.setProxy(config ?? { mode: 'system' })
    if (previous) await ses.closeAllConnections()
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
  spiderSession = { proxy: spiderProxy, ready }
  return ready
}

async function prepareSpiderRequest(request: HttpRequestInit, lookup?: SpiderDNSLookup) {
  const url = assertSpiderHttpURL(request.url)
  if (request.redirect !== 'manual') throw new HttpNetworkError('Spider 传输必须逐跳校验重定向')
  const target = url.toString()
  const selected = spiderProxy
  await resolvePublicSpiderAddresses(url.hostname.replace(/^\[|\]$/g, ''), lookup)
  const state = await openSpiderSession()
  const direct = (await state.session.resolveProxy(target)) === 'DIRECT'
  if (selected !== spiderProxy) throw new HttpNetworkError('代理设置已变更，请重试')
  if (selected.mode === 'manual' && direct) throw new HttpNetworkError('手动代理未生效，已停止请求')
  if (request.signal?.aborted) throw new HttpNetworkError('Spider 网络请求已取消或超时')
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
  const outgoing = net.request({
    url: target,
    method: request.method ?? 'GET',
    headers,
    session: state.session,
    redirect: 'manual',
    credentials: 'omit',
    useSessionCookies: false
  })
  return { state, target, direct, outgoing }
}

/**
 * Chromium decodes a compressed body itself but keeps its headers, so the
 * encoding and length would describe bytes the caller never receives. A partial
 * (206) response is not decoded and keeps both.
 */
function responseHeaders(headers: Record<string, string | string[]>, status: number): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    result[name.toLowerCase()] = Array.isArray(value) ? value.join('\n') : value
  }
  if (status !== 206 && result['content-encoding']) {
    delete result['content-encoding']
    delete result['content-length']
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
      const { state, target, direct, outgoing } = await prepareSpiderRequest(request, options.lookup)
      if (direct) state.direct.add(target)
      try {
        return await new Promise<HttpResponse>((resolve, reject) => {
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
          outgoing.on('error', fail)
          outgoing.on('abort', () => fail(new HttpNetworkError('Spider 网络请求已取消或超时')))
          // Electron cancels manual redirects after this event. Surface the hop
          // to the existing Spider redirect loop instead of following it here.
          outgoing.on('redirect', (status, _method, location, headers) => finish(() => resolve({
            status, headers: { ...responseHeaders(headers, status), location }, body: Buffer.alloc(0), finalUrl: target
          })))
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

          if (request.signal?.aborted) return outgoing.abort()
          request.signal?.addEventListener('abort', onAbort, { once: true })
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

type MediaStream = Readable & { statusCode: number; headers: Record<string, string> }

/** Unbuffered manual proxy path. The loopback server still owns HLS, redirects and revocation. */
export async function openProxiedSpiderStream(request: HttpRequestInit): Promise<MediaStream> {
  if (spiderProxy.mode !== 'manual') throw new HttpNetworkError('手动代理未启用')
  const { outgoing } = await prepareSpiderRequest(request)
  return new Promise((resolve, reject) => {
    let stream: MediaStream | undefined
    const abort = () => outgoing.abort()
    const timer = setTimeout(abort, request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const cleanup = () => {
      clearTimeout(timer)
      request.signal?.removeEventListener('abort', abort)
    }
    const fail = (error: Error) => {
      cleanup()
      if (stream) stream.destroy(error)
      else reject(error)
    }
    outgoing.on('error', fail)
    outgoing.on('abort', () => fail(new HttpNetworkError('Spider 播放请求已取消或超时')))
    outgoing.on('redirect', (statusCode, _method, location) => {
      cleanup()
      resolve(Object.assign(Readable.from([]), { statusCode, headers: { location } }))
    })
    outgoing.on('response', (incoming) => {
      // Electron's IncomingMessage is a Node Readable at runtime.
      const body = incoming as unknown as Readable
      const headers = responseHeaders(incoming.headers, incoming.statusCode)
      const output = Object.assign(new PassThrough(), { statusCode: incoming.statusCode, headers })
      stream = output
      body.once('error', fail)
      incoming.on('aborted', () => fail(new HttpNetworkError('Spider 播放连接已中断')))
      output.once('close', () => {
        cleanup()
        if (!body.readableEnded) abort()
      })
      body.once('end', cleanup)
      resolve(output)
      body.on('data', () => timer.refresh())
      body.pipe(output)
    })
    if (request.signal?.aborted) return abort()
    request.signal?.addEventListener('abort', abort, { once: true })
    outgoing.end()
  })
}
