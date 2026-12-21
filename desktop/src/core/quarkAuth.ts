/**
 * Official Quark web/mobile QR login handshake, ported from the verified
 * Swift `QuarkAuthService.swift`. Only official Quark login endpoints are used:
 *   GET  pan.quark.cn/                              (prime CSRF/host cookies)
 *   GET  uop.quark.cn/cas/ajax/getTokenForQrcodeLogin
 *   GET  uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken
 *   GET  pan.quark.cn/account/info?st=<ticket>&lw=scan  (exchange ticket -> cookies)
 *   GET  drive.quark.cn/1/clouddrive/config + /file/sort (complete/validate session)
 * Cookies are held in an isolated in-memory jar, never logged or returned in
 * errors, and only whitelisted drive auth cookies are persisted through the
 * injected secure CredentialStore (Electron main safeStorage). No save,
 * transfer, write or delete call exists in this module.
 */

import { CredentialStore, CREDENTIAL_KEYS } from './credentialStore'
import { HttpClient, HttpRequestInit, HttpResponse } from './http'
import { intOf, nonEmptyStringOf, recordOf } from './looseJson'
import { redactSensitiveText } from './redaction'
import { buildStrictQueryURL } from './shareCloudCore'

export type QuarkAuthErrorKind =
  | 'network'
  | 'httpStatus'
  | 'invalidResponse'
  | 'apiError'
  | 'expiredOrCancelled'
  | 'notAuthenticated'

export class QuarkAuthError extends Error {
  readonly kind: QuarkAuthErrorKind
  readonly httpStatus?: number
  readonly apiStatus?: number

  constructor(
    kind: QuarkAuthErrorKind,
    message: string,
    meta: { httpStatus?: number; apiStatus?: number } = {}
  ) {
    super(message)
    this.name = 'QuarkAuthError'
    this.kind = kind
    if (meta.httpStatus !== undefined) this.httpStatus = meta.httpStatus
    if (meta.apiStatus !== undefined) this.apiStatus = meta.apiStatus
  }
}

export interface QuarkCredentials {
  cookie: string
  /** Epoch seconds, matching the Swift Keychain payload. */
  savedAt: number
}

export interface QuarkQRLogin {
  /** Login token; only used for polling in main. Never log or send to renderer. */
  token: string
  /** Official Quark login URL to be rendered locally as a QR code. */
  loginURL: string
  /** Epoch milliseconds. */
  createdAt: number
}

export type QuarkQRPollResult =
  | { state: 'waiting' }
  | { state: 'authorized'; serviceTicket: string }
  | { state: 'expired'; message: string }

const QUARK_QR_HOME_URL = 'https://pan.quark.cn/'
const QUARK_QR_TOKEN_URL = 'https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin'
const QUARK_QR_POLL_URL = 'https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken'
const QUARK_QR_TARGET_PAGE = 'https://su.quark.cn/4_eMHBJ'
const QUARK_ACCOUNT_INFO_URL = 'https://pan.quark.cn/account/info'
const QUARK_DRIVE_CONFIG_URL = 'https://drive.quark.cn/1/clouddrive/config'
const QUARK_DRIVE_LIST_URL = 'https://drive.quark.cn/1/clouddrive/file/sort'
const QUARK_DRIVE_PC_LIST_URL = 'https://drive-pc.quark.cn/1/clouddrive/file/sort'

const QUARK_BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const QUARK_LIST_UA =
  'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36'

const QUARK_AUTH_COOKIE_NAMES = ['__pus', '__puus', '__kp', '__kps', '__ktd', '__uid'] as const

interface JarCookie {
  name: string
  value: string
  domain: string
  hostOnly: boolean
  path: string
  expiresAt?: number
}

function defaultCookiePath(pathname: string): string {
  if (!pathname.startsWith('/')) return '/'
  const lastSlash = pathname.lastIndexOf('/')
  if (lastSlash <= 0) return '/'
  return pathname.slice(0, lastSlash)
}

