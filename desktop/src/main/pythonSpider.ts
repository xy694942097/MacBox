import { execFile, spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import type { Duplex } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  type CMSCategory,
  type CMSPage,
  type CMSVideoDetail,
  type HttpClient,
  type HttpMethod,
  type HttpRequestInit,
  type HttpResponse,
  parseCMSCategories,
  parseCMSDetail,
  parseCMSList,
  redactSensitiveText,
  resolveMediaURL,
  truncateMessage
} from '../core'
import {
  assertSpiderHttpURL,
  resolveSpiderPlaybackResult,
  type JSSpiderPlayback,
  type JSSpiderSniffer
} from './jsSpider'
import { createPinnedSpiderHttpClient } from './spiderNetwork'

const execFileAsync = promisify(execFile)
const MAX_PROTOCOL_LINE_BYTES = 8 * 1024 * 1024
const MAX_GUEST_LOG_BYTES = 16 * 1024
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
const RSS_POLL_INTERVAL_MS = 250

const OPERATIONS = ['categories', 'homeVod', 'videos', 'search', 'detail', 'play'] as const
export type PythonSpiderOperation = (typeof OPERATIONS)[number]

const OPERATION_LABELS: Record<PythonSpiderOperation, string> = {
  categories: '首页分类',
  homeVod: '首页列表',
  videos: '分类列表',
  search: '搜索',
  detail: '详情',
  play: '播放解析'
}

export interface PythonSpiderTarget {
  siteId: string
  name: string
  api: string
  ext?: string
  configURL?: string
  /** Absolute path of the imported local configuration; main-process only. */
  configPath?: string
}

export interface PythonSpiderLimits {
  operationTimeoutMs: number
  requestTimeoutMs: number
  maxMemoryBytes: number
  maxRequests: number
  maxResponseBytes: number
  maxTotalResponseBytes: number
  maxScriptBytes: number
  maxResultBytes: number
}

/**
 * Which HTML libraries the helper gives the script: the bundled third-party
 * packages when they are installed for the helper's interpreter ('auto'),
 * only those ('bundled'), or only the built-in compatibility shims.
 */
export type PythonSpiderPackages = 'auto' | 'bundled' | 'shim'

const DEFAULT_LIMITS: PythonSpiderLimits = {
  operationTimeoutMs: 30_000,
  requestTimeoutMs: 10_000,
  maxMemoryBytes: 384 * 1024 * 1024,
  maxRequests: 16,
  maxResponseBytes: 4 * 1024 * 1024,
  maxTotalResponseBytes: 16 * 1024 * 1024,
  maxScriptBytes: 2 * 1024 * 1024,
  maxResultBytes: 5 * 1024 * 1024
}

export interface PythonInterpreter {
  executable: string
  prefix: string
  basePrefix: string
  stdlib: string
  platstdlib: string
}

export interface PythonHelperCommandContext {
  helperPath: string
  tempDir: string
}

export interface PythonHelperCommand {
  executable: string
  args: string[]
  env?: Record<string, string>
  /**
   * 'os' makes the helper verify that the operating system really denies
   * file reads and networking before it loads anything. Production is always
   * 'os'; 'audit' exists only for the protocol fixture hook below.
   */
  sandboxMode: 'os' | 'audit'
}

interface PythonSpiderServiceOptions {
  httpClient?: HttpClient
  scriptHttpClient?: HttpClient
  /** Replaces the default Node transport; the app passes its Chromium session client. */
  createHttpClient?: (maxBytes: number) => HttpClient
  limits?: Partial<PythonSpiderLimits>
  sniffer?: JSSpiderSniffer
  helperPath?: string
  pythonExecutable?: string
  packages?: PythonSpiderPackages
  /** Test hook for a protocol fixture; production always uses sandbox-exec. */
  command?: (context: PythonHelperCommandContext) => PythonHelperCommand | Promise<PythonHelperCommand>
}

