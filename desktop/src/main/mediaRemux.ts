import { randomBytes } from 'node:crypto'
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import * as http from 'node:http'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { assertSpiderHttpURL } from './jsSpider'
import { openPinnedSpiderStream } from './spiderNetwork'

export interface RemuxStreamMetadata {
  index: number
  codecName: string
  profile?: string
  level?: number
  width?: number
  height?: number
  pixFmt?: string
  channels?: number
  channelLayout?: string
  language?: string
}

export interface RemuxMediaMetadata {
  duration: number
  size?: number
  formatName: string
  video: RemuxStreamMetadata
  audio?: RemuxStreamMetadata
  subtitles: RemuxStreamMetadata[]
}

export interface RemuxPlaybackSession {
  sessionID: string
  url: string
}

interface RemuxSessionState {
  sessionID: string
  ownerID: number
  sourceURL: string
  headers: Record<string, string>
  processes: Set<ToolProcess>
  controllers: Set<AbortController>
  probePromise?: Promise<RemuxMediaMetadata>
  lastUpstreamStatus?: number
  revoked: boolean
}

type ToolProcess = ChildProcessByStdio<null, Readable, Readable>

interface UpstreamResponse extends Readable {
  statusCode?: number
  headers: Record<string, string | string[] | undefined>
}

export interface MediaRemuxServiceOptions {
  ffmpegPath: string
  ffprobePath: string
  spawnProcess?: typeof spawn
  openUpstream?: (options: {
    url: string
    method: 'GET' | 'HEAD'
    headers: Record<string, string>
    signal: AbortSignal
    redirect: 'manual'
  }) => Promise<UpstreamResponse>
}

const RESPONSE_HEADERS = new Set([
  'accept-ranges',
  'content-length',
  'content-range',
  'content-type',
  'etag',
  'last-modified'
])
const SAFE_ERROR = 'MKV 转封装读取失败，请稍后重试'

function finiteNumber(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function metadataStream(value: unknown): RemuxStreamMetadata | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const index = finiteNumber(record.index)
  const codecName = typeof record.codec_name === 'string' ? record.codec_name.toLowerCase() : ''
  if (index === undefined || !codecName) return undefined
  const tags = record.tags && typeof record.tags === 'object' ? record.tags as Record<string, unknown> : {}
  const result: RemuxStreamMetadata = { index, codecName }
  if (typeof record.profile === 'string') result.profile = record.profile
  const level = finiteNumber(record.level)
  if (level !== undefined) result.level = level
  const width = finiteNumber(record.width)
  const height = finiteNumber(record.height)
  const channels = finiteNumber(record.channels)
  if (width !== undefined) result.width = width
  if (height !== undefined) result.height = height
  if (channels !== undefined) result.channels = channels
  if (typeof record.pix_fmt === 'string') result.pixFmt = record.pix_fmt
  if (typeof record.channel_layout === 'string') result.channelLayout = record.channel_layout
  if (typeof tags.language === 'string') result.language = tags.language
  return result
}

export function parseRemuxProbe(value: unknown): RemuxMediaMetadata {
  if (!value || typeof value !== 'object') throw new Error('媒体探测响应无效')
  const root = value as Record<string, unknown>
  const format = root.format && typeof root.format === 'object' ? root.format as Record<string, unknown> : {}
  const duration = finiteNumber(format.duration)
  if (duration === undefined || duration <= 0) throw new Error('媒体缺少有效时长，无法安全转封装')
  const streams = Array.isArray(root.streams) ? root.streams : []
  const videos: RemuxStreamMetadata[] = []
  const audios: RemuxStreamMetadata[] = []
  const subtitles: RemuxStreamMetadata[] = []
  for (const entry of streams) {
    if (!entry || typeof entry !== 'object') continue
    const stream = metadataStream(entry)
    if (!stream) continue
    const kind = (entry as Record<string, unknown>).codec_type
    if (kind === 'video') videos.push(stream)
    else if (kind === 'audio') audios.push(stream)
    else if (kind === 'subtitle') subtitles.push(stream)
  }
  const video = videos[0]
  if (!video) throw new Error('媒体中没有可转封装视频流')
  if (video.codecName !== 'h264') {
    throw new Error(`当前 MKV 视频编码为 ${video.codecName.toUpperCase()}，不能仅靠无损转封装播放；不重编码以降低画质`)
  }
  const audio = audios.find((stream) => stream.codecName === 'aac' || stream.codecName === 'mp3')
  if (audios.length > 0 && !audio) {
    throw new Error(`当前 MKV 音频编码为 ${audios[0].codecName.toUpperCase()}，不能仅靠无损转封装播放；不重编码以降低音质`)
  }
  const size = finiteNumber(format.size)
  return {
    duration,
    ...(size !== undefined && size >= 0 ? { size } : {}),
    formatName: typeof format.format_name === 'string' ? format.format_name : 'unknown',
    video,
    ...(audio ? { audio } : {}),
    subtitles
  }
}

