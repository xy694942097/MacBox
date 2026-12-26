import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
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
  truncateMessage
} from '../core'
import {
  assertSpiderHttpURL,
  resolveSpiderPlaybackResult,
  type JSSpiderPlayback,
  type JSSpiderSniffer
} from './jsSpider'
import { createPinnedSpiderHttpClient } from './spiderNetwork'
import { spiderProxy } from './proxyConfig'

const execFileAsync = promisify(execFile)
const MAX_JAR_BYTES = 20 * 1024 * 1024
const MAX_EXT_BYTES = 1024 * 1024
const MAX_PROTOCOL_LINE_BYTES = 8 * 1024 * 1024
const MAX_RESULT_BYTES = 5 * 1024 * 1024
/**
 * Helper JVM heap cap. dex2jar conversion plus ASM stack-map recomputation over
 * the converted JAR's class hierarchy needs more than 128 MiB for common CatVod
 * jars (observed ~240 MiB resident for an 888 KiB DEX jar); 256 MiB stays a hard
 * resource bound while covering real-world spiders. This is a resource limit, not
 * a security boundary.
 */
export const CSP_HELPER_MAX_HEAP = '256m'

function parseSpiderList(input: string, baseURL?: string): CMSPage {
  const result = parseCMSList(input, baseURL)
  // Some Spider Gson wrappers leave their default total at zero. Only repair
  // demonstrably single-page results; never replace a real multi-page total.
  if (result.total === 0 && result.pageCount === result.page && result.items.length > 0) {
    result.total = result.items.length
  }
  return result
}

export interface CspSpiderTarget {
  siteId: string
  name: string
  api: string
  jar?: string
  /** Inherited root spider descriptor, used when the entry has no local jar. */
  spider?: string
  ext?: string
  configURL?: string
  configPath?: string
}

export interface CspSpiderLimits {
  operationTimeoutMs: number
  maxJarBytes: number
  maxRequests: number
  maxResponseBytes: number
  maxTotalResponseBytes: number
  maxResultBytes: number
}

export interface CspHelperCommandContext {
  helperPath: string
  tempDir: string
  jarPath: string
}

export interface CspHelperCommand {
  executable: string
  args: string[]
  env?: Record<string, string>
}

interface CspSpiderServiceOptions {
  httpClient?: HttpClient
  jarHttpClient?: HttpClient
  createHttpClient?: (maxBytes: number) => HttpClient
  limits?: Partial<CspSpiderLimits>
  sniffer?: JSSpiderSniffer
  helperPath?: string
  javaExecutable?: string
  /** Test hook for a protocol fixture; production always uses Java 17. */
  command?: (context: CspHelperCommandContext) => CspHelperCommand | Promise<CspHelperCommand>
}

interface ProtocolMessage {
  type?: unknown
  id?: unknown
  value?: unknown
  error?: unknown
  url?: unknown
  method?: unknown
  headers?: unknown
  bodyBase64?: unknown
}

const DEFAULT_LIMITS: CspSpiderLimits = {
  operationTimeoutMs: 35_000,
  maxJarBytes: MAX_JAR_BYTES,
  // Real CatVod spiders page through episode lists (50 per request) across every
  // play source; a single 800-episode show observed 65+ bridge requests. 128 stays
  // a hard bound while the 35 s operation deadline remains the real cap; the
  // security boundary (private-network rejection, size limits, redirect checks) is
  // unchanged.
  maxRequests: 128,
  maxResponseBytes: 2 * 1024 * 1024,
  maxTotalResponseBytes: 10 * 1024 * 1024,
  maxResultBytes: MAX_RESULT_BYTES
}

function publicError(error: unknown, fallback: string): Error {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : fallback
  return new Error(truncateMessage(redactSensitiveText(raw || fallback), 320))
}

function safeRelativePath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

export function validateCspAPI(api: string): string {
  const match = /^csp_([A-Za-z0-9_$]{1,160})$/.exec(api.trim())
  if (!match) throw new Error('Android Spider API 必须是有效的 csp_ClassName')
  return match[1]
}