function pathMatches(cookiePath: string, requestPath: string): boolean {
  if (cookiePath === '/') return true
  if (requestPath === cookiePath) return true
  const prefix = cookiePath.endsWith('/') ? cookiePath : `${cookiePath}/`
  return requestPath.startsWith(prefix)
}

function isQuarkHost(host: string): boolean {
  const lowered = host.toLowerCase()
  return lowered === 'quark.cn' || lowered.endsWith('.quark.cn')
}

function splitSetCookieHeader(raw: string): string[] {
  const lines = raw
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
  if (lines.length > 1) return lines
  // Some HTTP stacks comma-join multiple cookies; split only before `name=`
  // (never inside Expires=Wed, 21 Oct ...).
  return raw
    .split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

/** Isolated cookie jar for the Quark official login redirect chain. */
export class QuarkAuthCookieJar {
  private readonly cookies = new Map<string, JarCookie>()
  private readonly now: () => number

  constructor(now: () => number = () => Date.now()) {
    this.now = now
  }

  clear(): void {
    this.cookies.clear()
  }

  ingestFromHeaders(headers: Record<string, string> | undefined, requestURL: string): void {
    if (!headers) return
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === 'set-cookie' && value) {
        this.ingestSetCookieHeader(value, requestURL)
      }
    }
  }

  ingestSetCookieHeader(header: string, requestURL: string): void {
    let request: URL
    try {
      request = new URL(requestURL)
    } catch {
      return
    }
    for (const line of splitSetCookieHeader(header)) {
      const parts = line.split(';')
      const pair = parts.shift()?.trim() ?? ''
      const equals = pair.indexOf('=')
      if (equals <= 0) continue
      const name = pair.slice(0, equals).trim()
      const value = pair.slice(equals + 1).trim()
      if (name === '') continue
      let domain = request.hostname.toLowerCase()
      let hostOnly = true
      let cookiePath = defaultCookiePath(request.pathname)
      let expiresAt: number | undefined
      let deleteCookie = value === ''
      for (const rawAttribute of parts) {
        const attribute = rawAttribute.trim()
        if (attribute === '') continue
        const eq = attribute.indexOf('=')
        const attrName = (eq >= 0 ? attribute.slice(0, eq) : attribute).trim().toLowerCase()
        const attrValue = eq >= 0 ? attribute.slice(eq + 1).trim() : ''
        if (attrName === 'domain' && attrValue !== '') {
          domain = attrValue.replace(/^\.+/, '').toLowerCase()
          hostOnly = false
        } else if (attrName === 'path' && attrValue.startsWith('/')) {
          cookiePath = attrValue
        } else if (attrName === 'max-age') {
          const seconds = Number(attrValue)
          if (Number.isFinite(seconds)) {
            if (seconds <= 0) deleteCookie = true
            else expiresAt = this.now() + seconds * 1000
          }
        } else if (attrName === 'expires') {
          const parsed = Date.parse(attrValue)
          if (Number.isFinite(parsed)) {
            if (parsed <= this.now()) deleteCookie = true
            else expiresAt = parsed
          }
        }
      }
      if (deleteCookie) {
        for (const [key, cookie] of [...this.cookies.entries()]) {
          if (
            cookie.name === name &&
            cookie.domain === domain &&
            cookie.path === cookiePath
          ) {
            this.cookies.delete(key)
          }
        }
        continue
      }
      const record: JarCookie = { name, value, domain, hostOnly, path: cookiePath }
      if (expiresAt !== undefined) record.expiresAt = expiresAt
      this.cookies.set(`${domain}|${cookiePath}|${name}`, record)
    }
  }

  private matchingCookies(url: URL): JarCookie[] {
    const now = this.now()
    const host = url.hostname.toLowerCase()
    const path = url.pathname || '/'
    const result: JarCookie[] = []
    for (const [key, cookie] of [...this.cookies.entries()]) {
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
        this.cookies.delete(key)
        continue
      }
      const hostMatches = cookie.hostOnly
        ? host === cookie.domain
        : host === cookie.domain || host.endsWith(`.${cookie.domain}`)
      if (!hostMatches) continue
      if (!pathMatches(cookie.path, path)) continue
      result.push(cookie)
    }
    return result.sort((lhs, rhs) => {
      if (lhs.path.length !== rhs.path.length) return rhs.path.length - lhs.path.length
      return lhs.name.localeCompare(rhs.name)
    })
  }

  cookieNames(): string[] {
    return [...new Set([...this.cookies.values()].map((cookie) => cookie.name))].sort()
  }

  cookieValue(name: string, url: string): string | undefined {
    try {
      return this.matchingCookies(new URL(url)).find((cookie) => cookie.name === name)?.value
    } catch {
      return undefined
    }
  }

  cookieHeader(url: string): string {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return ''
    }
    const seen = new Set<string>()
    const pairs: string[] = []
    for (const cookie of this.matchingCookies(parsed)) {
      if (seen.has(cookie.name)) continue
      seen.add(cookie.name)
      const value = cookie.value.trim()
      if (value !== '') pairs.push(`${cookie.name}=${value}`)
    }
    return pairs.join('; ')
  }

  authCookies(url: string): Record<string, string> {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return {}
    }
    const result: Record<string, string> = {}
    const seen = new Set<string>()
    for (const cookie of this.matchingCookies(parsed)) {
      if (seen.has(cookie.name)) continue
      seen.add(cookie.name)
      const value = cookie.value.trim()
      if (value === '') continue
      if ((QUARK_AUTH_COOKIE_NAMES as readonly string[]).includes(cookie.name)) {
        result[cookie.name] = value
      }
    }
    return result
  }
}