interface ProtocolMessage {
  type?: unknown
  id?: unknown
  value?: unknown
  error?: unknown
  errorKind?: unknown
  url?: unknown
  method?: unknown
  headers?: unknown
  bodyBase64?: unknown
  followRedirects?: unknown
  timeoutMs?: unknown
}

/**
 * Browser and transport headers that carry no site-specific or credential
 * meaning. Scripts often hand the whole browser header set to playerContent;
 * without this an `Accept-Encoding` entry would fail the playback. Every other
 * field still goes through the strict shared sanitizer, so credentials and
 * unknown custom headers stay refused.
 */
const BENIGN_PLAYBACK_HEADER = /^(?:accept-charset|accept-encoding|connection|content-length|dnt|host|keep-alive|priority|purpose|range|sec-[a-z-]+|te|trailer|transfer-encoding|upgrade|upgrade-insecure-requests|x-requested-with)$/i

/** Some players return [quality, URL, quality, URL, ...]. Only the selected
 * URL may reach the sniffer or player. Never probe alternatives over HTTP. */
function selectQuality(urls: unknown[], record: Record<string, unknown>): string {
  // Bound synchronous URL parsing on Electron's main thread.
  if (urls.length > 128) throw new Error('Python Spider 清晰度选项超过 64 组')
  const prefix = typeof record.playUrl === 'string' ? record.playUrl : ''
  const web = Number(record.parse) === 1 || Number(record.jx) === 1
  for (let i = 1; i < urls.length; i += 2) {
    const candidate = urls[i]
    if (typeof candidate !== 'string' || !candidate.trim()) continue
    const target = prefix + candidate.trim()
    try {
      assertSpiderHttpURL(target)
      if (web || resolveMediaURL(target).ok) return candidate.trim()
    } catch {
      // A malformed or private address cannot be used for this quality.
    }
  }
  if (typeof record.play_url === 'string' && record.play_url.trim()) return record.play_url
  throw new Error('Python Spider 没有返回可用的清晰度播放地址')
}

function normalizePythonPlayback(raw: string): string {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return raw
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return raw
  const record = value as Record<string, unknown>
  if (Array.isArray(record.url)) record.url = selectQuality(record.url, record)
  for (const field of ['header', 'headers'] as const) {
    const headers = record[field]
    if (typeof headers === 'string') {
      try {
        record[field] = JSON.stringify(withoutBenignFields(JSON.parse(headers)))
      } catch {
        // Not JSON: the shared sanitizer reports it.
      }
    } else if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
      record[field] = withoutBenignFields(headers)
    }
  }
  return JSON.stringify(record)
}

function withoutBenignFields(headers: unknown): Record<string, unknown> {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return {}
  return Object.fromEntries(
    Object.entries(headers as Record<string, unknown>).filter(([name]) => !BENIGN_PLAYBACK_HEADER.test(name.trim()))
  )
}

function publicError(error: unknown, fallback: string): Error {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : fallback
  return new Error(truncateMessage(redactSensitiveText(raw || fallback), 320))
}

function safeRelativePath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function parseSpiderList(input: string, baseURL?: string): CMSPage {
  const result = parseCMSList(input, baseURL)
  // Some scripts leave their default total at zero on a single page.
  if (result.total === 0 && result.pageCount === result.page && result.items.length > 0) {
    result.total = result.items.length
  }
  return result
}

function protocolHeaders(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Python Spider 请求头必须是对象')
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > 32) throw new Error('Python Spider 请求头数量超过限制')
  const result: Record<string, string> = {}
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim()
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new Error('Python Spider 请求头名称无效')
    // Host and Content-Length would contradict what the host sends, so they
    // are refused. Hop-by-hop headers only concern this connection and a
    // script may copy them from a browser, so they are dropped.
    if (/^(host|content-length)$/i.test(name)) {
      throw new Error(`Python Spider 不允许设置请求头 ${name}`)
    }
    if (/^(connection|keep-alive|transfer-encoding|upgrade|te|trailer|proxy-)/i.test(name)) continue
    if (typeof rawValue !== 'string' || rawValue.length > 4096 || /[\r\n]/.test(rawValue)) {
      throw new Error('Python Spider 请求头内容无效')
    }
    result[name] = rawValue
  }
  return result
}

