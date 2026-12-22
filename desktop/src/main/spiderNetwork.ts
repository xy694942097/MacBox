import { lookup as dnsLookup } from 'node:dns/promises'
import * as http from 'node:http'
import * as https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import {
  DEFAULT_TIMEOUT_MS,
  HttpNetworkError,
  type HttpClient,
  type HttpRequestInit,
  type HttpResponse
} from '../core/http'
import { assertSpiderHttpURL, assertSpiderIPAddress } from './jsSpider'

export interface SpiderAddress { address: string; family: number }
export type SpiderDNSLookup = (hostname: string, options: { all: true; verbatim: true }) => Promise<SpiderAddress[]>

/** Resolve once, reject every forbidden candidate, and pin this result to the socket. */
export async function resolvePublicSpiderAddresses(
  hostname: string,
  lookup: SpiderDNSLookup = (host, options) => dnsLookup(host, options)
): Promise<SpiderAddress[]> {
  if (isIP(hostname)) {
    assertSpiderIPAddress(hostname)
    return [{ address: hostname, family: isIP(hostname) }]
  }
  let addresses: SpiderAddress[]
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true })
  } catch {
    throw new HttpNetworkError('无法解析 Spider 服务器地址（DNS）')
  }
  if (addresses.length === 0 || addresses.length > 32) throw new HttpNetworkError('Spider DNS 解析结果无效')
  for (const { address } of addresses) assertSpiderIPAddress(address)
  return addresses
}

export interface PinnedSpiderStreamOptions {
  lookup?: SpiderDNSLookup
}

/** Open one unbuffered media response without giving Chromium a second DNS resolution. */
export async function openPinnedSpiderStream(
  request: HttpRequestInit,
  options: PinnedSpiderStreamOptions = {}
): Promise<http.IncomingMessage> {
  const url = assertSpiderHttpURL(request.url)
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = await resolvePublicSpiderAddresses(hostname, options.lookup)
  const lookup = createPinnedSpiderLookup(addresses)
  const transport = url.protocol === 'https:' ? https : http
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    const outgoing = transport.request(url, {
      method: request.method ?? 'GET',
      headers: request.headers,
      lookup,
      signal: request.signal,
      servername: hostname,
      agent: false
    }, resolve)
    outgoing.on('timeout', () => outgoing.destroy(new HttpNetworkError('Spider 播放连接超时')))
    outgoing.on('error', reject)
    outgoing.setTimeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    outgoing.end(request.body)
  }).catch((error: unknown) => {
    if (error instanceof HttpNetworkError) throw error
    if (error instanceof Error && error.name === 'AbortError') throw new HttpNetworkError('Spider 播放请求已取消')
    throw new HttpNetworkError(error instanceof Error ? error.message : 'Spider 播放请求失败')
  })
}

export interface PinnedSpiderHttpClientOptions {
  maxBytes: number
  lookup?: SpiderDNSLookup
}

/** Serve only the already validated candidates; never ask the system resolver again. */
export function createPinnedSpiderLookup(addresses: SpiderAddress[]): LookupFunction {
  return (_host, lookupOptions, callback) => {
    const family = typeof lookupOptions === 'number' ? lookupOptions : lookupOptions.family ?? 0
    const candidates = family ? addresses.filter((entry) => entry.family === family) : addresses
    if (candidates.length === 0) {
      callback(new Error('Spider DNS 地址族不可用'), '', 0)
      return
    }
    if (typeof lookupOptions === 'object' && lookupOptions.all) {
      callback(null, candidates)
    } else {
      callback(null, candidates[0].address, candidates[0].family)
    }
  }
}

/** A redirect-manual transport whose DNS answers cannot change after validation. */
export function createPinnedSpiderHttpClient(options: PinnedSpiderHttpClientOptions): HttpClient {
  return {
    async send(request: HttpRequestInit): Promise<HttpResponse> {
      const url = assertSpiderHttpURL(request.url)
      if ((request.redirect ?? 'follow') !== 'manual') {
        throw new HttpNetworkError('Spider 传输必须逐跳校验重定向')
      }
      const hostname = url.hostname.replace(/^\[|\]$/g, '')
      const addresses = await resolvePublicSpiderAddresses(hostname, options.lookup)
      const lookup = createPinnedSpiderLookup(addresses)
      const controller = new AbortController()
      const abort = (): void => controller.abort()
      if (request.signal?.aborted) controller.abort()
      else request.signal?.addEventListener('abort', abort, { once: true })
      const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      try {
        return await new Promise<HttpResponse>((resolve, reject) => {
          const headers: Record<string, string> = { ...request.headers }
          if (!Object.keys(headers).some((key) => key.toLowerCase() === 'user-agent')) {
            headers['User-Agent'] = request.userAgent ?? 'MacBox/0.3 (Spider restricted network)'
          }
          if (!Object.keys(headers).some((key) => key.toLowerCase() === 'accept')) {
            headers.Accept = request.accept ?? '*/*'
          }
          const transport = url.protocol === 'https:' ? https : http
          const outgoing = transport.request(url, {
            method: request.method ?? 'GET',
            headers,
            lookup,
            signal: controller.signal,
            servername: hostname,
            agent: false
          }, (response) => {
            const chunks: Buffer[] = []
            let total = 0
            response.on('data', (chunk: Buffer) => {
              total += chunk.length
              if (total > options.maxBytes) {
                response.destroy(new HttpNetworkError('Spider 服务器响应内容过大'))
                return
              }
              chunks.push(chunk)
            })
            response.on('error', reject)
            response.on('end', () => {
              const responseHeaders: Record<string, string> = {}
              for (const [name, value] of Object.entries(response.headers)) {
                if (value !== undefined) responseHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join('\n') : value
              }
              resolve({
                status: response.statusCode ?? 0,
                headers: responseHeaders,
                body: Buffer.concat(chunks, total),
                finalUrl: url.toString()
              })
            })
          })
          outgoing.on('timeout', () => outgoing.destroy(new HttpNetworkError('Spider 网络请求超时')))
          outgoing.on('error', reject)
          outgoing.setTimeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
          outgoing.end(request.body)
        })
      } catch (error) {
        if (error instanceof HttpNetworkError) throw error
        if (error instanceof Error && error.name === 'AbortError') throw new HttpNetworkError('Spider 网络请求已取消或超时')
        throw new HttpNetworkError(error instanceof Error ? error.message : 'Spider 网络请求失败')
      } finally {
        clearTimeout(timer)
        request.signal?.removeEventListener('abort', abort)
      }
    }
  }
}