export function parseCspJarDescriptor(descriptor: string): { reference: string; md5?: string } {
  const parts = descriptor.split(';md5;')
  const reference = (parts.shift() ?? '').trim()
  if (!reference) throw new Error('Android Spider 缺少 JAR/DEX 地址')
  const md5 = parts.join(';md5;').trim()
  if (md5.startsWith('http')) throw new Error('暂不支持通过第二个远程地址获取 JAR 校验值')
  if (md5 && !/^[a-fA-F0-9]{32}$/.test(md5)) throw new Error('Android Spider JAR 的 MD5 校验值无效')
  return md5 ? { reference, md5: md5.toLowerCase() } : { reference }
}

/**
 * Many CatVod configs put a path/URL in `ext` and expect the app to pass the
 * referenced JSON config's content to `Spider.init`, not the raw path. A raw
 * config string (e.g. `cid=1`) is passed through untouched.
 */
export function isExtReference(value: string): boolean {
  const raw = value.trim()
  if (!raw) return false
  // A bare site origin is a common Spider.init base address. Downloading it
  // here would substitute the site's HTML for the address the rule expects.
  if (/^https?:\/\//i.test(raw)) {
    const url = assertSpiderHttpURL(raw)
    return url.pathname !== '/' || !!url.search || !!url.hash
  }
  if (/^(?:\.{1,2}\/|assets:\/\/)/i.test(raw)) return true
  // Bare relative config filename (e.g. config.json) with no directory prefix.
  // Absolute paths such as /tmp/x.txt are not a config reference.
  return /^[^/\\][^/\\]*\.(?:json|txt|ya?ml)$/i.test(raw)
}

async function readBoundedFile(filePath: string, maxBytes: number): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('Android Spider JAR 路径不是普通文件')
    if (stat.size > maxBytes) throw new Error('Android Spider JAR 超过 20 MiB 限制')
    const buffer = Buffer.alloc(Math.min(stat.size + 1, maxBytes + 1))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead > maxBytes) throw new Error('Android Spider JAR 超过大小限制')
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

function defaultHelperPath(): string {
  if (process.env.MACBOX_CSP_HELPER_JAR) return path.resolve(process.env.MACBOX_CSP_HELPER_JAR)
  if (process.resourcesPath && !process.defaultApp) {
    return path.join(process.resourcesPath, 'csp-helper', 'macbox-csp-helper.jar')
  }
  return path.resolve(__dirname, '../../csp-helper/target/macbox-csp-helper.jar')
}

async function assertJava17(executable: string): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(executable, ['-version'], { timeout: 5000 })
    if (!/version "17(?:\.|")/.test(`${stdout}\n${stderr}`)) throw new Error('not Java 17')
    return executable
  } catch {
    throw new Error('Android Spider 需要 Java 17；请安装 Java 17 或设置 MACBOX_CSP_JAVA')
  }
}

async function findJava17(): Promise<string> {
  if (process.env.MACBOX_CSP_JAVA) return assertJava17(path.resolve(process.env.MACBOX_CSP_JAVA))
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('/usr/libexec/java_home', ['-v', '17'], { timeout: 5000 })
      const home = stdout.trim()
      if (home) return assertJava17(path.join(home, 'bin', 'java'))
    } catch (error) {
      if (error instanceof Error && error.message.includes('需要 Java 17')) throw error
    }
  }
  const executable = process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
    : process.platform === 'win32' ? 'java.exe' : 'java'
  return assertJava17(executable)
}

function protocolHeaders(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Android Spider 请求头必须是对象')
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > 32) throw new Error('Android Spider 请求头数量超过限制')
  const result: Record<string, string> = {}
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim()
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new Error('Android Spider 请求头名称无效')
    if (/^(host|content-length|connection|transfer-encoding|proxy-|upgrade)$/i.test(name)) {
      throw new Error(`Android Spider 不允许设置请求头 ${name}`)
    }
    if (typeof rawValue !== 'string' || rawValue.length > 4096 || /[\r\n]/.test(rawValue)) {
      throw new Error('Android Spider 请求头内容无效')
    }
    result[name] = rawValue
  }
  return result
}