async function readBoundedFile(filePath: string, maxBytes: number): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('Python Spider 脚本路径不是普通文件')
    if (stat.size > maxBytes) throw new Error('Python Spider 脚本超过大小限制')
    const buffer = Buffer.alloc(Math.min(stat.size + 1, maxBytes + 1))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead > maxBytes) throw new Error('Python Spider 脚本超过大小限制')
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

function decodeScript(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Python Spider 脚本不是有效的 UTF-8 文本')
  }
}

function defaultHelperPath(): string {
  if (process.env.MACBOX_PY_SPIDER_HELPER) return path.resolve(process.env.MACBOX_PY_SPIDER_HELPER)
  if (process.resourcesPath && !process.defaultApp) {
    return path.join(process.resourcesPath, 'py-helper', 'macbox_py_helper.py')
  }
  return path.resolve(__dirname, '../../py-helper/macbox_py_helper.py')
}

const PROBE_SOURCE = [
  'import json,os,sys,sysconfig',
  'print(json.dumps({"executable":os.path.realpath(sys.executable),"prefix":sys.prefix,',
  '"basePrefix":sys.base_prefix,"stdlib":sysconfig.get_paths()["stdlib"],',
  '"platstdlib":sysconfig.get_paths()["platstdlib"],"version":list(sys.version_info[:3])}))'
].join('\n')

async function probeInterpreter(candidate: string): Promise<PythonInterpreter> {
  const { stdout } = await execFileAsync(candidate, ['-I', '-S', '-B', '-c', PROBE_SOURCE], {
    timeout: 10_000,
    env: { PATH: '/usr/bin:/bin' }
  })
  const line = stdout.trim().split('\n').pop() ?? ''
  const info = JSON.parse(line) as Record<string, unknown>
  const version = Array.isArray(info.version) ? info.version : []
  if (typeof version[0] !== 'number' || version[0] < 3 || (version[0] === 3 && Number(version[1]) < 9)) {
    throw new Error('Python Spider 需要 Python 3.9 或更高版本')
  }
  for (const field of ['executable', 'prefix', 'basePrefix', 'stdlib', 'platstdlib'] as const) {
    if (typeof info[field] !== 'string' || !path.isAbsolute(info[field] as string)) {
      throw new Error(`Python 解释器探测结果缺少 ${field}`)
    }
  }
  return info as unknown as PythonInterpreter
}

async function findPython(): Promise<PythonInterpreter> {
  if (process.env.MACBOX_PY_SPIDER_PYTHON) {
    return probeInterpreter(path.resolve(process.env.MACBOX_PY_SPIDER_PYTHON))
  }
  if (process.platform !== 'darwin') {
    throw new Error('Python Spider 目前仅支持 macOS：沙箱依赖系统的 sandbox-exec')
  }
  const candidates = [
    '/usr/bin/python3',
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/Library/Frameworks/Python.framework/Versions/Current/bin/python3'
  ]
  for (const candidate of candidates) {
    try {
      return await probeInterpreter(candidate)
    } catch {
      // Try the next well-known location.
    }
  }
  throw new Error('未找到可用的 Python 3.9+ 解释器；请安装 Python 3 或设置 MACBOX_PY_SPIDER_PYTHON')
}

/**
 * Deny-by-default profile for one interpreter: it may read and execute only
 * the interpreter's own files and the helper, never write, never open a
 * socket and never start another process.
 */