export function shouldRemuxCloudPlayback(info: { provider: string; format: string; temporaryCopy?: { fileName: string } }): boolean {
  const format = info.format.toLowerCase()
  return info.provider === 'quark' && (
    format.includes('mkv') || format.includes('matroska') ||
    info.temporaryCopy?.fileName.toLowerCase().endsWith('.mkv') === true
  )
}

function sanitizeHeaders(headers: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(value) || value.length > 16_384) continue
    result[name] = value
  }
  result['Accept-Encoding'] = 'identity'
  return result
}

function upstreamHeadersForRedirect(headers: Record<string, string>, previous: URL, next: URL): Record<string, string> {
  const result = { ...headers }
  if (previous.origin !== next.origin) {
    for (const name of Object.keys(result)) {
      if (['cookie', 'authorization', 'origin', 'referer', 'proxy-authorization'].includes(name.toLowerCase())) delete result[name]
    }
  }
  return result
}

export class MediaRemuxService {
  private readonly ffmpegPath: string
  private readonly ffprobePath: string
  private readonly spawnProcess: typeof spawn
  private readonly openUpstream: NonNullable<MediaRemuxServiceOptions['openUpstream']>
  private readonly sessions = new Map<string, RemuxSessionState>()
  private server: http.Server | undefined
  private listening: Promise<number> | undefined

  constructor(options: MediaRemuxServiceOptions) {
    this.ffmpegPath = options.ffmpegPath
    this.ffprobePath = options.ffprobePath
    this.spawnProcess = options.spawnProcess ?? spawn
    this.openUpstream = options.openUpstream ?? ((upstreamOptions) => openPinnedSpiderStream({
      url: upstreamOptions.url,
      // The restricted network client's method union has no HEAD; a downstream
      // HEAD still gets the same status/headers from GET and discards its body.
      method: 'GET',
      headers: upstreamOptions.headers,
      signal: upstreamOptions.signal,
      redirect: 'manual'
    }))
  }

  async createSession(sourceURL: string, headers: Record<string, string>, ownerID: number, requestedID?: string): Promise<RemuxPlaybackSession> {
    const target = assertSpiderHttpURL(sourceURL)
    if (target.protocol !== 'https:') throw new Error('MKV 转封装仅接受官方 HTTPS 原画地址')
    const sessionID = requestedID ?? randomBytes(24).toString('base64url')
    this.revoke(sessionID)
    const state: RemuxSessionState = {
      sessionID,
      ownerID,
      sourceURL: target.toString(),
      headers: sanitizeHeaders(headers),
      processes: new Set(),
      controllers: new Set(),
      revoked: false
    }
    this.sessions.set(sessionID, state)
    try {
      const port = await this.ensureServer()
      if (state.revoked) throw new Error('MKV 转封装会话已撤销')
      return { sessionID, url: `http://127.0.0.1:${port}/${sessionID}` }
    } catch (error) {
      this.revoke(sessionID)
      throw error
    }
  }

  revoke(sessionID: string): void {
    const state = this.sessions.get(sessionID)
    if (!state) return
    state.revoked = true
    this.sessions.delete(sessionID)
    for (const controller of state.controllers) controller.abort()
    state.controllers.clear()
    for (const child of state.processes) child.kill()
    state.processes.clear()
  }

  revokeOwner(ownerID: number): void {
    for (const [sessionID, state] of this.sessions) {
      if (state.ownerID === ownerID) this.revoke(sessionID)
    }
  }

