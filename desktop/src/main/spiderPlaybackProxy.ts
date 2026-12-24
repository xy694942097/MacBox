import { randomBytes } from 'node:crypto'
import * as http from 'node:http'
import { PassThrough, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { assertSpiderHttpURL } from './jsSpider'
import { spiderProxy } from './proxyConfig'
import { openProxiedSpiderStream } from './spiderNetClient'
import { openPinnedSpiderStream } from './spiderNetwork'
import { mergeSpiderPlaybackHeaders, type SpiderPlaybackHeaders } from './spiderPlayback'

interface SpiderPlaybackRevocation {
  revoked: boolean
  controllers: Set<AbortController>
}

export interface SpiderPlaybackProxyTicket {
  token: string
  url: string
  headers: SpiderPlaybackHeaders
  redirects: number
  rootToken?: string
  revocation: SpiderPlaybackRevocation
}

const tickets = new Map<string, SpiderPlaybackProxyTicket>()
const RESPONSE_HEADERS = new Set([
  'accept-ranges',
  'cache-control',
  'content-disposition',
  'content-length',
  'content-range',
  'content-type',
  'etag',
  'expires',
  'last-modified'
])
const REQUEST_HEADERS: Record<string, string> = {
  accept: 'Accept',
  'if-modified-since': 'If-Modified-Since',
  'if-none-match': 'If-None-Match',
  'if-range': 'If-Range',
  range: 'Range',
  'user-agent': 'User-Agent'
}

let server: http.Server | undefined
let listening: Promise<number> | undefined

export function createSpiderPlaybackTicket(
  url: string,
  headers: SpiderPlaybackHeaders
): SpiderPlaybackProxyTicket {
  return {
    token: randomBytes(24).toString('base64url'),
    url,
    headers,
    redirects: 0,
    revocation: { revoked: false, controllers: new Set() }
  }
}

export function createSpiderPlaybackChildTicket(
  parent: SpiderPlaybackProxyTicket,
  rawURL: string
): SpiderPlaybackProxyTicket {
  const target = assertSpiderHttpURL(rawURL)
  const headers = { ...parent.headers }
  if (target.origin !== new URL(parent.url).origin) {
    for (const name of Object.keys(headers)) {
      if (['origin', 'referer'].includes(name.toLowerCase())) delete headers[name]
    }
  }
  const child = createSpiderPlaybackTicket(target.toString(), headers)
  child.rootToken = parent.rootToken ?? parent.token
  child.revocation = parent.revocation
  return child
}

function proxyOrigin(port: number): string {
  return `http://127.0.0.1:${port}`
}

async function ensureServer(): Promise<number> {
  if (server && listening) return listening
  const created = http.createServer((request, response) => {
    void handleProxyRequest(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(502, { 'Cache-Control': 'no-store' })
      if (!response.writableEnded) response.end('Spider media proxy failed')
    })
  })
  created.requestTimeout = 0
  created.timeout = 0
  created.headersTimeout = 10_000
  server = created
  listening = new Promise<number>((resolve, reject) => {
    created.once('error', reject)
    created.listen(0, '127.0.0.1', () => {
      const address = created.address()
      if (!address || typeof address === 'string') {
        reject(new Error('Spider 播放代理无法监听本地端口'))
        return
      }
      resolve(address.port)
    })
  }).catch((error) => {
    server = undefined
    listening = undefined
    created.close()
    throw error
  })
  return listening
}

function ticketForPath(pathname: string): { ticket: SpiderPlaybackProxyTicket; target: URL } | undefined {
  const match = /^\/([A-Za-z0-9_-]{32})\/([A-Za-z0-9_-]+)(\/.*)?$/.exec(pathname)
  if (!match) return undefined
  const ticket = tickets.get(match[1])
  if (!ticket || ticket.revocation.revoked) return undefined
  try {
    const origin = new URL(Buffer.from(match[2], 'base64url').toString('utf8'))
    if ((origin.protocol !== 'http:' && origin.protocol !== 'https:') || origin.pathname !== '/') return undefined
    const target = new URL(origin)
    target.pathname = match[3] ?? '/'
    return { ticket, target }
  } catch {
    return undefined
  }
}