interface DownloadedFile {
  bytes: Buffer
  expiresAt: number
}

// A single source can make many model calls before its first episode starts.
// Keep the lifetime short even when the server permits longer reuse.
function jarLifetime(headers: Record<string, string> = {}): number {
  const values = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))
  const policy = values['cache-control'] ?? ''
  if (/no-store|no-cache|private/i.test(policy) || /no-cache/i.test(values.pragma ?? '')) return 0
  const maxAge = /\bmax-age\s*=\s*"?(\d+)/i.exec(policy)
  const remaining = maxAge
    ? (Number(maxAge[1]) - Number(values.age ?? 0)) * 1000
    : values.expires ? Date.parse(values.expires) - Date.now() : Infinity
  return Math.min(120_000, remaining)
}

// Coalesce overlapping reads only. Callers with their own cancellation
// signal never share an in-flight operation.
function inFlight<T>(pending: Map<string, Promise<T>>, key: string, start: () => Promise<T>): Promise<T> {
  const existing = pending.get(key)
  if (existing) return existing
  const result = start().finally(() => pending.delete(key))
  pending.set(key, result)
  return result
}

export class CspSpiderService {
  private readonly httpClient: HttpClient
  private readonly jarHttpClient: HttpClient
  private readonly limits: CspSpiderLimits
  private readonly sniffer?: JSSpiderSniffer
  private readonly helperPath?: string
  private readonly javaExecutable?: string
  private readonly command?: CspSpiderServiceOptions['command']
  private readonly pendingDownloads = new Map<string, Promise<DownloadedFile>>()
  private readonly pendingHome = new Map<string, Promise<string>>()
  private recentJar?: { key: string; file: DownloadedFile; timer: NodeJS.Timeout }

