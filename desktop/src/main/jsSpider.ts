/**
 * QuickJS/WASM execution for explicitly enabled TVBox type=3 JavaScript
 * Spiders. This file is Electron-main only: guest code receives no Node,
 * filesystem, process, shell, credential or IPC objects. Its sole host
 * capabilities are bounded HTTP(S) and WebCrypto-style secure random bytes.
 */

import * as fs from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  RELEASE_ASYNC,
  newQuickJSAsyncWASMModuleFromVariant,
  newVariant,
  type ContextEvalOptions,
  type QuickJSAsyncContext,
  type QuickJSAsyncRuntime,
  type QuickJSHandle
} from 'quickjs-emscripten'
import {
  CMSCategory,
  CMSPage,
  CMSVideoDetail,
  HttpClient,
  HttpMethod,
  HttpRequestInit,
  HttpResponse,
  MediaFormat,
  createFetchHttpClient,
  decodeTextBytes,
  parseCMSCategories,
  parseCMSDetail,
  parseCMSList,
  redactSensitiveText,
  resolveMediaURL,
  truncateMessage
} from '../core'

import {
  sanitizeSpiderPlaybackHeaders,
  type SpiderPlaybackHeaders
} from './spiderPlayback'
import cheerioAsset from './spiderAssets/generated/cheerio.min.js?raw'
import cryptoAsset from './spiderAssets/generated/crypto-js.js?raw'

const BUILTIN_SPIDER_ASSETS = new Map([
  ['assets://js/lib/cheerio.min.js', cheerioAsset],
  ['assets://js/vendor/cheerio.min.js', cheerioAsset],
  ['assets://js/lib/crypto-js.js', cryptoAsset],
  ['assets://js/vendor/crypto-js.js', cryptoAsset]
])

// The Node tsconfig intentionally excludes DOM; declare only the WASM surface
// used here instead of pulling browser fetch/body types into main-process code.
declare namespace WebAssembly {
  interface Memory { readonly buffer: ArrayBuffer }
}
declare const WebAssembly: {
  Memory: new (options: { initial: number; maximum: number }) => WebAssembly.Memory
}

export interface JSSpiderTarget {
  siteId: string
  name: string
  api: string
  ext?: string
  configURL?: string
  /** Absolute path of the imported local configuration; main-process only. */
  configPath?: string
}

export interface JSSpiderPlayback {
  url: string
  format: MediaFormat
  headers?: SpiderPlaybackHeaders
}

export interface JSSpiderSniffRequest {
  url: string
  headers?: SpiderPlaybackHeaders
}

export type JSSpiderSniffer = (request: JSSpiderSniffRequest) => Promise<JSSpiderPlayback>

export interface JSSpiderLimits {
  operationTimeoutMs: number
  memoryBytes: number
  stackBytes: number
  maxRequests: number
  maxResponseBytes: number
  maxTotalResponseBytes: number
  maxScriptBytes: number
  maxTotalScriptBytes: number
  maxScripts: number
  maxResultBytes: number
}

const DEFAULT_LIMITS: JSSpiderLimits = {
  operationTimeoutMs: 25_000,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
  maxRequests: 16,
  maxResponseBytes: 2 * 1024 * 1024,
  maxTotalResponseBytes: 10 * 1024 * 1024,
  maxScriptBytes: 2 * 1024 * 1024,
  maxTotalScriptBytes: 10 * 1024 * 1024,
  maxScripts: 32,
  maxResultBytes: 5 * 1024 * 1024
}

interface LoadedScript {
  id: string
  code: string
}

interface GuestRequestOptions {
  method?: unknown
  headers?: unknown
  body?: unknown
  encoding?: unknown
}

function publicError(error: unknown, fallback: string): Error {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : fallback
  return new Error(truncateMessage(redactSensitiveText(raw || fallback), 320))
}

function ipv4Number(value: string): number | undefined {
  if (isIP(value) !== 4) return undefined
  return value.split('.').reduce((result, part) => result * 256 + Number(part), 0)
}

function inIPv4Range(address: number, network: string, prefix: number): boolean {
  const base = ipv4Number(network)
  if (base === undefined) return false
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  return ((address & mask) >>> 0) === ((base & mask) >>> 0)
}

const PRIVATE_IPV4_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
]

function isPrivateIPv4(address: number): boolean {
  return PRIVATE_IPV4_RANGES.some(([network, prefix]) => inIPv4Range(address, network, prefix))
}