function resolveProxyTarget(request: http.IncomingMessage, port: number): { ticket: SpiderPlaybackProxyTicket; target: URL } {
  const requestURL = new URL(request.url ?? '/', proxyOrigin(port))
  const resolved = ticketForPath(requestURL.pathname)
  if (!resolved) throw new Error('Spider 播放代理票据无效')
  resolved.target.search = requestURL.search
  return resolved
}

export function isSpiderPlaybackProxyURL(rawURL: string): boolean {
  if (!server) return false
  const address = server.address()
  if (!address || typeof address === 'string') return false
  try {
    return new URL(rawURL).origin === proxyOrigin(address.port)
  } catch {
    return false
  }
}

export async function createSpiderPlaybackProxyURL(ticket: SpiderPlaybackProxyTicket, rawURL = ticket.url): Promise<string> {
  const target = assertSpiderHttpURL(rawURL)
  if (ticket.revocation.revoked) throw new Error('Spider 播放票据已撤销')
  // Register before the first await so cleanup during listener startup can see
  // and revoke this exact ticket. A shared revocation state also prevents late
  // manifest/redirect responses from registering fresh children after cleanup.
  tickets.set(ticket.token, ticket)
  let port: number
  try {
    port = await ensureServer()
  } catch (error) {
    if (tickets.get(ticket.token) === ticket) tickets.delete(ticket.token)
    throw error
  }
  if (ticket.revocation.revoked) {
    tickets.delete(ticket.token)
    throw new Error('Spider 播放票据已撤销')
  }
  const encodedOrigin = Buffer.from(target.origin).toString('base64url')
  return `${proxyOrigin(port)}/${ticket.token}/${encodedOrigin}${target.pathname}${target.search}`
}

export function removeSpiderPlaybackProxyTicket(ticket: SpiderPlaybackProxyTicket): void {
  ticket.revocation.revoked = true
  for (const controller of ticket.revocation.controllers) controller.abort()
  ticket.revocation.controllers.clear()
  const rootToken = ticket.rootToken ?? ticket.token
  for (const [candidate, candidateTicket] of tickets) {
    if (candidateTicket.revocation === ticket.revocation || candidate === rootToken || candidateTicket.rootToken === rootToken) {
      tickets.delete(candidate)
    }
  }
}

function upstreamHeaders(request: http.IncomingMessage, ticket: SpiderPlaybackProxyTicket): Record<string, string> {
  const current: Record<string, string> = {}
  for (const [rawName, name] of Object.entries(REQUEST_HEADERS)) {
    const value = request.headers[rawName]
    if (typeof value === 'string' && value.length <= 8192 && !/[\r\n]/.test(value)) current[name] = value
  }
  current['Accept-Encoding'] = 'identity'
  return mergeSpiderPlaybackHeaders(current, ticket.headers)
}

async function rewriteManifestReferences(
  body: Buffer,
  baseURL: URL,
  ticket: SpiderPlaybackProxyTicket
): Promise<Buffer> {
  async function rewriteReference(reference: string): Promise<string> {
    const target = new URL(reference, baseURL)
    // Non-network data remains inline. Every relative, root-relative and
    // absolute HTTP(S) reference gets its own revocable ticket so no original
    // media URL is left behind for a direct request after playback cleanup.
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return reference
    const child = createSpiderPlaybackChildTicket(ticket, target.toString())
    return createSpiderPlaybackProxyURL(child, target.toString())
  }
  const text = body.toString('utf8')
  if (!/^(?:\uFEFF)?\s*#EXTM3U/.test(text)) throw new Error('Spider HLS 清单内容无效')
  const lines = text.split(/(\r?\n)/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line || line === '\n' || line === '\r\n') continue
    if (!line.startsWith('#')) {
      lines[index] = await rewriteReference(line.trim())
      continue
    }
    const matches = Array.from(line.matchAll(/URI="([^"]*)"/g))
    let offset = 0
    for (const match of matches) {
      const start = match.index + match[0].indexOf('"') + 1 + offset
      const original = match[1]
      const replacement = await rewriteReference(original)
      lines[index] = lines[index].slice(0, start) + replacement + lines[index].slice(start + original.length)
      offset += replacement.length - original.length
    }
  }
  return Buffer.from(lines.join(''), 'utf8')
}