function authHeader(auth: Record<string, string>): string {
  return QUARK_AUTH_COOKIE_NAMES.flatMap((name) => {
    const value = auth[name]?.trim()
    return value ? [`${name}=${value}`] : []
  }).join('; ')
}

/** Cookie names only (never values), safe for diagnostics. */
export function quarkCredentialCookieNames(cookie: string): string[] {
  return cookie
    .split(';')
    .map((part) => part.trim().split('=')[0]?.trim() ?? '')
    .filter((name) => name !== '')
    .sort()
}

function randomRequestID(): string {
  const candidate = globalThis as {
    crypto?: { randomUUID?: () => string }
  }
  if (candidate.crypto && typeof candidate.crypto.randomUUID === 'function') {
    return candidate.crypto.randomUUID().toLowerCase()
  }
  let out = ''
  for (let i = 0; i < 32; i += 1) {
    out += Math.floor(Math.random() * 16).toString(16)
  }
  return out
}

export interface QuarkAuthServiceOptions {
  httpClient: HttpClient
  credentialStore: CredentialStore
  now?: () => number
  requestId?: () => string
}

export class QuarkAuthService {
  private readonly httpClient: HttpClient
  private readonly credentialStore: CredentialStore
  private readonly jar: QuarkAuthCookieJar
  private readonly now: () => number
  private readonly requestId: () => string

  constructor(options: QuarkAuthServiceOptions) {
    this.httpClient = options.httpClient
    this.credentialStore = options.credentialStore
    this.now = options.now ?? (() => Date.now())
    this.jar = new QuarkAuthCookieJar(this.now)
    this.requestId = options.requestId ?? randomRequestID
  }

  async loadStoredCredentials(): Promise<QuarkCredentials | undefined> {
    const raw = await this.credentialStore.load(CREDENTIAL_KEYS.quarkSession)
    if (!raw) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch {
      return undefined
    }
    const object = recordOf(parsed)
    const cookie = object ? nonEmptyStringOf(object.cookie) : undefined
    if (!cookie) return undefined
    const savedAt = object ? intOf(object.savedAt) : undefined
    return {
      cookie,
      savedAt: savedAt !== undefined ? savedAt : Math.floor(this.now() / 1000)
    }
  }