  constructor(options: CspSpiderServiceOptions = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...options.limits }
    const createHttpClient = options.createHttpClient ?? ((maxBytes: number) => createPinnedSpiderHttpClient({ maxBytes }))
    this.httpClient = options.httpClient ?? createHttpClient(this.limits.maxResponseBytes)
    this.jarHttpClient = options.jarHttpClient ?? options.httpClient ?? createHttpClient(this.limits.maxJarBytes)
    this.sniffer = options.sniffer
    this.helperPath = options.helperPath
    this.javaExecutable = options.javaExecutable
    this.command = options.command
  }

  private home(target: CspSpiderTarget, method: 'home' | 'homeVod', signal?: AbortSignal): Promise<string> {
    const args = method === 'home' ? [true] : []
    if (signal) return this.invoke(target, method, args, signal)
    // The initial view and the first-category fallback can ask for the same
    // data concurrently. Share that one operation only, including its failure.
    return inFlight(this.pendingHome, JSON.stringify([target, method, spiderProxy]), () => this.invoke(target, method, args))
  }

  async categories(target: CspSpiderTarget, signal?: AbortSignal): Promise<CMSCategory[]> {
    return parseCMSCategories(await this.home(target, 'home', signal))
  }

  async videos(target: CspSpiderTarget, categoryId: string | undefined, page: number, signal?: AbortSignal): Promise<CMSPage> {
    const raw = categoryId
      ? await this.invoke(target, 'category', [categoryId, String(page), false, {}], signal)
      : await this.home(target, 'homeVod', signal)
    // An optional homeVideoContent() may return a blank string. The adapter
    // already knows how to fetch the first category for an empty home.
    if (!categoryId && !raw.trim()) return { items: [], page: 1, pageCount: 1 }
    return parseSpiderList(raw, target.configURL)
  }

  async search(target: CspSpiderTarget, keyword: string, page: number, signal?: AbortSignal): Promise<CMSPage> {
    const raw = await this.invoke(target, 'search', [keyword, false, String(page)], signal)
    return parseSpiderList(raw, target.configURL)
  }

  async detail(target: CspSpiderTarget, videoId: string, signal?: AbortSignal): Promise<CMSVideoDetail> {
    return parseCMSDetail(await this.invoke(target, 'detail', [[videoId]], signal), target.configURL)
  }

  async play(
    target: CspSpiderTarget,
    flag: string,
    episodeURL: string,
    videoId?: string,
    signal?: AbortSignal
  ): Promise<JSSpiderPlayback> {
    void videoId
    const raw = await this.invoke(target, 'play', [flag, episodeURL, []], signal)
    return resolveSpiderPlaybackResult(raw, this.sniffer)
  }

  private async resolveLocalJar(reference: string, configPath: string): Promise<string> {
    const root = await fs.realpath(path.dirname(configPath))
    const candidate = reference.startsWith('file://')
      ? fileURLToPath(reference)
      : path.resolve(path.dirname(configPath), reference)
    const resolved = await fs.realpath(candidate)
    if (!safeRelativePath(root, resolved)) throw new Error('Android Spider 本地 JAR 越出所属配置目录')
    return resolved
  }

  private download(siteId: string, kind: 'JAR' | 'ext 配置', url: URL, signal?: AbortSignal): Promise<DownloadedFile> {
    const start = () => this.fetchFile(kind, url, signal)
    if (signal) return start()
    return inFlight(this.pendingDownloads, JSON.stringify([siteId, kind, url.href, spiderProxy]), start)
  }

  private async fetchFile(kind: 'JAR' | 'ext 配置', initialURL: URL, signal?: AbortSignal): Promise<DownloadedFile> {
    const maxBytes = kind === 'JAR' ? this.limits.maxJarBytes : MAX_EXT_BYTES
    const accept = kind === 'JAR' ? 'application/java-archive, application/octet-stream, */*' : 'application/json, text/plain, */*'
    let current = initialURL
    let expiresAt = kind === 'JAR' ? Infinity : 0
    for (let redirectCount = 0; ; redirectCount += 1) {
      if (signal?.aborted) throw new Error('Android Spider 操作已取消')
      const response = await this.jarHttpClient.send({
        url: current.toString(),
        method: 'GET',
        headers: { Accept: accept },
        userAgent: 'MacBox/0.3 (Android Spider isolated helper)',
        redirect: 'manual',
        timeoutMs: Math.min(15_000, this.limits.operationTimeoutMs),
        signal
      }).catch((error) => {
        throw new Error(`Android Spider ${kind} 下载失败：${publicError(error, '网络请求失败').message}`)
      })
      if (response.body.length > maxBytes) throw new Error(`Android Spider ${kind} 超过大小限制`)
      if (kind === 'JAR') expiresAt = Math.min(expiresAt, Date.now() + jarLifetime(response.headers))
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        if (response.status < 200 || response.status >= 300) {
          throw new Error(`Android Spider ${kind} 下载失败：HTTP ${response.status}`)
        }
        return { bytes: Buffer.from(response.body), expiresAt: response.status === 200 ? expiresAt : 0 }
      }
      if (redirectCount >= 5) throw new Error(`Android Spider ${kind} 重定向超过 5 跳限制`)
      const location = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === 'location')?.[1]
      if (!location) throw new Error(`Android Spider ${kind} 重定向缺少 Location`)
      current = assertSpiderHttpURL(new URL(location, current).toString())
    }
  }

  private async materializeJar(target: CspSpiderTarget, jarPath: string, signal?: AbortSignal) {
    const descriptor = target.jar?.trim() || target.spider?.trim() || ''
    const { reference, md5 } = parseCspJarDescriptor(descriptor)
    let bytes: Buffer
    let remember: (() => void) | undefined
    if (/^https?:\/\//i.test(reference) || target.configURL) {
      if (signal?.aborted) throw new Error('Android Spider 操作已取消')
      const normalized = reference.startsWith('assets://') ? reference.slice('assets://'.length).replace(/^\/+/, '') : reference
      const url = assertSpiderHttpURL(/^https?:\/\//i.test(reference) ? reference : new URL(normalized, target.configURL).toString())
      const key = createHash('sha256').update(JSON.stringify([target.siteId, url.href, md5, spiderProxy])).digest('hex')
      if (this.recentJar?.key === key && this.recentJar.file.expiresAt > Date.now()) {
        bytes = this.recentJar.file.bytes
      } else {
        const file = await this.download(target.siteId, 'JAR', url, signal)
        bytes = file.bytes
        // Only retain a package after a successful helper call. Expiry is
        // fixed at download time and is never extended on use.
        remember = () => {
          const remaining = file.expiresAt - Date.now()
          if (!(remaining > 0)) return
          if (this.recentJar) clearTimeout(this.recentJar.timer)
          const timer = setTimeout(() => { this.recentJar = undefined }, remaining).unref()
          this.recentJar = { key, file, timer }
        }
      }
    } else if (target.configPath) {
      bytes = await readBoundedFile(await this.resolveLocalJar(reference, target.configPath), this.limits.maxJarBytes)
    } else {
      throw new Error('Android Spider JAR 缺少可解析的配置根地址')
    }
    if (bytes.length === 0) throw new Error('Android Spider JAR 为空')
    if (md5) {
      const actual = createHash('md5').update(bytes).digest('hex')
      if (actual !== md5) throw new Error('Android Spider JAR 与配置声明的 MD5 不一致')
    }
    await fs.writeFile(jarPath, bytes, { mode: 0o600, flag: 'wx' })
    await fs.chmod(jarPath, 0o400)
    return { remember }
  }

  private async materializeExt(target: CspSpiderTarget, signal?: AbortSignal): Promise<string> {
    const raw = target.ext?.trim() ?? ''
    if (!raw || !isExtReference(raw)) return raw
    let bytes: Buffer
    if (/^https?:\/\//i.test(raw) || target.configURL) {
      const normalized = raw.startsWith('assets://') ? raw.slice('assets://'.length).replace(/^\/+/, '') : raw
      const url = assertSpiderHttpURL(/^https?:\/\//i.test(raw) ? raw : new URL(normalized, target.configURL).toString())
      // Bili loads the config itself over the bridge. Giving it the JSON
      // instead makes it try to construct a request with a JSON object as URL.
      if (target.api.trim() === 'csp_Bili') return url.href
      bytes = (await this.download(target.siteId, 'ext 配置', url, signal)).bytes
    } else if (target.configPath) {
      bytes = await readBoundedFile(await this.resolveLocalJar(raw, target.configPath), MAX_EXT_BYTES)
    } else {
      return raw
    }
    if (bytes.length === 0) throw new Error('Android Spider ext 配置为空')
    return bytes.toString('utf8')
  }

  private async productionCommand(context: CspHelperCommandContext): Promise<CspHelperCommand> {
    const helperPath = this.helperPath ?? defaultHelperPath()
    const stat = await fs.stat(helperPath).catch(() => undefined)
    if (!stat?.isFile()) throw new Error('Android Spider helper 未安装，请先构建或安装 csp-helper')
    const executable = this.javaExecutable
      ? await assertJava17(path.resolve(this.javaExecutable))
      : await findJava17()
    const javaHome = path.dirname(path.dirname(executable))
    const env: Record<string, string> = {
      HOME: context.tempDir,
      TMPDIR: context.tempDir,
      TEMP: context.tempDir,
      TMP: context.tempDir,
      JAVA_HOME: javaHome,
      PATH: `${path.dirname(executable)}${path.delimiter}/usr/bin${path.delimiter}/bin`
    }
    if (process.platform === 'win32' && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot
    return {
      executable,
      args: [
        // See CSP_HELPER_MAX_HEAP: dex2jar + ASM stack-map recomputation needs
        // more than 128 MiB for common CatVod jars.
        `-Xmx${CSP_HELPER_MAX_HEAP}`,
        '-Xss1m',
        `-Djava.io.tmpdir=${context.tempDir}`,
        '-Djava.security.manager=allow',
        '-jar',
        context.helperPath
      ],
      env
    }
  }

  /** Public for local fixtures; production callers use model methods above. */
  async invoke(target: CspSpiderTarget, method: string, args: unknown[], signal?: AbortSignal): Promise<string> {
    if (!/^(home|homeVod|category|search|detail|play)$/.test(method)) {
      throw new Error('不允许调用未知 Android Spider 方法')
    }
    const className = validateCspAPI(target.api)
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-csp-'))
    let child: ChildProcessWithoutNullStreams | undefined
    let failure: Error | undefined
    const controller = new AbortController()
    const abortFromParent = (): void => controller.abort()
    signal?.addEventListener('abort', abortFromParent, { once: true })
    if (signal?.aborted) controller.abort()
    try {
      const helperPath = this.helperPath ?? defaultHelperPath()
      const jarPath = path.join(tempDir, 'input.jar')
      // Production prerequisites are checked once per invocation, before any
      // remote JAR/ext request. Fixture commands deliberately skip host Java.
      const preparedCommand = this.command
        ? undefined
        : await this.productionCommand({ helperPath, tempDir, jarPath })
      const { remember } = await this.materializeJar(target, jarPath, signal)
      const ext = await this.materializeExt(target, signal)
      const command = preparedCommand ?? await this.command!({ helperPath, tempDir, jarPath })
      child = spawn(command.executable, command.args, {
        cwd: tempDir,
        env: command.env ?? { HOME: tempDir, TMPDIR: tempDir },
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      })
      const operation = this.runProtocol(child, {
        type: 'invoke',
        id: 'operation',
        jarPath,
        className,
        siteId: target.siteId,
        ext,
        method,
        args
      }, controller.signal)
      const result = await operation
      remember?.()
      return result
    } catch (error) {
      failure = publicError(error, 'Android Spider 执行失败')
      throw failure
    } finally {
      signal?.removeEventListener('abort', abortFromParent)
      controller.abort()
      if (child && child.exitCode === null && child.signalCode === null) {
        const running = child
        running.kill('SIGKILL')
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2000)
          running.once('exit', () => { clearTimeout(timer); resolve() })
        })
      }
      try {
        await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch (error) {
        if (!failure) throw publicError(error, 'Android Spider 临时文件清理失败')
      }
    }
  }

  private async runProtocol(
    child: ChildProcessWithoutNullStreams,
    invocation: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false
      let input = ''
      let stdoutBytes = 0
      let stderr = ''
      let requestCount = 0
      let responseBytes = 0
      let bridgeFailure: string | undefined
      const decoder = new StringDecoder('utf8')
      const timer = setTimeout(() => finish(new Error('Android Spider 执行超时')), this.limits.operationTimeoutMs)

      const write = (message: Record<string, unknown>): void => {
        if (settled || child.stdin.destroyed) return
        child.stdin.write(JSON.stringify(message) + '\n')
      }
      const finish = (error?: Error, value?: string): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        child.kill('SIGKILL')
        if (error) reject(error)
        else resolve(value ?? '')
      }
      const onAbort = (): void => finish(new Error('Android Spider 操作已取消'))
      signal.addEventListener('abort', onAbort, { once: true })

      const sendHttpResponse = async (id: string, message: ProtocolMessage): Promise<void> => {
        try {
          if (typeof message.url !== 'string') throw new Error('Android Spider 网络请求缺少 URL')
          let method = String(message.method ?? 'GET').toUpperCase()
          if (method !== 'GET' && method !== 'POST') throw new Error('Android Spider 网络桥仅允许 GET/POST')
          let headers = protocolHeaders(message.headers)
          let body: string | undefined
          if (message.bodyBase64 !== undefined) {
            if (typeof message.bodyBase64 !== 'string') throw new Error('Android Spider 请求体编码无效')
            const bytes = Buffer.from(message.bodyBase64, 'base64')
            if (bytes.length > 256 * 1024) throw new Error('Android Spider 请求体超过大小限制')
            body = bytes.toString('utf8')
          }
          requestCount += 1
          if (requestCount > this.limits.maxRequests) throw new Error('Android Spider 网络请求数超过限制')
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
              timeoutMs: Math.min(10_000, this.limits.operationTimeoutMs),
              signal,
              userAgent: headers['User-Agent'] ?? headers['user-agent'] ?? 'MacBox/0.3 (Android Spider network bridge)'
            }
            response = await this.httpClient.send(request)
            responseBytes += response.body.length
            if (response.body.length > this.limits.maxResponseBytes || responseBytes > this.limits.maxTotalResponseBytes) {
              throw new Error('Android Spider 网络响应超过大小限制')
            }
            finalURL = current.toString()
            if (![301, 302, 303, 307, 308].includes(response.status)) break
            if (redirectCount >= 5) throw new Error('Android Spider 网络重定向超过 5 跳限制')
            const location = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === 'location')?.[1]
            if (!location) throw new Error('Android Spider 重定向缺少 Location')
            const next = assertSpiderHttpURL(new URL(location, current).toString())
            if (next.origin !== current.origin) {
              headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(cookie|authorization)$/i.test(name)))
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
          if (!response) throw new Error('Android Spider 网络桥未收到响应')
          if (response.status >= 400) bridgeFailure = `HTTP ${response.status}`
          write({
            type: 'httpResponse',
            id,
            ok: true,
            status: response.status,
            headers: Object.fromEntries(Object.entries(response.headers ?? {}).filter(([name]) => name.toLowerCase() !== 'set-cookie').slice(0, 40)),
            bodyBase64: Buffer.from(response.body).toString('base64'),
            url: finalURL
          })
        } catch (error) {
          bridgeFailure ??= '网络请求失败'
          write({ type: 'httpResponse', id, ok: false, error: publicError(error, 'Android Spider 网络请求失败').message })
        }
      }

      const handleLine = (line: string): void => {
        if (!line.trim() || settled) return
        let message: ProtocolMessage
        try {
          message = JSON.parse(line) as ProtocolMessage
        } catch {
          finish(new Error('Android Spider helper 返回了无效协议数据'))
          return
        }
        if (message.type === 'result' && message.id === 'operation') {
          if (typeof message.error === 'string' && message.error) {
            finish(publicError(message.error, 'Android Spider 执行失败'))
          } else if (typeof message.value === 'string' && Buffer.byteLength(message.value, 'utf8') <= this.limits.maxResultBytes) {
            // Some rules catch a bridge exception and return "". Do not silently
            // fall back to another request after a denial or network failure.
            if (!message.value.trim() && bridgeFailure) {
              finish(new Error(`Android Spider 返回空内容，网络桥曾报告 ${bridgeFailure}`))
            } else {
              finish(undefined, message.value)
            }
          } else {
            finish(new Error('Android Spider 返回结果无效或超过大小限制'))
          }
          return
        }
        if (message.type === 'httpRequest' && typeof message.id === 'string' && message.id.length <= 100) {
          void sendHttpResponse(message.id, message)
          return
        }
        finish(new Error('Android Spider helper 请求了未知能力'))
      }

      child.stdout.on('data', (chunk: Buffer) => {
        if (settled) return
        stdoutBytes += chunk.length
        if (stdoutBytes > MAX_PROTOCOL_LINE_BYTES + this.limits.maxResultBytes) {
          finish(new Error('Android Spider helper 输出超过协议限制'))
          return
        }
        input += decoder.write(chunk)
        const lines = input.split('\n')
        input = lines.pop() ?? ''
        for (const line of lines) handleLine(line)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 16_000) stderr += chunk.toString('utf8').slice(0, 16_000 - stderr.length)
      })
      child.on('error', (error) => finish(publicError(error, '无法启动 Android Spider helper')))
      child.on('exit', (code) => {
        if (!settled) {
          const detail = stderr.trim().split('\n').slice(-3).join(' ')
          finish(new Error(`Android Spider helper 异常退出（${code ?? 'unknown'}）${detail ? `：${truncateMessage(redactSensitiveText(detail), 180)}` : ''}`))
        }
      })
      child.stdin.on('error', () => {
        // The process exit handler supplies the public failure.
      })
      write(invocation)
    })
  }
}
