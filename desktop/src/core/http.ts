/**
 * Transport abstractions for the shared core. No Electron imports: tests can
 * inject a mock HttpClient and the Electron main process supplies a
 * fetch-based implementation with explicit limits.
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface HttpRequestInit {
  url: string
  method?: HttpMethod
  headers?: Record<string, string>
  body?: string | Uint8Array
  timeoutMs?: number
  /** Defaults to `follow`; login flows pass `manual` to capture redirect cookies. */
  redirect?: 'follow' | 'manual'
  accept?: string
  userAgent?: string
  /** Allows a newer scoped search to cancel in-flight repository requests. */
  signal?: AbortSignal
}

export interface HttpResponse {
  status: number
  body: Uint8Array
  headers?: Record<string, string>
  /** Final URL after redirects; callers use it to resolve relative references. */
  finalUrl?: string
}

export interface HttpClient {
  send(request: HttpRequestInit): Promise<HttpResponse>
}

export const DEFAULT_USER_AGENT = 'MacBox/0.2 (desktop; Electron)'
export const DEFAULT_ACCEPT = 'application/json, text/plain, */*'
export const DEFAULT_TIMEOUT_MS = 20_000

export function buildHttpRequest(url: string, timeoutMs: number = DEFAULT_TIMEOUT_MS): HttpRequestInit {
  return {
    url,
    timeoutMs,
    accept: DEFAULT_ACCEPT,
    userAgent: DEFAULT_USER_AGENT
  }
}

export class HttpNetworkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HttpNetworkError'
  }
}

export class HttpStatusError extends Error {
  readonly status: number
  constructor(status: number) {
    super(`服务器返回 HTTP ${status}`)
    this.name = 'HttpStatusError'
    this.status = status
  }
}

export interface FetchHttpClientOptions {
  /** Maximum accepted response body in bytes. */
  maxBytes?: number
  fetchImpl?: typeof fetch
}

function describeFetchError(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name
    if (name === 'AbortError' || name === 'TimeoutError') {
      return '请求超时，请检查网络或接口地址'
    }
    const cause = (error as Error & { cause?: unknown }).cause
    const causeMessage = cause instanceof Error ? cause.message : ''
    const causeCode =
      cause && typeof cause === 'object' && 'code' in cause
        ? String((cause as { code?: unknown }).code ?? '')
        : ''
    const message = [error.message || '', causeMessage, causeCode].filter(Boolean).join(' ')
    if (/ENOTFOUND|getaddrinfo/i.test(message)) return '无法解析服务器地址（DNS）'
    if (/ECONNREFUSED/i.test(message)) return '无法连接到服务器'
    if (/ENETUNREACH|EHOSTUNREACH|network is unreachable/i.test(message)) return '当前没有可用的网络连接'
    if (/socket hang up|ECONNRESET/i.test(message)) return '网络连接已中断'
    return message || '网络请求失败'
  }
  return '网络请求失败'
}

export function createFetchHttpClient(options: FetchHttpClientOptions = {}): HttpClient {
  const maxBytes = options.maxBytes ?? 12 * 1024 * 1024
  const fetchImpl = options.fetchImpl ?? fetch

  return {
    async send(request: HttpRequestInit): Promise<HttpResponse> {
      let url: URL
      try {
        url = new URL(request.url)
      } catch {
        throw new HttpNetworkError('接口地址无效')
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new HttpNetworkError('仅支持 http/https 地址')
      }
      const controller = new AbortController()
      const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const abort = (): void => controller.abort()
      if (request.signal?.aborted) controller.abort()
      else request.signal?.addEventListener('abort', abort, { once: true })
      try {
        const requestHeaders: Record<string, string> = {}
        const hasHeader = (name: string): boolean =>
          Object.keys(request.headers ?? {}).some((key) => key.toLowerCase() === name)
        if (!hasHeader('user-agent')) {
          requestHeaders['User-Agent'] = request.userAgent ?? DEFAULT_USER_AGENT
        }
        if (!hasHeader('accept')) {
          requestHeaders.Accept = request.accept ?? DEFAULT_ACCEPT
        }
        for (const [key, value] of Object.entries(request.headers ?? {})) {
          requestHeaders[key] = value
        }
        const method = request.method ?? 'GET'
        const init: RequestInit = {
          method,
          redirect: request.redirect ?? 'follow',
          signal: controller.signal,
          headers: requestHeaders
        }
        if (request.body !== undefined && request.body !== '') {
          init.body = request.body as unknown as NonNullable<RequestInit['body']>
        }
        const response = await fetchImpl(url.toString(), init)
        const contentLength = Number(response.headers.get('content-length') ?? '')
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          throw new HttpNetworkError('服务器响应内容过大')
        }
        let buffer: Uint8Array
        if (response.body) {
          // Enforce the cap while streaming. Calling arrayBuffer() first would
          // allow an unbounded/chunked response to allocate before rejection.
          const reader = response.body.getReader()
          const chunks: Uint8Array[] = []
          let total = 0
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            total += value.byteLength
            if (total > maxBytes) {
              await reader.cancel().catch(() => undefined)
              throw new HttpNetworkError('服务器响应内容过大')
            }
            chunks.push(value)
          }
          buffer = new Uint8Array(total)
          let offset = 0
          for (const chunk of chunks) {
            buffer.set(chunk, offset)
            offset += chunk.byteLength
          }
        } else {
          buffer = new Uint8Array(await response.arrayBuffer())
          if (buffer.length > maxBytes) throw new HttpNetworkError('服务器响应内容过大')
        }
        const responseHeaders: Record<string, string> = {}
        response.headers.forEach((value, key) => {
          if (key.toLowerCase() === 'set-cookie') return
          responseHeaders[key.toLowerCase()] = value
        })
        // Preserve every Set-Cookie line (the login flow's manual redirect
        // handling needs intermediate cookies; a plain forEach joins them
        // ambiguously because cookie Expires attributes contain commas).
        const setCookieCapable = response.headers as unknown as {
          getSetCookie?: () => string[]
        }
        const setCookies =
          typeof setCookieCapable.getSetCookie === 'function'
            ? setCookieCapable.getSetCookie()
            : []
        if (setCookies.length > 0) {
          responseHeaders['set-cookie'] = setCookies.join('\n')
        } else {
          const single = response.headers.get('set-cookie')
          if (single) responseHeaders['set-cookie'] = single
        }
        return {
          status: response.status,
          body: buffer,
          headers: responseHeaders,
          finalUrl: response.url || url.toString()
        }
      } catch (error) {
        if (error instanceof HttpNetworkError) throw error
        throw new HttpNetworkError(describeFetchError(error))
      } finally {
        clearTimeout(timer)
        request.signal?.removeEventListener('abort', abort)
      }
    }
  }
}