async function readManifest(upstream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of upstream) {
    const bytes = Buffer.from(chunk)
    total += bytes.length
    if (total > 2 * 1024 * 1024) {
      upstream.destroy()
      throw new Error('Spider HLS 清单过大')
    }
    chunks.push(bytes)
  }
  return Buffer.concat(chunks, total)
}

function looksLikeManifest(target: URL, contentType: string): boolean {
  return /^(?:application\/vnd\.apple\.mpegurl|application\/x-mpegurl|audio\/mpegurl)$/.test(contentType)
    || target.pathname.toLowerCase().endsWith('.m3u8')
}

async function sniffManifest(upstream: Readable): Promise<{ isManifest: boolean; stream: Readable }> {
  const chunks: Buffer[] = []
  let prefix = Buffer.alloc(0)
  upstream.pause()
  try {
    while (prefix.length < 8192) {
      const chunk = await new Promise<Buffer | undefined>((resolve, reject) => {
        const onData = (value: Buffer): void => {
          upstream.pause()
          cleanup()
          resolve(Buffer.from(value))
        }
        const onEnd = (): void => {
          cleanup()
          resolve(undefined)
        }
        const onError = (error: Error): void => {
          cleanup()
          reject(error)
        }
        const cleanup = (): void => {
          upstream.removeListener('data', onData)
          upstream.removeListener('end', onEnd)
          upstream.removeListener('error', onError)
        }
        upstream.once('data', onData)
        upstream.once('end', onEnd)
        upstream.once('error', onError)
        upstream.resume()
      })
      if (!chunk) break
      chunks.push(chunk)
      prefix = Buffer.concat([prefix, chunk.subarray(0, 8192 - prefix.length)])
      // Seven bytes are enough after the BOM/leading whitespace has been
      // removed. Keep reading only while the prefix can still become #EXTM3U.
      const bom = Buffer.from([0xef, 0xbb, 0xbf])
      if (prefix.length < bom.length && bom.subarray(0, prefix.length).equals(prefix)) continue
      const candidate = prefix.toString('utf8').replace(/^(?:\uFEFF)?\s*/, '')
      if (candidate.length >= 7 || (candidate && !'#EXTM3U'.startsWith(candidate))) break
    }
  } catch (error) {
    upstream.destroy()
    throw error
  }
  // A tiny response may already have emitted "end", when unshift() is illegal.
  // Replay the sniffed bytes through a PassThrough instead of altering the
  // upstream stream; non-manifest media remains byte-for-byte streamable.
  const replay = new PassThrough()
  for (const chunk of chunks) replay.write(chunk)
  upstream.once('error', (error) => replay.destroy(error))
  upstream.pipe(replay)
  const text = prefix.toString('utf8')
  const ambiguousWhitespace = prefix.length >= 8192 && /^(?:\uFEFF)?\s*$/.test(text)
  return { isManifest: ambiguousWhitespace || /^(?:\uFEFF)?\s*#EXTM3U/.test(text), stream: replay }
}

function assertPlaybackActive(ticket: SpiderPlaybackProxyTicket, ...streams: Readable[]): void {
  if (!ticket.revocation.revoked) return
  for (const stream of streams) stream.destroy()
  throw new Error('Spider 播放票据已撤销')
}

async function handleProxyRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  const address = server?.address()
  if (!address || typeof address === 'string') throw new Error('Spider 播放代理尚未就绪')
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Range',
      'Access-Control-Allow-Methods': 'GET, HEAD',
      'Cache-Control': 'no-store'
    })
    response.end()
    return
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' })
    response.end()
    return
  }
  let resolved: { ticket: SpiderPlaybackProxyTicket; target: URL }
  try {
    resolved = resolveProxyTarget(request, address.port)
    resolved.target = assertSpiderHttpURL(resolved.target.toString())
  } catch {
    response.writeHead(403, { 'Cache-Control': 'no-store' })
    response.end('Invalid Spider playback ticket')
    return
  }

  const controller = new AbortController()
  resolved.ticket.revocation.controllers.add(controller)
  const abort = (): void => controller.abort()
  request.once('aborted', abort)
  response.once('close', () => {
    if (!response.writableEnded) abort()
  })
  const headers = upstreamHeaders(request, resolved.ticket)
  try {
    const openStream = spiderProxy.mode === 'manual' ? openProxiedSpiderStream : openPinnedSpiderStream
    const upstream = await openStream({
      url: resolved.target.toString(),
      method: 'GET',
      headers,
      signal: controller.signal,
      redirect: 'manual'
    })
    assertPlaybackActive(resolved.ticket, upstream)
    const location = upstream.headers.location
    if (upstream.statusCode && [301, 302, 303, 307, 308].includes(upstream.statusCode) && location) {
      const next = assertSpiderHttpURL(new URL(location, resolved.target).toString())
      upstream.destroy()
      if (resolved.ticket.redirects >= 5) throw new Error('Spider 播放重定向过多')
      const redirectTicket = createSpiderPlaybackChildTicket(resolved.ticket, next.toString())
      redirectTicket.redirects = resolved.ticket.redirects + 1
      // Let Chromium follow a loopback redirect so responseURL and relative
      // HLS references use the final media URL rather than the pre-redirect path.
      const redirectURL = await createSpiderPlaybackProxyURL(redirectTicket, next.toString())
      assertPlaybackActive(resolved.ticket)
      response.writeHead(upstream.statusCode, {
        Location: redirectURL,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store'
      })
      response.end()
      return
    }
    const outputHeaders: Record<string, string | number> = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type',
      'Cache-Control': 'no-store'
    }
    for (const [name, value] of Object.entries(upstream.headers)) {
      if (RESPONSE_HEADERS.has(name) && value !== undefined) {
        outputHeaders[name] = Array.isArray(value) ? value.join(', ') : value
      }
    }
    const contentType = String(upstream.headers['content-type'] ?? '').split(';', 1)[0].toLowerCase()
    let isManifest = looksLikeManifest(resolved.target, contentType)
    let bodyStream: Readable = upstream
    if (!isManifest && request.method === 'GET') {
      const sniffed = await sniffManifest(upstream)
      isManifest = sniffed.isManifest
      bodyStream = sniffed.stream
    }
    assertPlaybackActive(resolved.ticket, upstream, bodyStream)
    if (isManifest && (upstream.statusCode !== 200 || request.method !== 'GET')) {
      // A partial or HEAD playlist cannot be rewritten safely. Returning it to
      // hls.js would expose absolute public URLs to Chromium after cleanup.
      // The status of a refused playlist is passed on unchanged, so the player and
      // audits see the real reason (403, 404, ...) instead of a generic 502.
      const status = upstream.statusCode
      const refused = status !== undefined && status >= 400
      upstream.destroy()
      bodyStream.destroy()
      response.writeHead(refused ? status : 502, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' })
      response.end('Unsafe Spider HLS response')
      return
    }
    if (isManifest) {
      const manifest = await rewriteManifestReferences(await readManifest(bodyStream), resolved.target, resolved.ticket)
      assertPlaybackActive(resolved.ticket, upstream, bodyStream)
      delete outputHeaders['content-range']
      delete outputHeaders.etag
      delete outputHeaders['last-modified']
      outputHeaders['content-length'] = manifest.length
      response.writeHead(200, outputHeaders)
      response.end(manifest)
      return
    }
    response.writeHead(upstream.statusCode ?? 502, outputHeaders)
    if (request.method === 'HEAD') {
      upstream.destroy()
      response.end()
    } else {
      await pipeline(bodyStream, response)
    }
  } finally {
    resolved.ticket.revocation.controllers.delete(controller)
    request.removeListener('aborted', abort)
  }
}

/** Test shutdown; production keeps one token-protected loopback listener for the app lifetime. */
export async function closeSpiderPlaybackProxyForTests(): Promise<void> {
  for (const ticket of tickets.values()) {
    ticket.revocation.revoked = true
    for (const controller of ticket.revocation.controllers) controller.abort()
    ticket.revocation.controllers.clear()
  }
  tickets.clear()
  const current = server
  server = undefined
  listening = undefined
  if (!current) return
  const closed = new Promise<void>((resolve) => current.close(() => resolve()))
  current.closeAllConnections()
  await closed
}