export function pythonSandboxProfile(interpreter: PythonInterpreter, helperDir: string): string {
  const readRoots = new Set([
    path.dirname(interpreter.executable),
    interpreter.prefix,
    interpreter.basePrefix,
    interpreter.stdlib,
    interpreter.platstdlib,
    helperDir
  ])
  const metadata = new Set<string>()
  const parts = ['(version 1)', '(deny default)']
  for (const root of readRoots) {
    if (root !== helperDir) parts.push(`(allow process-exec (subpath "${root}"))`)
    parts.push(`(allow file-read* (subpath "${root}"))`)
    for (let parent = path.dirname(root); parent !== '/'; parent = path.dirname(parent)) {
      metadata.add(parent)
    }
  }
  for (const parent of metadata) parts.push(`(allow file-read-metadata (literal "${parent}"))`)
  parts.push(
    '(allow file-read* (subpath "/System"))',
    '(allow file-read* (subpath "/usr"))',
    '(allow file-read* (literal "/"))',
    '(allow file-read* (literal "/dev/urandom"))',
    '(allow file-read* (literal "/private/dev/urandom"))',
    '(allow sysctl-read)'
  )
  return parts.join('')
}

function scriptName(reference: string): string {
  const withoutQuery = reference.split(/[?#]/, 1)[0]
  const base = path.posix.basename(withoutQuery)
  try {
    const decoded = decodeURIComponent(base)
    return /^[\w.\-一-鿿]{1,120}$/.test(decoded) ? decoded : 'spider.py'
  } catch {
    return 'spider.py'
  }
}

function openLoopbackProbe(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('无法打开本机探测端口'))
        return
      }
      resolve({
        port: address.port,
        close: () => new Promise<void>((done) => {
          server.close(() => done())
        })
      })
    })
  })
}

/**
 * Runs TVBox Python Spider scripts. One operation is one short-lived helper
 * process: the script is fetched by the host, handed to the helper on stdin
 * and never written to disk, and its network access is the host HTTP bridge.
 */
export class PythonSpiderService {
  private readonly httpClient: HttpClient
  private readonly scriptHttpClient: HttpClient
  private readonly limits: PythonSpiderLimits
  private readonly sniffer?: JSSpiderSniffer
  private readonly helperPath?: string
  private readonly pythonExecutable?: string
  private readonly packages: PythonSpiderPackages
  private readonly command?: PythonSpiderServiceOptions['command']
  private interpreterPromise?: Promise<PythonInterpreter>