  async clearStoredCredentials(): Promise<void> {
    await this.credentialStore.remove(CREDENTIAL_KEYS.quarkSession)
  }

  private async saveCredentials(credentials: QuarkCredentials): Promise<void> {
    await this.credentialStore.save(
      CREDENTIAL_KEYS.quarkSession,
      JSON.stringify({
        version: 1,
        cookie: credentials.cookie,
        savedAt: credentials.savedAt
      })
    )
  }

  sessionCookieNamesForDiagnostics(): string[] {
    return this.jar.cookieNames()
  }

  private makeRequest(
    url: string,
    options: {
      cookie?: string
      accept?: string
      userAgent?: string
      referer?: string
      ctoken?: string
    } = {}
  ): HttpRequestInit {
    const headers: Record<string, string> = {
      'User-Agent': options.userAgent ?? QUARK_BROWSER_UA,
      Accept: options.accept ?? 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Origin: 'https://pan.quark.cn',
      Referer: options.referer ?? 'https://pan.quark.cn/',
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache'
    }
    if (options.cookie) headers.Cookie = options.cookie
    if (options.ctoken) headers['X-CSRF-Token'] = options.ctoken
    return {
      url,
      method: 'GET',
      headers,
      timeoutMs: 25_000,
      redirect: 'manual'
    }
  }

