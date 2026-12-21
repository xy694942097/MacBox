import { net, session } from 'electron'
import type { ClientRequest, Session } from 'electron'
import { createFetchHttpClient, HttpClient, HttpNetworkError } from '../core'
import { proxyConfigFromEnvironment, ProxyEnvironment } from './proxyConfig'

const CONFIG_SESSION_PARTITION = 'macbox-config'
const DEFAULT_MAX_CONFIG_BYTES = 12 * 1024 * 1024

function configSession(): Session {
  // In-memory and isolated from browsing/cloud-drive sessions. Its default is
  // the macOS system proxy; explicit process variables override it app-locally.
  return session.fromPartition(CONFIG_SESSION_PARTITION)
}

export async function configureConfigNetwork(env: ProxyEnvironment = process.env): Promise<void> {
  const proxy = proxyConfigFromEnvironment(env)
  if (proxy) await configSession().setProxy(proxy)
}

function abortError(): DOMException {
  return new DOMException('The operation was aborted', 'AbortError')
}

function requestBody(body: RequestInit['body']): Buffer | undefined {
  if (body === undefined || body === null || body === '') return undefined
  if (typeof body === 'string') return Buffer.from(body)
  if (body instanceof Uint8Array) return Buffer.from(body)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  throw new Error('配置请求不支持该请求体类型')
}

/** Chromium transport with a real final URL (Electron net.fetch returns url=""). */
async function electronConfigFetch(
  input: string | URL | Request,
  init: RequestInit | undefined,
  ses: Session,
  maxBytes: number
): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const requestHeaders: Record<string, string> = {}
  new Headers(init?.headers).forEach((value, key) => { requestHeaders[key] = value })
  const signal = init?.signal

  return new Promise<Response>((resolve, reject) => {
    let request: ClientRequest | undefined
    let finalURL = url
    let settled = false
    const cleanup = () => signal?.removeEventListener('abort', onAbort)
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onAbort = () => {
      request?.abort()
      fail(abortError())
    }

    if (signal?.aborted) {
      fail(abortError())
      return
    }

    try {
      request = net.request({
        url,
        method: init?.method ?? 'GET',
        headers: requestHeaders,
        session: ses,
        redirect: 'manual',
        credentials: 'omit',
        useSessionCookies: false
      })
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    request.on('redirect', (_status, _method, redirectURL) => {
      finalURL = redirectURL
      // Required synchronously in manual mode by Electron.
      request?.followRedirect()
    })
    request.on('error', fail)
    request.on('response', (incoming) => {
      const declaredLength = Number(incoming.headers['content-length'] ?? '')
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        request?.abort()
        fail(new HttpNetworkError('服务器响应内容过大'))
        return
      }

      const chunks: Buffer[] = []
      let received = 0
      incoming.on('data', (chunk) => {
        if (settled) return
        received += chunk.length
        if (received > maxBytes) {
          request?.abort()
          fail(new HttpNetworkError('服务器响应内容过大'))
          return
        }
        chunks.push(chunk)
      })
      incoming.on('aborted', () => fail(new Error('网络连接已中断')))
      incoming.on('error', fail)
      incoming.on('end', () => {
        if (settled) return
        const headers = new Headers()
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) value.forEach((item) => headers.append(key, item))
          else if (value !== undefined) headers.set(key, value)
        }
        const body = Buffer.concat(chunks)
        const response = new Response(body.length === 0 ? null : body, {
          status: incoming.statusCode,
          statusText: incoming.statusMessage,
          headers
        })
        Object.defineProperty(response, 'url', { value: finalURL })
        settled = true
        cleanup()
        resolve(response)
      })
    })

    try {
      const body = requestBody(init?.body)
      if (body) request.end(body)
      else request.end()
    } catch (error) {
      request.abort()
      fail(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

export function createConfigHttpClient(): HttpClient {
  const ses = configSession()
  return createFetchHttpClient({
    maxBytes: DEFAULT_MAX_CONFIG_BYTES,
    fetchImpl: (input, init) => electronConfigFetch(input, init, ses, DEFAULT_MAX_CONFIG_BYTES)
  })
}