  private async ensureServer(): Promise<number> {
    if (this.server && this.listening) return this.listening
    const created = http.createServer((request, response) => {
      void this.handleRequest(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(502, { 'Cache-Control': 'no-store' })
        if (!response.writableEnded) response.end(SAFE_ERROR)
      })
    })
    created.requestTimeout = 0
    created.timeout = 0
    created.headersTimeout = 10_000
    this.server = created
    this.listening = new Promise<number>((resolve, reject) => {
      created.once('error', reject)
      created.listen(0, '127.0.0.1', () => {
        const address = created.address()
        if (!address || typeof address === 'string') return reject(new Error('MKV 转封装服务无法监听本地端口'))
        resolve(address.port)
      })
    }).catch((error) => {
      this.server = undefined
      this.listening = undefined
      created.close()
      throw error
    })
    return this.listening
  }

  private stateForRequest(request: http.IncomingMessage): { state: RemuxSessionState; route: string; start: number } {
    const address = this.server?.address()
    if (!address || typeof address === 'string') throw new Error('MKV 转封装服务尚未就绪')
    const host = request.headers.host ?? ''
    if (host !== `127.0.0.1:${address.port}`) throw new Error('MKV 转封装请求主机无效')
    const url = new URL(request.url ?? '/', `http://${host}`)
    const match = /^\/([A-Za-z0-9_-]{16,128})\/(info\.json|media\.mp4|source)$/.exec(url.pathname)
    if (!match) throw new Error('MKV 转封装票据无效')
    const state = this.sessions.get(match[1])
    if (!state || state.revoked) throw new Error('MKV 转封装会话已撤销')
    const start = Number(url.searchParams.get('start') ?? '0')
    return { state, route: match[2], start: Number.isFinite(start) ? Math.max(0, start) : 0 }
  }

  private async handleRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' })
      response.end()
      return
    }
    let resolved: { state: RemuxSessionState; route: string; start: number }
    try {
      resolved = this.stateForRequest(request)
    } catch {
      response.writeHead(403, { 'Cache-Control': 'no-store' })
      response.end('Invalid remux ticket')
      return
    }
    if (resolved.route === 'source') {
      await this.handleUpstream(request, response, resolved.state)
      return
    }
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Cache-Control', 'no-store')
    let metadata: RemuxMediaMetadata
    try {
      metadata = await this.probe(resolved.state)
    } catch (error) {
      const status = resolved.state.lastUpstreamStatus
      const message = status && status >= 400
        ? `原画媒体读取被拒绝（HTTP ${status}）；未执行转码或画质降级`
        : error instanceof Error ? error.message : SAFE_ERROR
      response.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ error: message }))
      return
    }
    if (resolved.route === 'info.json') {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(request.method === 'HEAD' ? undefined : JSON.stringify(metadata))
      return
    }
    await this.handleRemux(request, response, resolved.state, metadata, resolved.start)
  }

  private spawnTracked(state: RemuxSessionState, command: string, args: string[]): ToolProcess {
    if (state.revoked) throw new Error('MKV 转封装会话已撤销')
    const child = this.spawnProcess(command, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    state.processes.add(child)
    child.once('close', () => state.processes.delete(child))
    return child
  }

  private async probe(state: RemuxSessionState): Promise<RemuxMediaMetadata> {
    if (state.probePromise) return state.probePromise
    state.probePromise = new Promise<RemuxMediaMetadata>((resolve, reject) => {
      let child: ToolProcess
      try {
        child = this.spawnTracked(state, this.ffprobePath, [
          '-v', 'error',
          '-read_intervals', '%+#1',
          '-rw_timeout', '15000000',
          '-show_entries', 'format=duration,size,format_name:stream=index,codec_type,codec_name,profile,level,width,height,pix_fmt,channels,channel_layout:stream_tags=language',
          '-of', 'json',
          '-i', `${this.sessionURL(state, 'source')}`
        ])
      } catch (error) {
        reject(error)
        return
      }
      const stdout: Buffer[] = []
      let stdoutBytes = 0
      let stderrBytes = 0
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length
        if (stdoutBytes <= 2 * 1024 * 1024) stdout.push(Buffer.from(chunk))
        else child.kill()
      })
      // FFmpeg diagnostics stay in memory and are never surfaced: even the
      // loopback URL contains an opaque playback ticket.
      child.stderr.on('data', (chunk: Buffer) => { stderrBytes = Math.min(16_384, stderrBytes + chunk.length) })
      const timer = setTimeout(() => child.kill(), 45_000)
      child.once('error', () => {
        clearTimeout(timer)
        reject(new Error('无法启动 MKV 媒体探测组件'))
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        if (state.revoked) return reject(new Error('MKV 转封装会话已撤销'))
        if (code !== 0 || stdoutBytes > 2 * 1024 * 1024) return reject(new Error(SAFE_ERROR))
        try {
          resolve(parseRemuxProbe(JSON.parse(Buffer.concat(stdout).toString('utf8'))))
        } catch (error) {
          reject(error instanceof Error ? error : new Error(SAFE_ERROR))
        }
      })
    }).catch((error) => {
      state.probePromise = undefined
      throw error
    })
    return state.probePromise
  }

  private sessionURL(state: RemuxSessionState, route: string): string {
    const address = this.server?.address()
    if (!address || typeof address === 'string') throw new Error('MKV 转封装服务尚未就绪')
    return `http://127.0.0.1:${address.port}/${state.sessionID}/${route}`
  }

  private async handleRemux(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    state: RemuxSessionState,
    metadata: RemuxMediaMetadata,
    requestedStart: number
  ): Promise<void> {
    const start = Math.min(Math.max(0, requestedStart), Math.max(0, metadata.duration - 0.05))
    if (request.method === 'HEAD') {
      response.writeHead(200, { 'Content-Type': 'video/mp4' })
      response.end()
      return
    }
    const args = [
      '-hide_banner', '-loglevel', 'error',
      '-rw_timeout', '15000000',
      '-thread_queue_size', '128',
      ...(start > 0 ? ['-ss', start.toFixed(3)] : []),
      '-i', this.sessionURL(state, 'source'),
      '-map', `0:${metadata.video.index}`,
      ...(metadata.audio ? ['-map', `0:${metadata.audio.index}`] : []),
      '-c', 'copy', '-sn', '-dn',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-frag_duration', '1000000',
      '-max_muxing_queue_size', '256',
      '-f', 'mp4', 'pipe:1'
    ]
    let child: ToolProcess
    try {
      child = this.spawnTracked(state, this.ffmpegPath, args)
    } catch {
      response.writeHead(503)
      response.end('MKV 转封装组件不可用')
      return
    }
    child.stderr.resume()
    const abort = (): void => {
      child.kill()
    }
    request.once('aborted', abort)
    response.once('close', () => {
      if (!response.writableEnded) abort()
    })
    response.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Access-Control-Expose-Headers': 'Content-Type'
    })
    try {
      await pipeline(child.stdout, response)
    } finally {
      request.removeListener('aborted', abort)
      if (!child.killed) child.kill()
    }
  }

  private async handleUpstream(request: http.IncomingMessage, response: http.ServerResponse, state: RemuxSessionState): Promise<void> {
    const controller = new AbortController()
    state.controllers.add(controller)
    const abort = (): void => controller.abort()
    request.once('aborted', abort)
    response.once('close', () => {
      if (!response.writableEnded) abort()
    })
    let target = new URL(state.sourceURL)
    let headers = { ...state.headers }
    const range = request.headers.range
    if (typeof range === 'string' && /^bytes=\d*-\d*$/.test(range) && range.length < 100) headers.Range = range
    let upstream: UpstreamResponse | undefined
    try {
      for (let redirects = 0; redirects <= 5; redirects += 1) {
        if (state.revoked) throw new Error('MKV 转封装会话已撤销')
        upstream = await this.openUpstream({
          url: target.toString(),
          method: request.method === 'HEAD' ? 'HEAD' : 'GET',
          headers,
          signal: controller.signal,
          redirect: 'manual'
        })
        const status = upstream.statusCode ?? 502
        state.lastUpstreamStatus = status
        const location = upstream.headers.location
        if ([301, 302, 303, 307, 308].includes(status) && typeof location === 'string') {
          const next = assertSpiderHttpURL(new URL(location, target).toString())
          headers = upstreamHeadersForRedirect(headers, target, next)
          target = next
          upstream.destroy()
          upstream = undefined
          continue
        }
        const outputHeaders: Record<string, string | number> = { 'Cache-Control': 'no-store' }
        for (const [name, value] of Object.entries(upstream.headers)) {
          if (RESPONSE_HEADERS.has(name) && value !== undefined) outputHeaders[name] = Array.isArray(value) ? value.join(', ') : value
        }
        response.writeHead(status, outputHeaders)
        if (request.method === 'HEAD') {
          upstream.destroy()
          response.end()
        } else {
          await pipeline(upstream, response)
        }
        return
      }
      throw new Error('MKV 原画地址重定向过多')
    } finally {
      state.controllers.delete(controller)
      request.removeListener('aborted', abort)
      if (upstream && !response.writableEnded) upstream.destroy()
    }
  }

  async closeForTests(): Promise<void> {
    for (const sessionID of [...this.sessions.keys()]) this.revoke(sessionID)
    const current = this.server
    this.server = undefined
    this.listening = undefined
    if (!current) return
    const closed = new Promise<void>((resolve) => current.close(() => resolve()))
    current.closeAllConnections()
    await closed
  }
}
