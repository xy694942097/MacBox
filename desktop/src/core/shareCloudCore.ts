/**
 * Shared Quark/UC protocol transport, ported from ShareCloudProtocolCore.swift.
 * Public token, directory and preview live here; provider clients own any
 * authenticated single-file playback and cleanup operations.
 */

import {
  HttpClient,
  HttpRequestInit,
  HttpResponse
} from './http'
import { CloudDriveProviderKind, isCloudDriveVideo } from './cloudDrive'
import { redactSensitiveText } from './redaction'
import {
  arrayOf,
  boolOf,
  intOf,
  nonEmptyStringOf,
  numberOf,
  recordOf,
  stringOf
} from './looseJson'

export function encodeRFC3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => {
    return `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  })
}

export function buildStrictQueryURL(baseURL: string, items: Array<[string, string]>): string {
  const url = new URL(baseURL)
  url.search = ''
  url.hash = ''
  const base = url.toString().replace(/\?$/, '')
  if (items.length === 0) return base
  const query = items
    .map(([key, value]) => `${encodeRFC3986(key)}=${encodeRFC3986(value)}`)
    .join('&')
  return `${base}?${query}`
}

export type ShareCloudCoreErrorKind =
  | 'network'
  | 'httpStatus'
  | 'notAuthenticated'
  | 'rateLimited'
  | 'invalidResponse'
  | 'apiError'
  | 'emptyShare'

export class ShareCloudCoreError extends Error {
  readonly kind: ShareCloudCoreErrorKind
  readonly httpStatus?: number
  readonly apiStatus?: number
  readonly code?: number

  constructor(
    kind: ShareCloudCoreErrorKind,
    message: string,
    meta: { httpStatus?: number; apiStatus?: number; code?: number } = {}
  ) {
    super(message)
    this.name = 'ShareCloudCoreError'
    this.kind = kind
    if (meta.httpStatus !== undefined) this.httpStatus = meta.httpStatus
    if (meta.apiStatus !== undefined) this.apiStatus = meta.apiStatus
    if (meta.code !== undefined) this.code = meta.code
  }
}

export interface ShareCloudProtocolConfig {
  provider: CloudDriveProviderKind
  shortProviderName: string
  baseURL: string
  userAgent: string
  origin: string
  referer: string
  pageSize: number
  sort: string
  supportVisitLimitPrivateShare: boolean
  timeoutMs: number
  defaultQuery: () => Record<string, string>
}

export const SHARE_CLOUD_USER_AGENT_QUARK =
  'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.71 Safari/537.36 Core/1.94.225.400 QQBrowser/12.2.5544.400'

export const SHARE_CLOUD_USER_AGENT_UC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'

export const QUARK_PROTOCOL_CONFIG: ShareCloudProtocolConfig = {
  provider: 'quark',
  shortProviderName: '夸克',
  baseURL: 'https://drive.quark.cn/1/clouddrive',
  userAgent: SHARE_CLOUD_USER_AGENT_QUARK,
  origin: 'https://pan.quark.cn',
  referer: 'https://pan.quark.cn/',
  pageSize: 100,
  sort: 'file_type:asc,file_name:asc',
  supportVisitLimitPrivateShare: true,
  timeoutMs: 25_000,
  defaultQuery: () => ({
    pr: 'ucpro',
    fr: 'pc',
    uc_param_str: '',
    __t: String(Date.now()),
    __dt: '1000'
  })
}

export const UC_PROTOCOL_CONFIG: ShareCloudProtocolConfig = {
  provider: 'uc',
  shortProviderName: 'UC网盘',
  baseURL: 'https://pc-api.uc.cn/1/clouddrive',
  userAgent: SHARE_CLOUD_USER_AGENT_UC,
  origin: 'https://drive.uc.cn',
  referer: 'https://drive.uc.cn/',
  pageSize: 50,
  sort: 'file_type:asc,file_name:asc',
  supportVisitLimitPrivateShare: false,
  timeoutMs: 25_000,
  defaultQuery: () => ({
    pr: 'UCBrowser',
    fr: 'pc'
  })
}

export interface ShareCloudToken {
  stoken: string
  title: string
  shareID: string
}

export interface ShareCloudFileRecord {
  fid: string
  fileName: string
  isDirectory: boolean
  size: number
  formatType: string
  parentFID: string
  relativePath: string
  shareFidToken: string
  category?: number
  isVideo: boolean
}

export interface ShareCloudListingResult {
  token: ShareCloudToken
  files: ShareCloudFileRecord[]
  skippedDirectoryCount: number
}

export interface ShareCloudPreview {
  url: URL
  format: string
  resolution?: string
  width?: number
  height?: number
  duration?: number
  size?: number
  codec?: string
  right?: string
  transcodingStatus?: string
}

interface ShareCloudRequestOptions {
  method?: 'GET' | 'POST'
  extraQuery?: Record<string, string>
  headers?: Record<string, string>
  body?: unknown
  sessionCookie?: string
}

export function naturalCompare(left: string, right: string): number {
  return left.localeCompare(right, 'zh-CN', { numeric: true, sensitivity: 'base' })
}

export class ShareCloudProtocolCore {
  readonly config: ShareCloudProtocolConfig
  readonly httpClient: HttpClient

  constructor(config: ShareCloudProtocolConfig, httpClient: HttpClient) {
    this.config = config
    this.httpClient = httpClient
  }

  makeRequest(path: string, options: ShareCloudRequestOptions = {}): HttpRequestInit {
    const query: Record<string, string> = {
      ...this.config.defaultQuery(),
      ...(options.extraQuery ?? {})
    }
    const items = Object.keys(query)
      .sort()
      .map((key) => [key, query[key]] as [string, string])
    const base = `${this.config.baseURL.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
    const url = buildStrictQueryURL(base, items)
    const headers: Record<string, string> = {
      'User-Agent': this.config.userAgent,
      Origin: this.config.origin,
      Referer: this.config.referer,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9'
    }
    const cookie = options.sessionCookie
    if (cookie !== undefined && cookie !== '') {
      headers.Cookie = cookie
    }
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      headers[key] = value
    }
    const request: HttpRequestInit = {
      url,
      method: options.method ?? 'GET',
      headers,
      timeoutMs: this.config.timeoutMs
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/json'
      request.body = JSON.stringify(options.body)
    }
    return request
  }

  async requestJSON(
    path: string,
    options: ShareCloudRequestOptions = {},
    secrets: Array<string | undefined | null> = []
  ): Promise<Record<string, unknown>> {
    return this.sendJSON(this.makeRequest(path, options), secrets)
  }

  private async sendJSON(
    request: HttpRequestInit,
    secrets: Array<string | undefined | null> = []
  ): Promise<Record<string, unknown>> {
    let response: HttpResponse
    try {
      response = await this.httpClient.send(request)
    } catch (error) {
      if (error instanceof ShareCloudCoreError) throw error
      const detail = error instanceof Error ? error.message : String(error)
      throw new ShareCloudCoreError('network', redactSensitiveText(detail, secrets))
    }

    let parsed: unknown
    try {
      const text = new TextDecoder('utf-8').decode(response.body)
      parsed = JSON.parse(text) as unknown
    } catch {
      parsed = undefined
    }
    const object = recordOf(parsed)
    const httpStatus = response.status
    const apiStatus = intOf(object?.status)
    const code = intOf(object?.code)
    const rawMessage = stringOf(object?.message) ?? stringOf(object?.msg)
    const message = rawMessage !== undefined ? redactSensitiveText(rawMessage, secrets) : undefined
    const hasSignal = apiStatus !== undefined || code !== undefined || message !== undefined

    if (httpStatus === 401 || httpStatus === 403 || apiStatus === 401 || apiStatus === 403) {
      throw new ShareCloudCoreError('notAuthenticated', '需要登录或当前分享不可公开访问', { httpStatus })
    }
    if (
      httpStatus === 429 ||
      apiStatus === 429 ||
      (message?.toLowerCase().includes('too many requests') ?? false)
    ) {
      throw new ShareCloudCoreError('rateLimited', '请求过于频繁，请稍后重试', { httpStatus })
    }
    const okHTTP = httpStatus >= 200 && httpStatus < 300
    const okAPI = (apiStatus === undefined || apiStatus === 200) && (code === undefined || code === 0)
    if (!okHTTP || !okAPI) {
      if (object && (hasSignal || Object.keys(object).length > 0)) {
        throw new ShareCloudCoreError('apiError', message ?? '未知错误', {
          httpStatus,
          apiStatus,
          code
        })
      }
      throw new ShareCloudCoreError('httpStatus', `HTTP ${httpStatus}`, { httpStatus })
    }
    if (!object) {
      throw new ShareCloudCoreError(
        'invalidResponse',
        `响应不是有效的 JSON 对象（HTTP ${httpStatus}）`
      )
    }
    return object
  }

  async getShareToken(shareID: string, passcode = ''): Promise<ShareCloudToken> {
    const body: Record<string, unknown> = {
      pwd_id: shareID,
      passcode
    }
    if (this.config.supportVisitLimitPrivateShare) {
      body.support_visit_limit_private_share = true
    }
    const request = this.makeRequest('share/sharepage/token', { method: 'POST', body })
    const object = await this.sendJSON(request, [passcode])
    const data = recordOf(object.data)
    const stoken = nonEmptyStringOf(data?.stoken)
    if (!stoken) {
      throw new ShareCloudCoreError('invalidResponse', '分享 token 响应缺少 data.stoken')
    }
    const rawTitle = stringOf(data?.title)?.trim() ?? ''
    return {
      stoken,
      title: rawTitle === '' ? shareID : rawTitle,
      shareID
    }
  }

  async shareDetailPage(
    shareID: string,
    stoken: string,
    pdirFID: string,
    page: number
  ): Promise<{ items: ShareCloudFileRecord[]; total?: number }> {
    const extraQuery: Record<string, string> = {
      pwd_id: shareID,
      stoken,
      pdir_fid: pdirFID,
      force: '0',
      _page: String(page),
      _size: String(this.config.pageSize),
      _fetch_banner: '1',
      _fetch_share: '1',
      _fetch_total: '1',
      _sort: this.config.sort
    }
    const request = this.makeRequest('share/sharepage/detail', { extraQuery })
    const object = await this.sendJSON(request, [stoken])
    const data = recordOf(object.data)
    if (!data) return { items: [] }
    const rawList = arrayOf(data.list) ?? []
    const files: ShareCloudFileRecord[] = []
    for (const rawItem of rawList) {
      const item = recordOf(rawItem)
      if (!item) continue
      const fid = nonEmptyStringOf(item.fid)
      if (!fid) continue
      const fileName = stringOf(item.file_name) ?? '未命名'
      const isDirectory = boolOf(item.dir) ?? false
      const size = numberOf(item.size) ?? 0
      const formatType = stringOf(item.format_type) ?? ''
      const shareFidToken = stringOf(item.share_fid_token) ?? ''
      const category = intOf(item.category)
      files.push({
        fid,
        fileName,
        isDirectory,
        size,
        formatType,
        parentFID: pdirFID,
        relativePath: fileName,
        shareFidToken,
        category,
        isVideo: isCloudDriveVideo(fileName, formatType, category)
      })
    }
    const metadata = recordOf(object.metadata)
    const dataMetadata = recordOf(data.metadata)
    const total = intOf(metadata?._total) ?? intOf(dataMetadata?._total) ?? intOf(data.total)
    return { items: files, total }
  }

  async listShareFiles(
    shareID: string,
    passcode = '',
    options: {
      maxDepth?: number
      maxFolders?: number
      maxFiles?: number
      maxPagesPerFolder?: number
    } = {}
  ): Promise<ShareCloudListingResult> {
    const maxDepth = options.maxDepth ?? 6
    const maxFolders = options.maxFolders ?? 60
    const maxFiles = options.maxFiles ?? 1600
    const maxPagesPerFolder = options.maxPagesPerFolder ?? 20
    const token = await this.getShareToken(shareID, passcode)
    const all: ShareCloudFileRecord[] = []
    let skippedDirs = 0
    const visitedDirs = new Set<string>()
    let folderCount = 0

    const visit = async (fid: string, prefix: string, depth: number): Promise<void> => {
      if (depth > maxDepth) {
        skippedDirs += 1
        return
      }
      if (visitedDirs.has(fid)) return
      visitedDirs.add(fid)
      let page = 1
      for (;;) {
        const result = await this.shareDetailPage(shareID, token.stoken, fid, page)
        for (const item of result.items) {
          const path = prefix === '' ? item.fileName : `${prefix}/${item.fileName}`
          const normalized: ShareCloudFileRecord = {
            ...item,
            parentFID: fid,
            relativePath: path
          }
          if (item.isDirectory) {
            folderCount += 1
            if (folderCount <= maxFolders && all.length <= maxFiles) {
              await visit(item.fid, path, depth + 1)
            } else {
              skippedDirs += 1
            }
          } else if (normalized.isVideo) {
            all.push(normalized)
          }
        }
        if (
          result.total !== undefined &&
          page * this.config.pageSize < result.total &&
          page < maxPagesPerFolder
        ) {
          page += 1
        } else {
          break
        }
      }
    }

    await visit('0', '', 0)
    const sorted = all.sort((lhs, rhs) => {
      const byName = naturalCompare(lhs.fileName, rhs.fileName)
      if (byName !== 0) return byName
      return naturalCompare(lhs.relativePath, rhs.relativePath)
    })
    if (sorted.length === 0) {
      throw new ShareCloudCoreError(
        'emptyShare',
        `该${this.config.shortProviderName}分享中没有可识别的视频文件（可能为空、失效或无播放权限）`
      )
    }
    return { token, files: sorted, skippedDirectoryCount: skippedDirs }
  }

  async freshShareFile(
    shareID: string,
    stoken: string,
    fid: string,
    pdirFID?: string,
    maxPages = 20
  ): Promise<ShareCloudFileRecord> {
    const parent = pdirFID !== undefined && pdirFID !== '' ? pdirFID : '0'
    let page = 1
    for (;;) {
      const result = await this.shareDetailPage(shareID, stoken, parent, page)
      const match = result.items.find((item) => item.fid === fid)
      if (match) return match
      if (result.total !== undefined && page * this.config.pageSize < result.total && page < maxPages) {
        page += 1
      } else {
        break
      }
    }
    throw new ShareCloudCoreError('invalidResponse', '当前分享目录中未找到目标文件，分享可能已变更')
  }

  async freshShareFileToken(
    shareID: string,
    stoken: string,
    fid: string,
    pdirFID?: string,
    maxPages = 20
  ): Promise<string> {
    const match = await this.freshShareFile(shareID, stoken, fid, pdirFID, maxPages)
    if (match.shareFidToken === '') {
      throw new ShareCloudCoreError('invalidResponse', '该分享文件缺少访问令牌')
    }
    return match.shareFidToken
  }

  async videoPreview(input: {
    shareID: string
    stoken: string
    fid: string
    fidToken: string
    pdirFID?: string
    passcode?: string
    sessionCookie?: string
    headers?: Record<string, string>
  }): Promise<ShareCloudPreview> {
    const extraQuery: Record<string, string> = {
      pwd_id: input.shareID,
      stoken: input.stoken,
      fid: input.fid,
      fid_token: input.fidToken
    }
    if (input.pdirFID !== undefined && input.pdirFID !== '') {
      extraQuery.pdir_fid = input.pdirFID
    }
    if (input.passcode !== undefined && input.passcode !== '') {
      extraQuery.passcode = input.passcode
    }
    const request = this.makeRequest('share/sharepage/video_preview', {
      extraQuery,
      headers: input.headers,
      sessionCookie: input.sessionCookie
    })
    const object = await this.sendJSON(request, [
      input.stoken,
      input.fidToken,
      input.passcode,
      input.sessionCookie
    ])
    const data = recordOf(object.data)
    if (!data) {
      throw new ShareCloudCoreError('invalidResponse', '视频预览响应缺少 data')
    }
    if (boolOf(data.accessable) === false) {
      throw new ShareCloudCoreError('apiError', '该分享视频当前不可访问或需要登录', {
        httpStatus: 200,
        apiStatus: 200
      })
    }
    const playInfo = recordOf(data.play_info) ?? {}
    const urlString = stringOf(playInfo.url) ?? ''
    let url: URL | undefined
    try {
      const parsed = new URL(urlString)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        url = parsed
      }
    } catch {
      url = undefined
    }
    if (!url) {
      const reason = stringOf(data.right) ?? stringOf(data.trans_status) ?? '未返回播放地址'
      throw new ShareCloudCoreError('apiError', `没有可用的播放地址（${reason}）`, {
        httpStatus: 200,
        apiStatus: 200
      })
    }
    const resolution =
      stringOf(playInfo.resoultion) ?? stringOf(playInfo.resolution) ?? undefined
    const preview: ShareCloudPreview = {
      url,
      format: stringOf(playInfo.format) ?? ''
    }
    if (resolution !== undefined && resolution !== '') preview.resolution = resolution
    const width = intOf(playInfo.width)
    if (width !== undefined) preview.width = width
    const height = intOf(playInfo.height)
    if (height !== undefined) preview.height = height
    const duration = numberOf(playInfo.duration)
    if (duration !== undefined) preview.duration = duration
    const size = numberOf(playInfo.size)
    if (size !== undefined) preview.size = size
    const codec = stringOf(playInfo.codec)
    if (codec !== undefined) preview.codec = codec
    const right = stringOf(data.right)
    if (right !== undefined) preview.right = right
    const transcodingStatus = stringOf(data.trans_status)
    if (transcodingStatus !== undefined) preview.transcodingStatus = transcodingStatus
    return preview
  }
}
