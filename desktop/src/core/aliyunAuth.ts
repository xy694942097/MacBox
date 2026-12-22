/**
 * Aliyun Drive official consumer web QR login.
 *
 * This follows the first-party passport flow configured by alipan.com itself:
 *   GET  passport.alipan.com/mini_login.htm (session + CSRF form)
 *   GET  /newlogin/qrcode/generate.do       (official QR content + poll key)
 *   POST /newlogin/qrcode/query.do          (SCANED/CONFIRMED/EXPIRED/CANCELED)
 *   POST api.alipan.com/v2/user/get         (read-only identity validation)
 *   POST api.alipan.com/adrive/v3/file/list (read-only, at most one root item)
 *
 * No third-party client_id, secret, token or cookie is used. QR credentials stay
 * in main and are persisted only through the injected safeStorage-backed store.
 * No share transfer, save, upload, write or delete operation exists here.
 */

import { CredentialStore, CREDENTIAL_KEYS } from './credentialStore'
import { HttpClient, HttpRequestInit, HttpResponse, createFetchHttpClient } from './http'
import { nonEmptyStringOf, recordOf } from './looseJson'
import { redactSensitiveText } from './redaction'
import { buildStrictQueryURL } from './shareCloudCore'

const PASSPORT_ORIGIN = 'https://passport.alipan.com'
const MINI_LOGIN_URL = `${PASSPORT_ORIGIN}/mini_login.htm?lang=zh_cn&appName=aliyun_drive&appEntrance=web_default&styleType=auto&notLoadSsoView=false&notKeepLogin=false&isMobile=false&hidePhoneCode=true`
const GENERATE_QR_URL = `${PASSPORT_ORIGIN}/newlogin/qrcode/generate.do?appName=aliyun_drive&fromSite=52`
const QUERY_QR_URL = `${PASSPORT_ORIGIN}/newlogin/qrcode/query.do?appName=aliyun_drive&fromSite=52`
const USER_GET_URL = 'https://api.alipan.com/v2/user/get'
const TOKEN_REFRESH_URL = 'https://api.alipan.com/v2/account/token'
const OWN_FILE_LIST_URL = 'https://api.alipan.com/adrive/v3/file/list'
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'

export type AliyunAuthErrorKind = 'network' | 'httpStatus' | 'invalidResponse' | 'apiError' | 'expiredOrCancelled' | 'notAuthenticated'

export class AliyunAuthError extends Error {
  readonly kind: AliyunAuthErrorKind
  readonly httpStatus?: number

  constructor(kind: AliyunAuthErrorKind, message: string, httpStatus?: number) {
    super(message)
    this.name = 'AliyunAuthError'
    this.kind = kind
    if (httpStatus !== undefined) this.httpStatus = httpStatus
  }
}

export interface AliyunCredentials {
  accessToken: string
  refreshToken: string
  defaultDriveID?: string
  expireTime?: string
  savedAt: number
}

export interface AliyunQRSession {
  /** Kept in main only; contains transient CSRF and QR polling material. */
  form: Record<string, string>
  token: string
  csrfKey: string
  loginURL: string
  createdAt: number
}

export type AliyunQRPollResult =
  | { state: 'waiting' }
  | { state: 'scanned' }
  | { state: 'authorized'; credentials: AliyunCredentials; rootEntryCount: number }
  | { state: 'expired'; message: string }

export interface AliyunAuthServiceOptions {
  httpClient?: HttpClient
  credentialStore: CredentialStore
  now?: () => number
}

function headerOf(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())
  return entry?.[1]
}

function splitSetCookies(raw: string): string[] {
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (lines.length > 1) return lines
  return raw.split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/).map((line) => line.trim()).filter(Boolean)
}

/** Session-only jar used exclusively on passport.alipan.com. */
class AliyunPassportCookieJar {
  private readonly cookies = new Map<string, string>()

  clear(): void {
    this.cookies.clear()
  }