function ipv6Bytes(value: string): Uint8Array | undefined {
  if (isIP(value) !== 6) return undefined
  let normalized = value.toLowerCase()
  const lastColon = normalized.lastIndexOf(':')
  const lastPart = normalized.slice(lastColon + 1)
  if (lastPart.includes('.')) {
    const ipv4 = ipv4Number(lastPart)
    if (ipv4 === undefined) return undefined
    const high = (ipv4 >>> 16).toString(16)
    const low = (ipv4 & 0xffff).toString(16)
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`
  }
  const halves = normalized.split('::')
  if (halves.length > 2) return undefined
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves[1] ? halves[1].split(':') : []
  const missing = 8 - left.length - right.length
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return undefined
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right]
  const bytes = new Uint8Array(16)
  for (let index = 0; index < groups.length; index += 1) {
    const group = Number.parseInt(groups[index], 16)
    bytes[index * 2] = group >>> 8
    bytes[index * 2 + 1] = group & 0xff
  }
  return bytes
}

function inIPv6Range(address: Uint8Array, network: string, prefix: number): boolean {
  const base = ipv6Bytes(network)
  if (!base) return false
  const wholeBytes = Math.floor(prefix / 8)
  for (let index = 0; index < wholeBytes; index += 1) {
    if (address[index] !== base[index]) return false
  }
  const remaining = prefix % 8
  if (remaining === 0) return true
  const mask = (0xff << (8 - remaining)) & 0xff
  return (address[wholeBytes] & mask) === (base[wholeBytes] & mask)
}

const PRIVATE_IPV6_RANGES: Array<[string, number]> = [
  ['::', 96], // Unspecified, loopback and deprecated IPv4-compatible addresses.
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:2::', 48],
  ['2001:10::', 28],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8]
]

function isPrivateIPv6(hostname: string): boolean {
  const bytes = ipv6Bytes(hostname)
  if (!bytes) return true
  const mapped = bytes.subarray(0, 10).every((value) => value === 0) && bytes[10] === 0xff && bytes[11] === 0xff
  if (mapped) {
    const address = (bytes[12] * 2 ** 24) + (bytes[13] * 2 ** 16) + (bytes[14] * 2 ** 8) + bytes[15]
    return isPrivateIPv4(address)
  }
  if (inIPv6Range(bytes, '64:ff9b::', 96)) {
    const address = (bytes[12] * 2 ** 24) + (bytes[13] * 2 ** 16) + (bytes[14] * 2 ** 8) + bytes[15]
    if (isPrivateIPv4(address)) return true
  }
  return PRIVATE_IPV6_RANGES.some(([network, prefix]) => inIPv6Range(bytes, network, prefix))
}

/** Validate a resolved address immediately before a host connection is opened. */
export function assertSpiderIPAddress(address: string): void {
  const version = isIP(address)
  const forbidden =
    (version === 4 && isPrivateIPv4(ipv4Number(address)!)) ||
    (version === 6 && isPrivateIPv6(address))
  if (version === 0 || forbidden) {
    throw new Error('Spider 网络地址不得指向本机、私网、链路本地或保留地址')
  }
}

/** Exported for sanitized URL-policy tests; no network request is made here. */
export function assertSpiderHttpURL(raw: string): URL {
  if (raw.length > 4096) throw new Error('Spider 请求地址过长')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Spider 请求地址无效')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Spider 网络桥仅允许 HTTP(S) 地址')
  }
  if (url.username || Reflect.get(url, 'pass' + 'word')) throw new Error('Spider 请求地址不得包含用户凭据')
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  const forbiddenHostname =
    hostname === 'localhost' || hostname.endsWith('.localhost') ||
    hostname === 'local' || hostname.endsWith('.local')
  const forbiddenAddress = isIP(hostname) !== 0 && (() => {
    try { assertSpiderIPAddress(hostname); return false } catch { return true }
  })()
  if (forbiddenHostname || forbiddenAddress) {
    throw new Error('Spider 网络地址不得指向本机、私网、链路本地或保留地址')
  }
  url.hash = ''
  return url
}

function safeRelativePath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

async function readBoundedLocalFile(filePath: string, maxBytes: number): Promise<Uint8Array> {
  const handle = await fs.open(filePath, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('Spider 脚本路径不是普通文件')
    if (stat.size > maxBytes) throw new Error('Spider 脚本超过大小限制')
    const buffer = Buffer.alloc(Math.min(stat.size + 1, maxBytes + 1))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead > maxBytes) throw new Error('Spider 脚本超过大小限制')
    return new Uint8Array(buffer.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}

function decodeScript(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Spider 脚本不是有效的 UTF-8 文本')
  }
}

function looksLikeModule(code: string): boolean {
  return /(^|[;\n\r])\s*(?:import\s+(?:[\w*{]|["'])|export\s+(?:default|const|let|var|function|class|\{|\*))/m.test(code)
}

function methodLabel(method: string): string {
  const labels: Record<string, string> = {
    home: '首页分类',
    homeVod: '首页列表',
    category: '分类列表',
    search: '搜索',
    detail: '详情',
    play: '播放解析'
  }
  return labels[method] ?? method
}

export async function resolveSpiderPlaybackResult(raw: string, sniffer?: JSSpiderSniffer): Promise<JSSpiderPlayback> {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    value = raw
  }
  if (typeof value === 'string') value = { url: value }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Spider play() 未返回可识别的播放对象')
  }
  const record = value as Record<string, unknown>
  const headers = sanitizeSpiderPlaybackHeaders(record.header ?? record.headers)
  const rawURL = typeof record.url === 'string'
    ? record.url
    : typeof record.play_url === 'string'
      ? record.play_url
      : ''
  const playPrefix = typeof record.playUrl === 'string' ? record.playUrl : ''
  const needsWebParse = Number(record.parse ?? 0) === 1 || Number(record.jx ?? 0) === 1
  const targetURL = playPrefix + rawURL
  if (needsWebParse) {
    if (!sniffer) throw new Error('该线路要求网页解析，但当前运行环境未提供隔离网页解析器')
    if (/^(?:json|parse):/i.test(playPrefix)) {
      throw new Error('该线路要求指定外部解析器，MacBox 不会自动调用未知解析服务')
    }
    assertSpiderHttpURL(targetURL)
    const sniffed = await sniffer({ url: targetURL, headers })
    const parsed = assertSpiderHttpURL(sniffed.url)
    if (sniffed.format.kind === 'unsupported') throw new Error(sniffed.format.reason)
    return {
      url: parsed.toString(),
      format: sniffed.format,
      headers: sanitizeSpiderPlaybackHeaders(sniffed.headers)
    }
  }
  const resolved = resolveMediaURL(targetURL)
  if (!resolved.ok) throw new Error(`Spider 播放地址不可用：${resolved.reason}`)
  assertSpiderHttpURL(resolved.url)
  return { url: resolved.url, format: resolved.format, headers }
}

const EMPTY_LIST_RESULT = '{}'

/**
 * drpy2 rules answer "{}" when they have nothing for a list call, for example
 * no 推荐 for homeVod or no searchUrl for search. Box and FongMi/TV read that as
 * an empty list, so MacBox does too instead of reporting a broken response.
 */
function parseSpiderList(raw: string, baseURL?: string): CMSPage {
  return raw.trim() === EMPTY_LIST_RESULT
    ? { items: [], page: 1, pageCount: 1 }
    : parseCMSList(raw, baseURL)
}

/**
 * One fresh runtime per operation deliberately prevents one source's rule
 * state, prototypes or failures from leaking into another source or request.
 */
export class JSSpiderService {
  private readonly httpClient: HttpClient
  private readonly limits: JSSpiderLimits
  private readonly sniffer?: JSSpiderSniffer

  constructor(options: {
    httpClient?: HttpClient
    limits?: Partial<JSSpiderLimits>
    sniffer?: JSSpiderSniffer
  } = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...options.limits }
    this.httpClient = options.httpClient ?? createFetchHttpClient({ maxBytes: this.limits.maxResponseBytes })
    this.sniffer = options.sniffer
  }

  async categories(target: JSSpiderTarget, signal?: AbortSignal): Promise<CMSCategory[]> {
    const raw = await this.invoke(target, 'home', [true], signal)
    return parseCMSCategories(raw)
  }

  async videos(
    target: JSSpiderTarget,
    categoryId: string | undefined,
    page: number,
    signal?: AbortSignal
  ): Promise<CMSPage> {
    const raw = categoryId
      ? await this.invoke(target, 'category', [categoryId, page, false, {}], signal)
      : await this.invokeHomeList(target, page, signal)
    return parseSpiderList(raw, target.configURL)
  }

  async search(target: JSSpiderTarget, keyword: string, page: number, signal?: AbortSignal): Promise<CMSPage> {
    const raw = await this.invoke(target, 'search', [keyword, false, page], signal)
    return parseSpiderList(raw, target.configURL)
  }

  async detail(target: JSSpiderTarget, videoId: string, signal?: AbortSignal): Promise<CMSVideoDetail> {
    const raw = await this.invoke(target, 'detail', [videoId], signal)
    return parseCMSDetail(raw, target.configURL)
  }

  async play(
    target: JSSpiderTarget,
    flag: string,
    episodeURL: string,
    videoId?: string,
    signal?: AbortSignal
  ): Promise<JSSpiderPlayback> {
    const raw = await this.invoke(target, 'play', [flag, episodeURL, []], signal)
    void videoId // Reserved for adapters whose play method also needs the detail ID.
    return resolveSpiderPlaybackResult(raw, this.sniffer)
  }

  /** Public for sanitized fixture tests; production callers use model methods above. */
  async invoke(target: JSSpiderTarget, method: string, args: unknown[], signal?: AbortSignal): Promise<string> {
    if (!/^(home|homeVod|category|search|detail|play)$/.test(method)) {
      throw new Error('不允许调用未知 Spider 方法')
    }
    const deadline = Date.now() + this.limits.operationTimeoutMs
    let runtime: QuickJSAsyncRuntime | undefined
    let context: QuickJSAsyncContext | undefined
    const moduleCache = new Map<string, Promise<LoadedScript>>()
    let requestCount = 0
    let responseBytes = 0
    let scriptBytes = 0
    let scriptCount = 0

    const checkDeadline = (): void => {
      if (signal?.aborted) throw new Error('Spider 操作已取消')
      if (Date.now() > deadline) throw new Error(`Spider ${methodLabel(method)}执行超时`)
    }

    const resolveLocal = async (filePath: string): Promise<string> => {
      if (!target.configPath) throw new Error('本地 Spider 缺少所属配置文件路径')
      const root = await fs.realpath(path.dirname(target.configPath))
      const resolved = await fs.realpath(filePath)
      if (!safeRelativePath(root, resolved)) throw new Error('Spider 本地脚本越出所属配置目录')
      return resolved
    }

    const resolveReference = async (reference: string, baseModule?: string): Promise<string> => {
      checkDeadline()
      if (reference.startsWith('assets://')) {
        // Match FongMi's local runtime assets. The loader accepts only the exact
        // compatibility libraries above; unknown names never use a config host.
        return reference
      }
      if (/^https?:\/\//i.test(reference)) return assertSpiderHttpURL(reference).toString()
      if (reference.startsWith('file://')) {
        const parsed = new URL(reference)
        return pathToFileURL(await resolveLocal(fileURLPath(parsed))).toString()
      }
      if (baseModule?.startsWith('file://')) {
        const basePath = fileURLPath(new URL(baseModule))
        return pathToFileURL(await resolveLocal(path.resolve(path.dirname(basePath), reference))).toString()
      }
      if (baseModule && /^https?:\/\//i.test(baseModule)) {
        return assertSpiderHttpURL(new URL(reference, baseModule).toString()).toString()
      }
      if (target.configURL) return assertSpiderHttpURL(new URL(reference, target.configURL).toString()).toString()
      if (target.configPath) {
        return pathToFileURL(
          await resolveLocal(path.resolve(path.dirname(target.configPath), reference))
        ).toString()
      }
      throw new Error('相对 Spider 脚本缺少远程配置地址或本地配置目录')
    }

    const sendWithRedirects = async (
      request: HttpRequestInit,
      accountResponse?: (response: HttpResponse) => void
    ): Promise<{ response: HttpResponse; finalURL: string }> => {
      let current = assertSpiderHttpURL(request.url)
      let method = request.method ?? 'GET'
      let body = request.body
      let headers = { ...request.headers }
      for (let redirectCount = 0; ; ) {
        checkDeadline()
        const response = await this.httpClient.send({
          ...request,
          url: current.toString(),
          method,
          headers,
          body,
          redirect: 'manual',
          timeoutMs: Math.max(1, Math.min(10_000, deadline - Date.now()))
        })
        accountResponse?.(response)
        checkDeadline()
        if (![301, 302, 303, 307, 308].includes(response.status)) {
          return { response, finalURL: current.toString() }
        }
        if (redirectCount >= 5) throw new Error('Spider 网络重定向超过 5 跳限制')
        const location = Object.entries(response.headers ?? {})
          .find(([name]) => name.toLowerCase() === 'location')?.[1]
        if (!location) throw new Error(`Spider HTTP ${response.status} 响应缺少 Location`)
        let next: URL
        try {
          next = assertSpiderHttpURL(new URL(location, current).toString())
        } catch (error) {
          throw publicError(error, 'Spider 重定向地址无效')
        }
        redirectCount += 1
        if ((response.status === 301 || response.status === 302 || response.status === 303) && method === 'POST') {
          method = 'GET'
          body = undefined
          headers = Object.fromEntries(Object.entries(headers).filter(([name]) =>
            !['content-length', 'content-type', 'transfer-encoding'].includes(name.toLowerCase())
          ))
        }
        current = next
      }
    }

    const loadById = async (id: string): Promise<LoadedScript> => {
      checkDeadline()
      scriptCount += 1
      if (scriptCount > this.limits.maxScripts) throw new Error('Spider 依赖脚本数量超过限制')
      let bytes: Uint8Array
      const builtinAsset = BUILTIN_SPIDER_ASSETS.get(id)
      if (builtinAsset !== undefined) {
        bytes = new TextEncoder().encode(builtinAsset)
      } else if (/^https?:\/\//i.test(id)) {
        const url = assertSpiderHttpURL(id)
        const { response } = await sendWithRedirects({
          url: url.toString(),
          method: 'GET',
          signal,
          headers: { Accept: 'text/javascript, application/javascript, text/plain, */*' },
          userAgent: 'MacBox/0.3 (JS Spider sandbox)'
        })
        if (response.status < 200 || response.status >= 300) {
          throw new Error(`Spider 脚本下载失败：HTTP ${response.status}（${url.pathname}）`)
        }
        bytes = response.body
      } else if (id.startsWith('assets://')) {
        throw new Error('Spider 内置资产不存在')
      } else if (id.startsWith('file://')) {
        bytes = await readBoundedLocalFile(
          await resolveLocal(fileURLPath(new URL(id))),
          this.limits.maxScriptBytes
        )
      } else {
        throw new Error('Spider 模块地址协议不受支持')
      }
      if (bytes.length > this.limits.maxScriptBytes) throw new Error('Spider 单个脚本超过大小限制')
      scriptBytes += bytes.length
      if (scriptBytes > this.limits.maxTotalScriptBytes) throw new Error('Spider 依赖脚本总大小超过限制')
      checkDeadline()
      return { id, code: decodeScript(bytes) }
    }

    const loadModule = (id: string): Promise<LoadedScript> => {
      const cached = moduleCache.get(id)
      if (cached) return cached
      const loaded = loadById(id)
      moduleCache.set(id, loaded)
      return loaded
    }

    const hostRequest = async (rawURL: string, rawOptions: GuestRequestOptions): Promise<string> => {
      checkDeadline()
      requestCount += 1
      if (requestCount > this.limits.maxRequests) throw new Error('Spider 单次操作网络请求数超过限制')
      const url = assertSpiderHttpURL(rawURL)
      const method = String(rawOptions.method ?? 'GET').toUpperCase()
      if (method !== 'GET' && method !== 'POST') {
        throw new Error('Spider 网络桥仅允许 GET/POST 请求')
      }
      const headers: Record<string, string> = {}
      const inputHeaders = rawOptions.headers
      if (inputHeaders !== undefined && inputHeaders !== false) {
        if (!inputHeaders || typeof inputHeaders !== 'object' || Array.isArray(inputHeaders)) {
          throw new Error('Spider 请求 headers 必须是对象')
        }
        const entries = Object.entries(inputHeaders as Record<string, unknown>)
        if (entries.length > 32) throw new Error('Spider 请求头数量超过限制')
        for (const [rawName, rawValue] of entries) {
          const name = rawName.trim()
          if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new Error('Spider 请求头名称无效')
          if (/^(host|content-length|connection|transfer-encoding|proxy-|upgrade)$/i.test(name)) {
            throw new Error(`Spider 不允许设置请求头 ${name}`)
          }
          if (rawValue === undefined || rawValue === null || rawValue === false) continue
          const value = String(rawValue)
          if (value.length > 4096 || /[\r\n]/.test(value)) throw new Error('Spider 请求头内容无效')
          headers[name] = value
        }
      }
      let body: string | undefined
      if (rawOptions.body !== undefined && rawOptions.body !== null && rawOptions.body !== false) {
        body = typeof rawOptions.body === 'string' ? rawOptions.body : JSON.stringify(rawOptions.body)
        if (Buffer.byteLength(body, 'utf8') > 256 * 1024) throw new Error('Spider 请求体超过大小限制')
      }
      const { response, finalURL } = await sendWithRedirects({
        url: url.toString(),
        method: method as HttpMethod,
        headers,
        body,
        signal,
        accept: headers.Accept ?? headers.accept ?? '*/*',
        userAgent: headers['User-Agent'] ?? headers['user-agent'] ?? 'MacBox/0.3 (JS Spider sandbox)'
      }, (current) => {
        responseBytes += current.body.length
        if (current.body.length > this.limits.maxResponseBytes || responseBytes > this.limits.maxTotalResponseBytes) {
          throw new Error('Spider 网络响应超过大小限制')
        }
      })
      if (response.status < 200 || response.status >= 400) {
        throw new Error(`Spider 请求失败：HTTP ${response.status}`)
      }
      checkDeadline()
      let content: string
      try {
        const encoding = typeof rawOptions.encoding === 'string' && rawOptions.encoding.trim() !== ''
          ? rawOptions.encoding.trim()
          : undefined
        content = encoding
          ? new TextDecoder(encoding).decode(response.body)
          : decodeTextBytes(response.body) ?? new TextDecoder('utf-8').decode(response.body)
      } catch {
        throw new Error('Spider 响应文本编码不受支持')
      }
      const responseHeaders: Record<string, string> = {}
      for (const [key, value] of Object.entries(response.headers ?? {}).slice(0, 40)) {
        if (key.toLowerCase() === 'set-cookie') continue
        responseHeaders[key] = value.slice(0, 4096)
      }
      return JSON.stringify({ content, headers: responseHeaders, status: response.status, url: finalURL })
    }

    try {
      // QuickJS's allocator limit does not include ArrayBuffer backing stores.
      // A per-operation WASM memory ceiling closes that bypass; the reserved
      // initial 16 MiB holds the interpreter and Asyncify runtime overhead.
      const initialPages = 256
      const guestPages = Math.max(1, Math.ceil(this.limits.memoryBytes / 65_536))
      const variant = newVariant(RELEASE_ASYNC, {
        wasmMemory: new WebAssembly.Memory({ initial: initialPages, maximum: initialPages + guestPages })
      })
      const module = await newQuickJSAsyncWASMModuleFromVariant(variant)
      runtime = module.newRuntime()
      runtime.setMemoryLimit(this.limits.memoryBytes)
      runtime.setMaxStackSize(this.limits.stackBytes)
      runtime.setInterruptHandler(() => Boolean(signal?.aborted) || Date.now() > deadline)
      runtime.setModuleLoader(
        async (moduleName) => (await loadModule(moduleName)).code,
        async (baseModuleName, requestedName) => resolveReference(requestedName, baseModuleName)
      )
      context = runtime.newContext()

      const setGlobal = (name: string, value: string): void => {
        const global = context!.global
        try {
          context!.newString(value).consume((handle) => context!.setProp(global, name, handle))
        } finally {
          global.dispose()
        }
      }
      const global = context.global
      try {
        context.newAsyncifiedFunction('__macboxRequest', async (urlHandle, optionsHandle) => {
          const rawURL = context!.dump(urlHandle)
          const rawOptions = context!.dump(optionsHandle) as GuestRequestOptions
          const result = await hostRequest(String(rawURL), rawOptions ?? {})
          return context!.newString(result)
        }).consume((handle) => context!.setProp(global, '__macboxRequest', handle))
      } finally {
        global.dispose()
      }

      context.newFunction('__macboxRandomBytes', (lengthHandle) => {
        const length = context!.dump(lengthHandle)
        if (typeof length !== 'number' || !Number.isInteger(length) || length < 0 || length > 65_536) {
          throw new Error('Spider 随机字节长度无效')
        }
        return context!.newString(randomBytes(length).toString('hex'))
      }).consume((handle) => context!.setProp(global, '__macboxRandomBytes', handle))

      // drpy2 delegates relative URL handling to TVBox's synchronous joinUrl host API.
      context.newFunction('__macboxJoinUrl', (baseHandle, relativeHandle) => {
        const base = String(context!.dump(baseHandle) ?? '')
        const relative = String(context!.dump(relativeHandle) ?? '')
        if (!base) return context!.newString(relative)
        if (!relative) return context!.newString(base)
        try {
          return context!.newString(new URL(relative, base).toString())
        } catch {
          if (/^[a-z][a-z0-9+.-]*:/i.test(relative)) return context!.newString(relative)
          const root = base.split(/[?#]/, 1)[0]
          const prefix = root.endsWith('/') ? root : root.slice(0, root.lastIndexOf('/') + 1)
          return context!.newString(prefix + relative.replace(/^\//, ''))
        }
      }).consume((handle) => context!.setProp(global, '__macboxJoinUrl', handle))

      const throwScriptError = (errorHandle: QuickJSHandle): never => {
        const dumped = errorHandle.consume((handle) => context!.dump(handle)) as unknown
        const errorMessage = dumped && typeof dumped === 'object' && 'message' in dumped
          ? String((dumped as { message: unknown }).message)
          : String(dumped)
        const stack = dumped && typeof dumped === 'object' && 'stack' in dumped
          ? String((dumped as { stack: unknown }).stack)
          : ''
        const message = stack && stack !== errorMessage ? `${errorMessage}\n${stack}` : errorMessage
        const diagnostic = message.replace(/https?:\/\/[^\s)]+/g, (value) => {
          try {
            return new URL(value).pathname
          } catch {
            return '[script]'
          }
        })
        throw publicError(diagnostic, 'Spider 脚本执行失败')
      }
      const awaitWithDeadline = async <T,>(operation: Promise<T>): Promise<T> => {
        checkDeadline()
        let timer: ReturnType<typeof setTimeout> | undefined
        let onAbort: (() => void) | undefined
        const interrupted = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Spider ${methodLabel(method)}执行超时`)), Math.max(1, deadline - Date.now()))
          onAbort = () => reject(new Error('Spider 操作已取消'))
          signal?.addEventListener('abort', onAbort, { once: true })
        })
        try {
          return await Promise.race([operation, interrupted])
        } finally {
          if (timer !== undefined) clearTimeout(timer)
          if (onAbort) signal?.removeEventListener('abort', onAbort)
        }
      }
      const evalJs = async (
        code: string,
        filename: string,
        options?: ContextEvalOptions,
        awaitResult = false
      ): Promise<QuickJSHandle> => {
        checkDeadline()
        let result = await context!.evalCodeAsync(code, filename, options)
        if (!result.error && awaitResult) {
          const settled = context!.resolvePromise(result.value)
          result.value.dispose()
          const jobs = runtime!.executePendingJobs()
          if (jobs.error) throwScriptError(jobs.error)
          result = await awaitWithDeadline(settled)
        }
        if ('value' in result) return result.value
        return throwScriptError(result.error)
      }

      const cryptoHandle = await evalJs(`
        const secureRandomBytes = globalThis.__macboxRandomBytes;
        delete globalThis.__macboxRandomBytes;
        globalThis.crypto = {
          getRandomValues(array) {
            if (!ArrayBuffer.isView(array) || array instanceof DataView) {
              throw new TypeError('Spider crypto.getRandomValues 需要 TypedArray');
            }
            const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
            const hex = secureRandomBytes(bytes.length);
            for (let index = 0; index < bytes.length; index += 1) {
              bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
            }
            return array;
          }
        };
      `, 'macbox:crypto')
      cryptoHandle.dispose()

      const hostGlobalsHandle = await evalJs(`
        globalThis.console = { log(){}, warn(){}, error(){}, info(){}, debug(){} };
        globalThis.joinUrl = function(base, relative) {
          return __macboxJoinUrl(String(base || ''), String(relative || ''));
        };
        // TVBox persists local, but a fresh context per operation deliberately keeps
        // rule state and any cookies ephemeral and confined to this invocation.
        const localValues = Object.create(null);
        const localKey = function(rule, key) { return JSON.stringify([String(rule || ''), String(key || '')]); };
        globalThis.local = {
          get(rule, key) { return localValues[localKey(rule, key)] || ''; },
          set(rule, key, value) { localValues[localKey(rule, key)] = String(value ?? ''); },
          delete(rule, key) { delete localValues[localKey(rule, key)]; }
        };
        globalThis.print = function(){};
        globalThis.log = globalThis.print;
        let timerCount = 0;
        globalThis.setTimeout = function(callback) {
          timerCount += 1;
          if (timerCount > 64) throw new Error('Spider 定时器次数超过限制');
          if (typeof callback === 'function') callback();
          return timerCount;
        };
        globalThis.clearTimeout = function(){};
        Object.defineProperty(String.prototype, 'rstrip', { configurable: true, writable: true, value: function(chars) {
          if (chars === undefined) return this.trimEnd();
          const excluded = String(chars);
          let end = this.length;
          while (end > 0 && excluded.includes(this[end - 1])) end -= 1;
          return this.slice(0, end);
        } });
        Object.defineProperty(String.prototype, 'lstrip', { configurable: true, writable: true, value: function(chars) {
          if (chars === undefined) return this.trimStart();
          const excluded = String(chars);
          let start = 0;
          while (start < this.length && excluded.includes(this[start])) start += 1;
          return this.slice(start);
        } });
        globalThis.req = function(url, options) { return JSON.parse(__macboxRequest(String(url), options || {})); };
        globalThis.fetch = function(url, options) { return req(url, options).content || ''; };
        globalThis.http = function(url, options) {
          const requestOptions = Object.assign({}, options || {});
          if (requestOptions.data !== undefined && requestOptions.body === undefined) {
            requestOptions.body = typeof requestOptions.data === 'string'
              ? requestOptions.data
              : JSON.stringify(requestOptions.data);
            requestOptions.headers = Object.assign({ 'Content-Type': 'application/json' }, requestOptions.headers || {});
          }
          const result = req(url, requestOptions);
          return {
            content: result.content,
            body: result.content,
            headers: result.headers,
            status: result.status,
            url: result.url,
            json() { return JSON.parse(result.content); },
            text() { return result.content; }
          };
        };
        globalThis.http.get = function(url, options) { return http(url, Object.assign({}, options || {}, { method: 'GET' })); };
        globalThis.http.post = function(url, options) { return http(url, Object.assign({}, options || {}, { method: 'POST' })); };
        globalThis.__macboxCall = async function(name, argsJSON) {
          const api = globalThis.__macboxSpider;
          if (!api || typeof api[name] !== 'function') throw new Error('Spider 缺少 ' + name + '() 方法');
          const value = await api[name].apply(api, JSON.parse(argsJSON));
          if (value === undefined || value === null) return '{}';
          return typeof value === 'string' ? value : JSON.stringify(value);
        };
      `, 'macbox:host-globals')
      hostGlobalsHandle.dispose()

      const mainId = await resolveReference(target.api)
      const main = await loadModule(mainId)
      let extText = target.ext ?? ''
      if (this.looksLikeScriptReference(extText)) {
        const extId = await resolveReference(extText)
        extText = (await loadModule(extId)).code
      }
      if (Buffer.byteLength(extText, 'utf8') > this.limits.maxScriptBytes) throw new Error('Spider ext 超过大小限制')
      setGlobal('__macboxExtText', extText)

      if (looksLikeModule(main.code)) {
        if (main.code.includes('defaultParser') && main.code.includes('pdfh2')) {
          const helpersHandle = await evalJs(`
            import { load as cheerioLoad } from "assets://js/lib/cheerio.min.js";
            function select(html, parse) {
              const parts = String(parse || '').split('&&');
              const option = parts.length > 1 ? parts.pop() : '';
              const query = parts.join(' ').trim();
              const $ = cheerioLoad(String(html ?? ''));
              return { nodes: query ? $(query) : $.root(), option: option || '' };
            }
            function read(node, option, defaultText) {
              if (!node || node.length === 0) return '';
              if (/^Text$/i.test(option) || (!option && defaultText)) return node.text();
              if (/^Html$/i.test(option) || (!option && !defaultText)) return node.toString();
              if (/^data[- ]?original$/i.test(option)) return node.attr('data-original') || '';
              return node.attr(option) || '';
            }
            globalThis.pdfh = function(html, parse) {
              const selected = select(html, parse);
              return read(selected.nodes.first(), selected.option, true);
            };
            globalThis.pdfa = function(html, parse) {
              const selected = select(html, parse);
              const result = [];
              selected.nodes.each(function(_, element) {
                const $ = cheerioLoad('');
                result.push(read($(element), selected.option, false));
              });
              return result;
            };
            globalThis.pd = function(html, parse, uri) {
              const value = globalThis.pdfh(html, parse);
              const base = String(uri || globalThis.MY_URL || '');
              if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
              if (value.startsWith('//')) return 'https:' + value;
              const origin = base.match(/^https?:\\/\\/[^/]+/i)?.[0] || '';
              if (value.startsWith('/')) return origin + value;
              return base.slice(0, base.lastIndexOf('/') + 1) + value;
            };
          `, 'macbox:drpy-helpers', { type: 'module' })
          helpersHandle.dispose()
        }
        const handle = await evalJs(
          `import * as namespace from ${JSON.stringify(mainId)};
           const candidate = namespace.default ?? namespace;
           globalThis.__macboxSpider = candidate;
           if (typeof candidate.init === 'function') {
             let ext = globalThis.__macboxExtText;
             if (typeof ext === 'string' && /^\\s*[\\[{]/.test(ext)) {
               try { ext = JSON.parse(ext); } catch {}
             }
             if (typeof ext === 'string' && ext.trim()) {
               try { new Function(ext); } catch (error) {
                 throw new Error('Spider ext 语法不受支持：' + error.message);
               }
             }
             candidate.init(ext);
           }`,
          'macbox:module-bootstrap',
          { type: 'module' }
        )
        handle.dispose()
      } else {
        const mainHandle = await evalJs(main.code, mainId)
        mainHandle.dispose()
        const bootstrapHandle = await evalJs(`
          globalThis.__macboxSpider = globalThis.spider || globalThis;
          if (typeof globalThis.__macboxSpider.init === 'function') {
            globalThis.__macboxSpider.init(globalThis.__macboxExtText);
          }
        `, 'macbox:global-bootstrap')
        bootstrapHandle.dispose()
      }

      const argsJSON = JSON.stringify(args)
      // homeVod is optional. Box and FongMi/TV show an empty home when a spider
      // has no home video list, so a missing method is an empty list, not an error.
      if (method === 'homeVod') {
        const present = await evalJs(
          `typeof globalThis.__macboxSpider[${JSON.stringify(method)}] === 'function'`,
          'macbox:has-homeVod'
        )
        const hasHomeVod = present.consume((handle) => Boolean(context!.dump(handle)))
        if (!hasHomeVod) return EMPTY_LIST_RESULT
      }
      const result = await evalJs(
        `__macboxCall(${JSON.stringify(method)}, ${JSON.stringify(argsJSON)})`,
        `macbox:call-${method}`,
        undefined,
        true
      )
      const output = result.consume((handle) => context!.dump(handle))
      const raw = typeof output === 'string' ? output : JSON.stringify(output)
      if (!raw || Buffer.byteLength(raw, 'utf8') > this.limits.maxResultBytes) {
        throw new Error('Spider 方法返回值超过大小限制')
      }
      checkDeadline()
      return raw
    } catch (error) {
      throw publicError(error, `Spider ${methodLabel(method)}失败`)
    } finally {
      try {
        context?.dispose()
      } finally {
        runtime?.dispose()
      }
    }
  }

  private async invokeHomeList(target: JSSpiderTarget, page: number, signal?: AbortSignal): Promise<string> {
    if (page > 1) return this.invoke(target, 'category', ['', page, false, {}], signal)
    return this.invoke(target, 'homeVod', [], signal)
  }

  private looksLikeScriptReference(ext: string): boolean {
    const trimmed = ext.trim()
    if (trimmed === '') return false
    if (/^https?:\/\//i.test(trimmed)) return true
    if (/\r|\n/.test(trimmed) || /\b(?:var|let|const|function)\b/.test(trimmed)) return false
    return /^\.{0,2}\//.test(trimmed) || /^[\w\u0080-\uffff.-]+\.js(?:[?#].*)?$/i.test(trimmed)
  }
}

function fileURLPath(url: URL): string {
  if (url.protocol !== 'file:') throw new Error('不是本地文件地址')
  try {
    return fileURLToPath(url)
  } catch {
    throw new Error('本地 Spider 文件地址无效')
  }
}