  constructor(options: PythonSpiderServiceOptions = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...options.limits }
    const createHttpClient = options.createHttpClient ?? ((maxBytes: number) => createPinnedSpiderHttpClient({ maxBytes }))
    this.httpClient = options.httpClient ?? createHttpClient(this.limits.maxResponseBytes)
    this.scriptHttpClient = options.scriptHttpClient ?? options.httpClient ?? createHttpClient(this.limits.maxScriptBytes)
    this.sniffer = options.sniffer
    this.helperPath = options.helperPath
    this.pythonExecutable = options.pythonExecutable
    this.packages = options.packages ?? 'auto'
    this.command = options.command
  }

  async categories(target: PythonSpiderTarget, signal?: AbortSignal): Promise<CMSCategory[]> {
    return parseCMSCategories(await this.invoke(target, 'categories', {}, signal))
  }

  async videos(
    target: PythonSpiderTarget,
    categoryId: string | undefined,
    page: number,
    signal?: AbortSignal
  ): Promise<CMSPage> {
    const raw = categoryId
      ? await this.invoke(target, 'videos', { categoryId, page }, signal)
      : await this.invoke(target, 'homeVod', {}, signal)
    return parseSpiderList(raw, target.configURL)
  }

  async search(target: PythonSpiderTarget, keyword: string, page: number, signal?: AbortSignal): Promise<CMSPage> {
    const raw = await this.invoke(target, 'search', { keyword, page }, signal)
    return parseSpiderList(raw, target.configURL)
  }

  async detail(
    target: PythonSpiderTarget,
    videoId: string,
    signal?: AbortSignal,
    videoName?: string
  ): Promise<CMSVideoDetail> {
    const raw = await this.invoke(target, 'detail', { videoId }, signal)
    return parseCMSDetail(raw, target.configURL, videoName ? { id: videoId, name: videoName } : undefined)
  }

  async play(
    target: PythonSpiderTarget,
    flag: string,
    episodeURL: string,
    videoId?: string,
    signal?: AbortSignal
  ): Promise<JSSpiderPlayback> {
    void videoId // Reserved for adapters whose play method also needs the detail ID.
    const raw = await this.invoke(target, 'play', { flag, episodeURL }, signal)
    return resolveSpiderPlaybackResult(normalizePythonPlayback(raw), this.sniffer)
  }

  /** Public for sanitized fixture tests; production callers use model methods above. */
  async invoke(
    target: PythonSpiderTarget,
    operation: PythonSpiderOperation,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    if (process.platform !== 'darwin') {
      throw new Error('Python Spider 当前仅支持 macOS：沙箱依赖系统的 sandbox-exec')
    }
    if (!(OPERATIONS as readonly string[]).includes(operation)) {
      throw new Error('不允许调用未知 Python Spider 方法')
    }
    const script = await this.loadScript(target, signal)
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-py-'))
    let child: ChildProcess | undefined
    let failure: Error | undefined
    let probe: { port: number; close: () => Promise<void> } | undefined
    const controller = new AbortController()
    const abortFromParent = (): void => controller.abort()
    signal?.addEventListener('abort', abortFromParent, { once: true })
    if (signal?.aborted) controller.abort()
    try {
      probe = await openLoopbackProbe()
      const helperPath = this.helperPath ?? defaultHelperPath()
      const command = this.command
        ? await this.command({ helperPath, tempDir })
        : await this.productionCommand({ helperPath, tempDir })
      child = spawn(command.executable, command.args, {
        cwd: tempDir,
        env: command.env ?? { HOME: tempDir, TMPDIR: tempDir },
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe', 'pipe']
      })
      return await this.runProtocol(child, {
        type: 'invoke',
        operation,
        script,
        scriptName: scriptName(target.api),
        ext: target.ext ?? '',
        args,
        limits: this.limits,
        sandboxMode: command.sandboxMode,
        packages: this.packages,
        loopbackPort: probe.port,
        workDir: tempDir
      }, controller.signal, OPERATION_LABELS[operation])
    } catch (error) {
      failure = publicError(error, 'Python Spider 执行失败')
      throw failure
    } finally {
      signal?.removeEventListener('abort', abortFromParent)
      controller.abort()
      if (child && child.exitCode === null && child.signalCode === null) {
        const running = child
        running.kill('SIGKILL')
        await new Promise<void>((resolve) => {
          // The timeout is the fallback: 'exit' is the normal way out.
          const timer = setTimeout(resolve, 2000)
          running.once('exit', () => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      if (probe) await probe.close().catch(() => undefined)
      try {
        await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch (error) {
        if (!failure) throw publicError(error, 'Python Spider 临时目录清理失败')
      }
    }
  }

  private async productionCommand(context: PythonHelperCommandContext): Promise<PythonHelperCommand> {
    const helperPath = context.helperPath
    const stat = await fs.stat(helperPath).catch(() => undefined)
    if (!stat?.isFile()) throw new Error('Python Spider helper 未安装，请先构建或安装 py-helper')
    if (process.platform !== 'darwin') {
      throw new Error('Python Spider 目前仅支持 macOS：沙箱依赖系统的 sandbox-exec')
    }
    const sandboxStat = await fs.stat(SANDBOX_EXEC).catch(() => undefined)
    if (!sandboxStat?.isFile()) throw new Error('当前系统缺少 /usr/bin/sandbox-exec，Python Spider 不会在无沙箱的情况下运行')
    this.interpreterPromise ??= this.pythonExecutable
      ? probeInterpreter(this.pythonExecutable)
      : findPython()
    const interpreter = await this.interpreterPromise
    return {
      executable: SANDBOX_EXEC,
      args: [
        '-p',
        pythonSandboxProfile(interpreter, path.dirname(helperPath)),
        interpreter.executable,
        '-I',
        '-S',
        '-B',
        '-X',
        'utf8',
        helperPath
      ],
      env: {
        HOME: context.tempDir,
        TMPDIR: context.tempDir,
        PATH: '/usr/bin:/bin'
      },
      sandboxMode: 'os'
    }
  }

  private async resolveLocalScript(reference: string, configPath: string): Promise<string> {
    const root = await fs.realpath(path.dirname(configPath))
    const candidate = reference.startsWith('file://') ? fileURLToPath(reference) : path.resolve(path.dirname(configPath), reference)
    const resolved = await fs.realpath(candidate)
    if (!safeRelativePath(root, resolved)) throw new Error('Python Spider 本地脚本越出所属配置目录')
    return resolved
  }

  private async fetchScript(initialURL: URL, signal?: AbortSignal): Promise<Buffer> {
    let current = initialURL
    for (let redirectCount = 0; ; redirectCount += 1) {
      if (signal?.aborted) throw new Error('Python Spider 操作已取消')
      const response = await this.scriptHttpClient.send({
        url: current.toString(),
        method: 'GET',
        headers: { Accept: 'text/x-python, text/plain, */*' },
        userAgent: 'MacBox/0.3 (Python Spider isolated helper)',
        redirect: 'manual',
        timeoutMs: Math.min(15_000, this.limits.operationTimeoutMs),
        signal
      })
      if (response.body.length > this.limits.maxScriptBytes) throw new Error('Python Spider 脚本超过大小限制')
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        if (response.status < 200 || response.status >= 300) {
          throw new Error(`Python Spider 脚本下载失败：HTTP ${response.status}`)
        }
        return Buffer.from(response.body)
      }
      if (redirectCount >= 5) throw new Error('Python Spider 脚本重定向超过 5 跳限制')
      const location = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === 'location')?.[1]
      if (!location) throw new Error('Python Spider 脚本重定向缺少 Location')
      current = assertSpiderHttpURL(new URL(location, current).toString())
    }
  }

  private async loadScript(target: PythonSpiderTarget, signal?: AbortSignal): Promise<string> {
    const reference = target.api.trim()
    if (reference === '') throw new Error('Python Spider 缺少脚本地址')
    let bytes: Buffer
    if (/^https?:\/\//i.test(reference)) {
      bytes = await this.fetchScript(assertSpiderHttpURL(reference), signal)
    } else if (target.configURL) {
      const normalized = reference.startsWith('assets://') ? reference.slice('assets://'.length).replace(/^\/+/, '') : reference
      bytes = await this.fetchScript(assertSpiderHttpURL(new URL(normalized, target.configURL).toString()), signal)
    } else if (target.configPath) {
      bytes = await readBoundedFile(await this.resolveLocalScript(reference, target.configPath), this.limits.maxScriptBytes)
    } else {
      throw new Error('Python Spider 缺少可解析的配置根地址')
    }
    if (bytes.length === 0) throw new Error('Python Spider 脚本为空')
    return decodeScript(bytes)
  }

  private async runProtocol(
    child: ChildProcess,
    invocation: Record<string, unknown>,
    signal: AbortSignal,
    operationLabel: string
  ): Promise<string> {
    const protocol = child.stdio[3] as Duplex | undefined
    if (!protocol || !protocol.readable || !protocol.writable) {
      throw new Error('Python Spider helper 协议通道不可用')
    }
    return new Promise<string>((resolve, reject) => {
      let settled = false
      let input = ''
      let protocolBytes = 0
      let requestCount = 0
      let responseBytes = 0
      let guestLog = ''
      let polling = false
      const decoder = new StringDecoder('utf8')
      const timer = setTimeout(() => finish(new Error(`Python Spider ${operationLabel}超时`)), this.limits.operationTimeoutMs)
      const watchdog = setInterval(() => {
        if (settled || polling || child.pid === undefined) return
        polling = true
        execFile('/bin/ps', ['-o', 'rss=', '-p', String(child.pid)], { timeout: 1000 }, (error, stdout) => {
          polling = false
          if (settled || error) return
          const rssKB = Number.parseInt(stdout.trim(), 10)
          if (Number.isFinite(rssKB) && rssKB * 1024 > this.limits.maxMemoryBytes) {
            finish(new Error('Python Spider 内存占用超过限制'))
          }
        })
      }, RSS_POLL_INTERVAL_MS)

      const write = (message: Record<string, unknown>): void => {
        if (settled || protocol.destroyed || !protocol.writable) return
        protocol.write(JSON.stringify(message) + '\n')
      }
      const finish = (error?: Error, value?: string): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearInterval(watchdog)
        signal.removeEventListener('abort', onAbort)
        child.kill('SIGKILL')
        if (error) reject(error)
        else resolve(value ?? '')
      }
      const onAbort = (): void => finish(new Error('Python Spider 操作已取消'))
      signal.addEventListener('abort', onAbort, { once: true })

      const sendHttpResponse = async (id: string, message: ProtocolMessage): Promise<void> => {
        try {
          if (typeof message.url !== 'string') throw new Error('Python Spider 网络请求缺少 URL')
          let method = String(message.method ?? 'GET').toUpperCase()
          if (method !== 'GET' && method !== 'POST') throw new Error('Python Spider 网络桥仅允许 GET/POST')
          let headers = protocolHeaders(message.headers)
          let body: string | undefined
          if (message.bodyBase64 !== undefined && message.bodyBase64 !== null) {
            if (typeof message.bodyBase64 !== 'string') throw new Error('Python Spider 请求体编码无效')
            const bytes = Buffer.from(message.bodyBase64, 'base64')
            if (bytes.length > 256 * 1024) throw new Error('Python Spider 请求体超过大小限制')
            body = bytes.toString('utf8')
          }
          const followRedirects = message.followRedirects !== false
          const timeoutMs = typeof message.timeoutMs === 'number' && Number.isFinite(message.timeoutMs)
            ? Math.max(1, Math.min(this.limits.requestTimeoutMs, Math.trunc(message.timeoutMs)))
            : this.limits.requestTimeoutMs
          requestCount += 1
          if (requestCount > this.limits.maxRequests) throw new Error('Python Spider 网络请求数超过限制')
          let current = assertSpiderHttpURL(message.url)
          let response: HttpResponse | undefined
          let finalURL = current.toString()
          for (let redirectCount = 0; ; redirectCount += 1) {
            const request: HttpRequestInit = {
              url: current.toString(),
              method: method as HttpMethod,
              headers,
              body,
              redirect: 'manual',
              timeoutMs,
              signal,
              userAgent: headers['User-Agent'] ?? headers['user-agent'] ?? 'MacBox/0.3 (Python Spider network bridge)'
            }
            response = await this.httpClient.send(request)
            responseBytes += response.body.length
            if (response.body.length > this.limits.maxResponseBytes || responseBytes > this.limits.maxTotalResponseBytes) {
              throw new Error('Python Spider 网络响应超过大小限制')
            }
            finalURL = current.toString()
            const redirected = [301, 302, 303, 307, 308].includes(response.status)
            if (!redirected || !followRedirects) break
            if (redirectCount >= 5) throw new Error('Python Spider 网络重定向超过 5 跳限制')
            const location = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === 'location')?.[1]
            if (!location) throw new Error('Python Spider 重定向缺少 Location')
            const next = assertSpiderHttpURL(new URL(location, current).toString())
            if (next.origin !== current.origin) {
              headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(cookie|authorization)$/i.test(name)))
            } else if (next.pathname !== current.pathname) {
              // The helper scoped its Cookie header to the original path.
              headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^cookie$/i.test(name)))
            }
            if ((response.status === 301 || response.status === 302 || response.status === 303) && method === 'POST') {
              method = 'GET'
              body = undefined
              headers = Object.fromEntries(Object.entries(headers).filter(([name]) =>
                !['content-length', 'content-type', 'transfer-encoding'].includes(name.toLowerCase())
              ))
            }
            current = next
          }
          if (!response) throw new Error('Python Spider 网络桥未收到响应')
          write({
            type: 'httpResponse',
            id,
            ok: true,
            status: response.status,
            headers: Object.fromEntries(
              Object.entries(response.headers ?? {}).filter(([name]) => name.toLowerCase() !== 'set-cookie').slice(0, 40)
            ),
            bodyBase64: Buffer.from(response.body).toString('base64'),
            url: finalURL
          })
        } catch (error) {
          write({
            type: 'httpResponse',
            id,
            ok: false,
            error: publicError(error, 'Python Spider 网络请求失败').message
          })
        }
      }

      const handleLine = (line: string): void => {
        if (!line.trim() || settled) return
        let message: ProtocolMessage
        try {
          message = JSON.parse(line) as ProtocolMessage
        } catch {
          finish(new Error('Python Spider helper 返回了无效协议数据'))
          return
        }
        if (message.type === 'result' && message.id === 'operation') {
          if (typeof message.error === 'string' && message.error) {
            const detail = truncateMessage(redactSensitiveText(message.error), 240)
            finish(new Error(message.errorKind === 'unsupported'
              ? `该 Python Spider 需要 MacBox 暂不支持的能力：${detail}`
              : `Python Spider ${operationLabel}失败：${detail}`))
          } else if (typeof message.value === 'string' && Buffer.byteLength(message.value, 'utf8') <= this.limits.maxResultBytes) {
            finish(undefined, message.value)
          } else {
            finish(new Error('Python Spider 返回结果无效或超过大小限制'))
          }
          return
        }
        if (message.type === 'httpRequest' && typeof message.id === 'string' && message.id.length <= 100) {
          void sendHttpResponse(message.id, message)
          return
        }
        finish(new Error('Python Spider helper 请求了未知能力'))
      }

      protocol.on('data', (chunk: Buffer) => {
        if (settled) return
        protocolBytes += chunk.length
        if (protocolBytes > MAX_PROTOCOL_LINE_BYTES + this.limits.maxResultBytes) {
          finish(new Error('Python Spider helper 输出超过协议限制'))
          return
        }
        input += decoder.write(chunk)
        const lines = input.split('\n')
        input = lines.pop() ?? ''
        for (const line of lines) handleLine(line)
      })
      protocol.on('error', () => {
        // The process exit handler supplies the public failure.
      })
      const collectLog = (chunk: Buffer): void => {
        if (guestLog.length < MAX_GUEST_LOG_BYTES) {
          guestLog += chunk.toString('utf8').slice(0, MAX_GUEST_LOG_BYTES - guestLog.length)
        }
      }
      // Guest prints are untrusted output: drain them, keep only a bounded
      // tail for diagnostics and never parse them as protocol messages.
      child.stdout?.on('data', collectLog)
      child.stderr?.on('data', collectLog)
      child.on('error', (error) => finish(publicError(error, '无法启动 Python Spider helper')))
      child.on('exit', (code, exitSignal) => {
        if (settled) return
        const detail = guestLog.trim().split('\n').slice(-3).join(' ')
        const status = exitSignal ? `信号 ${exitSignal}` : `退出码 ${code ?? 'unknown'}`
        finish(new Error(`Python Spider helper 异常退出（${status}）${detail ? `：${truncateMessage(redactSensitiveText(detail), 180)}` : ''}`))
      })
      child.stdin?.on('error', () => {
        // The process exit handler supplies the public failure.
      })
      child.stdin?.write(JSON.stringify(invocation) + '\n')
      child.stdin?.end()
    })
  }
}