  ingest(headers: Record<string, string> | undefined): void {
    const raw = headerOf(headers, 'set-cookie')
    if (!raw) return
    for (const line of splitSetCookies(raw)) {
      const pair = line.split(';', 1)[0]?.trim() ?? ''
      const equals = pair.indexOf('=')
      if (equals <= 0) continue
      const name = pair.slice(0, equals).trim()
      const value = pair.slice(equals + 1).trim()
      if (!name) continue
      if (value) this.cookies.set(name, value)
      else this.cookies.delete(name)
    }
  }

  cookieHeader(): string {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
  }
}

function stringField(object: Record<string, unknown>, key: string): string {
  return nonEmptyStringOf(object[key]) ?? ''
}

function decodeBizExt(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const candidates = [trimmed]
  try {
    const binary = atob(trimmed)
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
    candidates.push(new TextDecoder('gbk').decode(bytes))
  } catch {
    // The official frame normally returns JSON; base64/GBK is its legacy form.
  }
  for (const candidate of candidates) {
    try {
      const object = recordOf(JSON.parse(candidate) as unknown)
      if (object) return object
    } catch {
      // Try the next official representation without exposing the payload.
    }
  }
  return undefined
}

export class AliyunAuthService {
  private readonly httpClient: HttpClient
  private readonly credentialStore: CredentialStore
  private readonly now: () => number
  private readonly jar = new AliyunPassportCookieJar()

  constructor(options: AliyunAuthServiceOptions) {
    this.httpClient = options.httpClient ?? createFetchHttpClient()
    this.credentialStore = options.credentialStore
    this.now = options.now ?? (() => Date.now())
  }

  async loadStoredCredentials(): Promise<AliyunCredentials | undefined> {
    const raw = await this.credentialStore.load(CREDENTIAL_KEYS.aliyunSession)
    if (!raw) return undefined
    try {
      const object = recordOf(JSON.parse(raw) as unknown)
      const accessToken = object ? nonEmptyStringOf(object.accessToken) : undefined
      const refreshToken = object ? nonEmptyStringOf(object.refreshToken) : undefined
      if (!object || !accessToken || !refreshToken) return undefined
      const result: AliyunCredentials = {
        accessToken,
        refreshToken,
        savedAt: typeof object.savedAt === 'number' ? object.savedAt : Math.floor(this.now() / 1000)
      }
      const drive = nonEmptyStringOf(object.defaultDriveID)
      const expires = nonEmptyStringOf(object.expireTime)
      if (drive) result.defaultDriveID = drive
      if (expires) result.expireTime = expires
      return result
    } catch {
      return undefined
    }
  }

  async clearStoredCredentials(): Promise<void> {
    await this.credentialStore.remove(CREDENTIAL_KEYS.aliyunSession)
  }

  /** Refresh an expired consumer session before playback without involving the renderer. */
  async loadValidCredentials(): Promise<AliyunCredentials | undefined> {
    const credentials = await this.loadStoredCredentials()
    if (!credentials) return undefined
    const expiresAt = credentials.expireTime ? Date.parse(credentials.expireTime) : Number.NaN
    if (Number.isFinite(expiresAt) && expiresAt > this.now() + 60_000) return credentials
    return this.refreshCredentials(credentials)
  }