  private async send(
    request: HttpRequestInit,
    failureContext: string,
    secrets: Array<string | undefined | null> = []
  ): Promise<Uint8Array> {
    let currentURL = request.url
    let currentHeaders: Record<string, string> = { ...(request.headers ?? {}) }
    const maxRedirects = 6
    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
      let response: HttpResponse
      try {
        response = await this.httpClient.send({
          ...request,
          url: currentURL,
          headers: currentHeaders,
          redirect: 'manual'
        })
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new QuarkAuthError(
          'network',
          redactSensitiveText(`夸克请求失败：${failureContext}：${detail}`, secrets)
        )
      }
      this.jar.ingestFromHeaders(response.headers, currentURL)
      const location = this.headerOf(response.headers, 'location')
      const isRedirect = [301, 302, 303, 307, 308].includes(response.status)
      if (isRedirect && location) {
        if (redirectCount === maxRedirects) {
          throw new QuarkAuthError('invalidResponse', '夸克登录重定向次数过多')
        }
        let nextURL: URL
        try {
          nextURL = new URL(location, currentURL)
        } catch {
          throw new QuarkAuthError('invalidResponse', '夸克登录返回了无效的重定向地址')
        }
        if (nextURL.protocol !== 'https:' || !isQuarkHost(nextURL.hostname)) {
          throw new QuarkAuthError('invalidResponse', '夸克登录重定向到非官方域名，已中止')
        }
        currentURL = nextURL.toString()
        const cookie = this.jar.cookieHeader(currentURL)
        if (cookie) currentHeaders = { ...currentHeaders, Cookie: cookie }
        else delete currentHeaders.Cookie
        continue
      }
      if (response.status < 200 || response.status >= 300) {
        throw new QuarkAuthError(
          'httpStatus',
          redactSensitiveText(`夸克服务返回 HTTP ${response.status}（${failureContext}）`, secrets),
          { httpStatus: response.status }
        )
      }
      return response.body
    }
    throw new QuarkAuthError('invalidResponse', '夸克登录重定向次数过多')
  }

  private headerOf(headers: Record<string, string> | undefined, name: string): string | undefined {
    if (!headers) return undefined
    const lowered = name.toLowerCase()
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === lowered) return value
    }
    return undefined
  }

  private parseJSONObject(body: Uint8Array, failureMessage: string): Record<string, unknown> {
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8').decode(body)) as unknown
    } catch {
      throw new QuarkAuthError('invalidResponse', failureMessage)
    }
    const object = recordOf(parsed)
    if (!object) throw new QuarkAuthError('invalidResponse', failureMessage)
    return object
  }

  private buildLoginURL(token: string): string {
    return buildStrictQueryURL(QUARK_QR_TARGET_PAGE, [
      ['token', token],
      ['client_id', '532'],
      ['ssb', 'weblogin'],
      ['uc_param_str', ''],
      ['uc_biz_str', 'S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0']
    ])
  }

  async createQRCode(): Promise<QuarkQRLogin> {
    this.jar.clear()
    // Official web login opens pan.quark.cn first so account/info receives the
    // host-scoped `ctoken` CSRF cookie and CAS receives `_UP_*` cookies.
    await this.send(
      this.makeRequest(QUARK_QR_HOME_URL, {
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }),
      '打开夸克网盘首页'
    )
    const url = buildStrictQueryURL(QUARK_QR_TOKEN_URL, [
      ['client_id', '532'],
      ['v', '1.2'],
      ['request_id', this.requestId()]
    ])
    const body = await this.send(
      this.makeRequest(url, { cookie: this.jar.cookieHeader(url) }),
      '获取二维码'
    )
    const object = this.parseJSONObject(body, '二维码接口响应不是 JSON')
    const status = intOf(object.status)
    if (status !== undefined && status !== 2_000_000) {
      const message = nonEmptyStringOf(object.message) ?? '未知错误'
      throw new QuarkAuthError('apiError', `夸克二维码接口返回错误：${message}`, {
        apiStatus: status
      })
    }
    const data = recordOf(object.data)
    const members = data ? recordOf(data.members) : undefined
    const token = members ? nonEmptyStringOf(members.token) : undefined
    if (!token) {
      throw new QuarkAuthError('invalidResponse', '二维码接口未返回 token')
    }
    return {
      token,
      loginURL: this.buildLoginURL(token),
      createdAt: this.now()
    }
  }

  async pollQRCode(token: string): Promise<QuarkQRPollResult> {
    const trimmed = token.trim()
    if (trimmed === '') {
      throw new QuarkAuthError('invalidResponse', '夸克二维码令牌为空')
    }
    const url = buildStrictQueryURL(QUARK_QR_POLL_URL, [
      ['client_id', '532'],
      ['v', '1.2'],
      ['token', trimmed],
      ['request_id', this.requestId()]
    ])
    const body = await this.send(
      this.makeRequest(url, { cookie: this.jar.cookieHeader(url) }),
      '查询扫码状态',
      [trimmed]
    )
    const object = this.parseJSONObject(body, '二维码轮询响应不是 JSON')
    const result = QuarkAuthService.parsePollResponse(object)
    if (result.state === 'expired') {
      return { ...result, message: redactSensitiveText(result.message, [trimmed]) }
    }
    return result
  }

  static parsePollResponse(object: Record<string, unknown>): QuarkQRPollResult {
    const status = intOf(object.status)
    const message = nonEmptyStringOf(object.message) ?? ''
    const lowerMessage = message.toLowerCase()
    const data = recordOf(object.data)
    const members = data ? recordOf(data.members) : undefined
    const ticket = members ? nonEmptyStringOf(members.service_ticket) : undefined
    if (ticket && status === 2_000_000) {
      return { state: 'authorized', serviceTicket: ticket }
    }
    if (status === 2_000_000 && lowerMessage === 'ok') {
      return { state: 'waiting' }
    }
    if (status === 5_004_001) {
      return { state: 'waiting' }
    }
    const failureWords = [
      'expired',
      'timeout',
      'failed',
      'error',
      'invalid',
      'cancel',
      '过期',
      '超时',
      '失败',
      '取消',
      '失效'
    ]
    if (
      status === 5_004_002 ||
      status === 5_004_003 ||
      status === 5_004_004 ||
      failureWords.some((word) => lowerMessage.includes(word))
    ) {
      const text =
        message === ''
          ? '二维码已过期或登录已取消，请刷新二维码后重试'
          : `夸克扫码登录失败：${message}`
      return { state: 'expired', message: text }
    }
    return { state: 'waiting' }
  }

  async exchange(serviceTicket: string): Promise<QuarkCredentials> {
    const ticket = serviceTicket.trim()
    if (ticket === '') {
      throw new QuarkAuthError('invalidResponse', '登录服务票据为空')
    }
    const url = buildStrictQueryURL(QUARK_ACCOUNT_INFO_URL, [
      ['st', ticket],
      ['lw', 'scan']
    ])
    const ctoken = this.jar.cookieValue('ctoken', QUARK_ACCOUNT_INFO_URL) ?? ''
    const body = await this.send(
      this.makeRequest(url, {
        cookie: this.jar.cookieHeader(url),
        accept: 'application/json, text/plain, */*',
        ctoken
      }),
      '交换登录凭证',
      [ticket, ctoken]
    )
    // The JSON body contains account details; inspect only status/code and
    // never log, display or persist the body.
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8').decode(body)) as unknown
    } catch {
      parsed = undefined
    }
    const object = recordOf(parsed)
    if (object) {
      const success = object.success
      if (typeof success === 'boolean' && !success) {
        const code = nonEmptyStringOf(object.code) ?? ''
        if (code === 'AUTH_ERROR:50051') {
          throw new QuarkAuthError(
            'expiredOrCancelled',
            '夸克登录票据已失效，请刷新二维码'
          )
        }
        throw new QuarkAuthError('invalidResponse', '夸克拒绝签发登录凭证，请刷新二维码')
      }
      const status = intOf(object.status)
      if (status !== undefined && status !== 200 && status !== 2_000_000) {
        const message = redactSensitiveText(
          nonEmptyStringOf(object.message) ?? '登录交换失败',
          [ticket, ctoken]
        )
        throw new QuarkAuthError('apiError', `夸克登录交换失败：${message}`, {
          apiStatus: status
        })
      }
    }
    const auth = this.jar.authCookies(QUARK_ACCOUNT_INFO_URL)
    if (!auth.__puus) {
      if (!auth.__pus) {
        throw new QuarkAuthError(
          'invalidResponse',
          '扫码已确认，但夸克账号接口没有返回登录 Cookie，请重新扫码'
        )
      }
      await this.completeWebSession(auth)
    }
    const cookie = authHeader(auth)
    if (cookie === '') {
      throw new QuarkAuthError(
        'invalidResponse',
        '扫码已确认，但未获得夸克网盘会话凭证，请重新扫码'
      )
    }
    await this.validateSession(cookie, auth)
    const finalCookie = authHeader(auth)
    if (finalCookie === '') {
      throw new QuarkAuthError(
        'invalidResponse',
        '夸克会话校验后未获得有效凭证，请重新扫码'
      )
    }
    const credentials: QuarkCredentials = {
      cookie: finalCookie,
      savedAt: Math.floor(this.now() / 1000)
    }
    await this.saveCredentials(credentials)
    return credentials
  }

  private async completeWebSession(auth: Record<string, string>): Promise<void> {
    const steps: Array<{
      url: string
      query: Array<[string, string]>
      cookieURL: string
      userAgent: string
      referer: string
    }> = [
      {
        url: QUARK_DRIVE_CONFIG_URL,
        query: [
          ['pr', 'ucpro'],
          ['fr', 'pc']
        ],
        cookieURL: QUARK_DRIVE_CONFIG_URL,
        userAgent: QUARK_LIST_UA,
        referer: 'https://pan.quark.cn'
      },
      {
        url: QUARK_DRIVE_PC_LIST_URL,
        query: [
          ['pr', 'ucpro'],
          ['fr', 'pc'],
          ['uc_param_str', ''],
          ['pdir_fid', '0'],
          ['_page', '1'],
          ['_size', '50'],
          ['_fetch_total', '1']
        ],
        cookieURL: QUARK_DRIVE_PC_LIST_URL,
        userAgent: QUARK_BROWSER_UA,
        referer: 'https://pan.quark.cn/'
      }
    ]
    for (const step of steps) {
      const url = buildStrictQueryURL(step.url, step.query)
      const header = authHeader(auth)
      try {
        await this.send(
          this.makeRequest(url, {
            cookie: header,
            accept: 'application/json, text/plain, */*',
            userAgent: step.userAgent,
            referer: step.referer
          }),
          '补全夸克网盘登录会话'
        )
      } catch (error) {
        for (const [name, value] of Object.entries(this.jar.authCookies(step.cookieURL))) {
          if (value !== '') auth[name] = value
        }
        if (error instanceof QuarkAuthError && error.kind === 'httpStatus' && error.httpStatus === 401) {
          throw error
        }
        continue
      }
      for (const [name, value] of Object.entries(this.jar.authCookies(step.cookieURL))) {
        if (value !== '') auth[name] = value
      }
      if (auth.__puus) return
    }
    throw new QuarkAuthError(
      'invalidResponse',
      '扫码已确认，但夸克网盘接口没有补发完整登录凭证，请重新扫码'
    )
  }

  private async validateSession(
    cookie: string,
    auth: Record<string, string>
  ): Promise<void> {
    const url = buildStrictQueryURL(QUARK_DRIVE_LIST_URL, [
      ['pr', 'ucpro'],
      ['fr', 'pc'],
      ['uc_param_str', ''],
      ['pdir_fid', '0'],
      ['_page', '1'],
      ['_size', '100'],
      ['_fetch_total', '1'],
      ['fetch_all_file', '1'],
      ['fetch_risk_file_name', '1']
    ])
    const body = await this.send(
      this.makeRequest(url, {
        cookie,
        accept: 'application/json, text/plain, */*',
        userAgent: QUARK_LIST_UA,
        referer: 'https://pan.quark.cn'
      }),
      '校验夸克登录会话',
      [cookie]
    )
    const object = this.parseJSONObject(body, '夸克会话校验响应不是 JSON，请重新扫码')
    const status = intOf(object.status)
    const code = intOf(object.code)
    if (status === 401 || code === 31001) {
      throw new QuarkAuthError('notAuthenticated', '夸克登录会话无效，请重新扫码')
    }
    const data = recordOf(object.data)
    if (status !== 200 || code !== 0 || !data || !Array.isArray(data.list)) {
      const message = redactSensitiveText(nonEmptyStringOf(object.message) ?? '未知错误', [cookie])
      throw new QuarkAuthError('invalidResponse', `夸克会话校验失败：${message}，请重新扫码`)
    }
    for (const [name, value] of Object.entries(this.jar.authCookies(QUARK_DRIVE_LIST_URL))) {
      if (value !== '') auth[name] = value
    }
  }

  async authorize(
    qrToken: string,
    options: {
      pollIntervalMs?: number
      timeoutMs?: number
      sleep?: (ms: number) => Promise<void>
    } = {}
  ): Promise<QuarkCredentials> {
    const pollIntervalMs = options.pollIntervalMs ?? 2000
    const timeoutMs = options.timeoutMs ?? 300_000
    const sleep =
      options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const deadline = this.now() + timeoutMs
    for (;;) {
      if (this.now() >= deadline) {
        throw new QuarkAuthError(
          'expiredOrCancelled',
          '二维码登录超时，请刷新二维码后重试'
        )
      }
      const result = await this.pollQRCode(qrToken)
      if (result.state === 'waiting') {
        const remaining = deadline - this.now()
        if (remaining <= 0) {
          throw new QuarkAuthError(
            'expiredOrCancelled',
            '二维码登录超时，请刷新二维码后重试'
          )
        }
        await sleep(Math.min(pollIntervalMs, remaining))
        continue
      }
      if (result.state === 'expired') {
        throw new QuarkAuthError('expiredOrCancelled', result.message)
      }
      return this.exchange(result.serviceTicket)
    }
  }
}