  private async refreshCredentials(credentials: AliyunCredentials): Promise<AliyunCredentials> {
    const request: HttpRequestInit = {
      url: TOKEN_REFRESH_URL,
      method: 'POST',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json;charset=UTF-8',
        Origin: 'https://www.alipan.com',
        Referer: 'https://www.alipan.com/',
        'User-Agent': BROWSER_UA
      },
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: credentials.refreshToken }),
      timeoutMs: 25_000
    }
    let response: HttpResponse
    try {
      response = await this.httpClient.send(request)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new AliyunAuthError('network', redactSensitiveText(`阿里云盘会话刷新失败：${detail}`, [credentials.refreshToken]))
    }
    const object = this.parseJSON(response.body, '阿里云盘会话刷新', [credentials.refreshToken])
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw new AliyunAuthError('notAuthenticated', '阿里云盘登录会话已失效，请重新扫码', response.status)
    }
    if (response.status < 200 || response.status >= 300) {
      throw new AliyunAuthError('httpStatus', `阿里云盘会话刷新返回 HTTP ${response.status}`, response.status)
    }
    const accessToken = nonEmptyStringOf(object.access_token) ?? nonEmptyStringOf(object.accessToken)
    const refreshToken = nonEmptyStringOf(object.refresh_token) ?? nonEmptyStringOf(object.refreshToken)
    if (!accessToken || !refreshToken) {
      throw new AliyunAuthError('invalidResponse', '阿里云盘会话刷新未返回完整登录令牌')
    }
    const next: AliyunCredentials = {
      accessToken,
      refreshToken,
      savedAt: Math.floor(this.now() / 1000)
    }
    const drive = nonEmptyStringOf(object.default_drive_id) ?? credentials.defaultDriveID
    const expires = nonEmptyStringOf(object.expire_time) ?? nonEmptyStringOf(object.expireTime)
    if (drive) next.defaultDriveID = drive
    if (expires) next.expireTime = expires
    try {
      await this.validateSession(next)
      await this.saveCredentials(next)
      return next
    } catch (error) {
      if (error instanceof AliyunAuthError) {
        throw new AliyunAuthError(error.kind, redactSensitiveText(error.message, [accessToken, refreshToken]), error.httpStatus)
      }
      throw error
    }
  }

  private async saveCredentials(credentials: AliyunCredentials): Promise<void> {
    await this.credentialStore.save(CREDENTIAL_KEYS.aliyunSession, JSON.stringify({ version: 1, ...credentials }))
  }

  private passportRequest(url: string, method: 'GET' | 'POST', body?: string): HttpRequestInit {
    const headers: Record<string, string> = {
      Accept: method === 'GET' && url === MINI_LOGIN_URL ? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' : 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'User-Agent': BROWSER_UA,
      Origin: PASSPORT_ORIGIN,
      Referer: MINI_LOGIN_URL,
      'Cache-Control': 'no-cache'
    }
    const cookie = this.jar.cookieHeader()
    if (cookie) headers.Cookie = cookie
    if (body !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    return { url, method, headers, body, timeoutMs: 25_000, redirect: 'manual' }
  }

  private async sendPassport(request: HttpRequestInit, context: string, secrets: Array<string | undefined> = []): Promise<HttpResponse> {
    let response: HttpResponse
    try {
      response = await this.httpClient.send(request)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new AliyunAuthError('network', redactSensitiveText(`阿里云盘请求失败：${context}：${detail}`, secrets))
    }
    this.jar.ingest(response.headers)
    if (response.status < 200 || response.status >= 300) {
      throw new AliyunAuthError('httpStatus', `阿里云盘登录服务返回 HTTP ${response.status}（${context}）`, response.status)
    }
    return response
  }

  private parseJSON(body: Uint8Array, context: string, secrets: Array<string | undefined> = []): Record<string, unknown> {
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8').decode(body)) as unknown
    } catch {
      throw new AliyunAuthError('invalidResponse', `${context}响应不是 JSON`)
    }
    const object = recordOf(parsed)
    if (!object) throw new AliyunAuthError('invalidResponse', `${context}响应格式无效`)
    const hasError = object.hasError
    if (hasError === true) {
      const content = recordOf(object.content)
      const data = content ? recordOf(content.data) : undefined
      const message = data ? nonEmptyStringOf(data.titleMsg) : undefined
      throw new AliyunAuthError('apiError', redactSensitiveText(`阿里云盘登录接口返回错误：${message ?? '请刷新二维码后重试'}`, secrets))
    }
    return object
  }

  private responseData(object: Record<string, unknown>, context: string): Record<string, unknown> {
    const content = recordOf(object.content)
    const data = content ? recordOf(content.data) : undefined
    if (!data) throw new AliyunAuthError('invalidResponse', `${context}响应缺少登录数据`)
    return data
  }

  private extractLoginForm(html: string): Record<string, string> {
    const match = html.match(/window\.viewData\s*=\s*(\{.*?\});\s*(?:\r?\n|<\/script>)/s)
    const viewData = match ? recordOf(JSON.parse(match[1]) as unknown) : undefined
    const form = viewData ? recordOf(viewData.loginFormData) : undefined
    if (!form) throw new AliyunAuthError('invalidResponse', '阿里云盘官方登录页未返回有效的扫码表单')
    const result: Record<string, string> = {}
    for (const key of ['appName', 'appEntrance', '_csrf_token', 'umidToken', 'hsiz', 'bizParams', 'mainPage', 'isMobile', 'lang', 'returnUrl', 'fromSite']) {
      const value = form[key]
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') result[key] = String(value)
    }
    if (!result._csrf_token || result.appName !== 'aliyun_drive') {
      throw new AliyunAuthError('invalidResponse', '阿里云盘官方登录页缺少必要的扫码安全参数')
    }
    return result
  }

  async createQRCode(): Promise<AliyunQRSession> {
    this.jar.clear()
    const page = await this.sendPassport(this.passportRequest(MINI_LOGIN_URL, 'GET'), '打开官方登录页')
    const html = new TextDecoder('utf-8').decode(page.body)
    let form: Record<string, string>
    try {
      form = this.extractLoginForm(html)
    } catch (error) {
      if (error instanceof AliyunAuthError) throw error
      throw new AliyunAuthError('invalidResponse', '阿里云盘官方登录页格式无法解析')
    }
    const secrets = [form._csrf_token, form.umidToken, form.hsiz]
    const url = buildStrictQueryURL(GENERATE_QR_URL, Object.entries(form))
    const response = await this.sendPassport(this.passportRequest(url, 'GET'), '获取官方二维码', secrets)
    const data = this.responseData(this.parseJSON(response.body, '阿里云盘二维码', secrets), '阿里云盘二维码')
    const loginURL = nonEmptyStringOf(data.codeContent)
    const token = nonEmptyStringOf(data.t)
    const csrfKey = nonEmptyStringOf(data.ck)
    if (!loginURL || !token || !csrfKey) {
      throw new AliyunAuthError('invalidResponse', '阿里云盘二维码接口未返回完整扫码信息')
    }
    let parsed: URL
    try {
      parsed = new URL(loginURL)
    } catch {
      throw new AliyunAuthError('invalidResponse', '阿里云盘二维码内容不是有效地址')
    }
    if (parsed.protocol !== 'https:') throw new AliyunAuthError('invalidResponse', '阿里云盘二维码未使用 HTTPS')
    return { form, token, csrfKey, loginURL, createdAt: this.now() }
  }

  private confirmedCredentials(data: Record<string, unknown>): { credentials: AliyunCredentials; secrets: string[] } {
    const direct = recordOf(data.pds_login_result)
    const rawBizExt = typeof data.bizExt === 'string' ? data.bizExt : ''
    const bizExt = rawBizExt ? decodeBizExt(rawBizExt) : recordOf(data.bizExt)
    const result = direct ?? (bizExt ? recordOf(bizExt.pds_login_result) : undefined)
    if (!result) throw new AliyunAuthError('invalidResponse', '扫码已确认，但阿里云盘未返回消费者登录会话')
    const accessToken = nonEmptyStringOf(result.accessToken)
    const refreshToken = nonEmptyStringOf(result.refreshToken)
    if (!accessToken || !refreshToken) {
      throw new AliyunAuthError('invalidResponse', '扫码已确认，但阿里云盘未返回完整登录令牌')
    }
    const credentials: AliyunCredentials = {
      accessToken,
      refreshToken,
      savedAt: Math.floor(this.now() / 1000)
    }
    const drive = nonEmptyStringOf(result.defaultDriveId)
    const expires = nonEmptyStringOf(result.expireTime)
    if (drive) credentials.defaultDriveID = drive
    if (expires) credentials.expireTime = expires
    return { credentials, secrets: [accessToken, refreshToken, rawBizExt, stringField(data, 'st')].filter(Boolean) }
  }

  private async apiRequest(url: string, body: Record<string, unknown>, accessToken: string, context: string): Promise<Record<string, unknown>> {
    const request: HttpRequestInit = {
      url,
      method: 'POST',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json;charset=UTF-8',
        Authorization: `Bearer ${accessToken}`,
        Origin: 'https://www.alipan.com',
        Referer: 'https://www.alipan.com/',
        'User-Agent': BROWSER_UA,
        'X-Requested-With': 'XMLHttpRequest'
      },
      body: JSON.stringify(body),
      timeoutMs: 25_000
    }
    let response: HttpResponse
    try {
      response = await this.httpClient.send(request)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new AliyunAuthError('network', redactSensitiveText(`阿里云盘请求失败：${context}：${detail}`, [accessToken]))
    }
    const object = this.parseJSON(response.body, context, [accessToken])
    if (response.status === 401 || response.status === 403) {
      throw new AliyunAuthError('notAuthenticated', '阿里云盘登录会话无效，请重新扫码', response.status)
    }
    if (response.status < 200 || response.status >= 300) {
      const code = nonEmptyStringOf(object.code) ?? ''
      throw new AliyunAuthError('apiError', `阿里云盘${context}失败：HTTP ${response.status}${code ? `（${code}）` : ''}`, response.status)
    }
    return object
  }

  /** Read-only validation: identity plus at most one root entry; returns no PII. */
  async validateSession(credentials: AliyunCredentials): Promise<number> {
    const user = await this.apiRequest(USER_GET_URL, {}, credentials.accessToken, '只读身份校验')
    const driveID = nonEmptyStringOf(user.default_drive_id) ?? credentials.defaultDriveID
    if (!driveID) throw new AliyunAuthError('invalidResponse', '阿里云盘身份校验未返回默认网盘标识')
    credentials.defaultDriveID = driveID
    const listing = await this.apiRequest(OWN_FILE_LIST_URL, {
      drive_id: driveID,
      parent_file_id: 'root',
      limit: 1,
      all: false,
      fields: 'file_id',
      order_by: 'updated_at',
      order_direction: 'DESC'
    }, credentials.accessToken, '本人网盘只读列表校验')
    if (!Array.isArray(listing.items)) {
      throw new AliyunAuthError('invalidResponse', '阿里云盘本人网盘列表校验响应格式无效')
    }
    return listing.items.length
  }

  async pollQRCode(session: AliyunQRSession): Promise<AliyunQRPollResult> {
    const params = new URLSearchParams()
    params.set('t', session.token)
    params.set('ck', session.csrfKey)
    params.set('ua', '')
    for (const [key, value] of Object.entries(session.form)) params.set(key, value)
    params.set('navlanguage', 'zh-CN')
    params.set('navUserAgent', BROWSER_UA)
    params.set('navPlatform', 'MacIntel')
    params.set('isIframe', 'true')
    params.set('documentReferer', 'https://auth.alipan.com/')
    params.set('defaultView', 'qrcode')
    const secrets = [session.token, session.csrfKey, session.form._csrf_token, session.form.umidToken, session.form.hsiz]
    const response = await this.sendPassport(
      this.passportRequest(QUERY_QR_URL, 'POST', params.toString()),
      '查询扫码状态',
      secrets
    )
    const data = this.responseData(this.parseJSON(response.body, '阿里云盘扫码状态', secrets), '阿里云盘扫码状态')
    switch (nonEmptyStringOf(data.qrCodeStatus) ?? '') {
      case 'SCANED':
        return { state: 'scanned' }
      case 'CONFIRMED': {
        const { credentials, secrets: confirmedSecrets } = this.confirmedCredentials(data)
        try {
          const rootEntryCount = await this.validateSession(credentials)
          await this.saveCredentials(credentials)
          return { state: 'authorized', credentials, rootEntryCount }
        } catch (error) {
          const allSecrets = [...confirmedSecrets, credentials.accessToken, credentials.refreshToken]
          if (error instanceof Error) error.message = redactSensitiveText(error.message, allSecrets)
          throw error
        }
      }
      case 'EXPIRED':
        return { state: 'expired', message: '二维码已过期，请刷新二维码后重试' }
      case 'CANCELED':
        return { state: 'expired', message: '本次扫码登录已取消，请刷新二维码后重试' }
      case 'ERROR':
        return { state: 'expired', message: redactSensitiveText(nonEmptyStringOf(data.titleMsg) ?? '阿里云盘扫码登录失败，请刷新二维码', secrets) }
      default:
        return { state: 'waiting' }
    }
  }
}
