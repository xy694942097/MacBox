/**
 * Aliyun Drive public-share client, ported from AliyunClient.swift.
 * Public read-only share protocol:
 *   POST /v2/share_link/get_share_token
 *   POST /adrive/v3/file/list          (x-share-token)
 *   POST /adrive/v2/file/get_video_preview_play_info_by_share
 * Default requests only read public-share metadata and preview URLs. The sole
 * write path is an exact-file confirmed temporary copy, followed by ordinary
 * deletion of that newly created copy through a main-owned cleanup closure.
 */

import {
  CloudDrivePlaybackInfo,
  CloudDrivePlaybackOptions,
  CloudDriveProviderError,
  CloudDriveShareFile,
  CloudDriveShareListing,
  CloudDriveShareProvider,
  CloudDriveTemporaryCopy,
  CloudDriveTemporaryCopyCleanup,
  isCloudDriveVideo,
  makeCloudDriveQualityLabel
} from './cloudDrive'
import { HttpClient, HttpRequestInit, createFetchHttpClient } from './http'
import { redactSensitiveText } from './redaction'
import { naturalCompare } from './shareCloudCore'
import {
  arrayOf,
  intOf,
  looseStringOf,
  nonEmptyStringOf,
  numberOf,
  recordOf,
  stringOf
} from './looseJson'

const ALIYUN_API_BASE = 'https://api.alipan.com'
const ALIYUN_OPEN_API_BASE = 'https://openapi.alipan.com/adrive/v1.0'
const ALIYUN_OPEN_CLIENT_ID = 'b8c990e60b18446eb07f5dca30398e8a'
const ALIYUN_OPEN_REDIRECT_URI = 'https://alistgo.com/tool/aliyundrive/callback'
const ALIST_OPEN_CODE_URL = 'https://api.alistgo.com/alist/ali_open/code'
const ALIST_OPEN_TOKEN_URL = 'https://api.alistgo.com/alist/ali_open/token'
const ALIYUN_OPEN_SCOPE = 'user:base,file:all:read,file:all:write'
const ALIYUN_CANARY_HEADER = 'client=web,app=share,version=v2.3.1'
const ALIYUN_BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'

export interface AliyunShareToken {
  shareToken: string
  expiresIn?: number
  expireTime?: string
}

export interface AliyunShareFile {
  fileID: string
  driveID: string
  parentFileID?: string
  name: string
  type: string
  size?: number
  relativePath: string
}

export interface AliyunPlaybackPreview {
  url: URL
  templateID: string
  width?: number
  height?: number
  duration?: number
}

/** Main-only signal; IPC turns this into an opaque, display-only challenge. */
export class AliyunTransferConfirmationRequiredError extends Error {
  readonly shareID: string
  readonly file: CloudDriveShareFile

  constructor(shareID: string, file: CloudDriveShareFile) {
    super('阿里云盘原画需要你对这个确切文件进行一次性临时副本确认')
    this.name = 'AliyunTransferConfirmationRequiredError'
    this.shareID = shareID
    this.file = file
  }
}

/** Ephemeral, main-process-only Open OAuth session for one confirmed transfer. */
interface AliyunOpenSession {
  tokenType: string
  accessToken: string
  refreshToken: string
}

function isFolder(file: Pick<AliyunShareFile, 'type'>): boolean {
  return file.type.toLowerCase() === 'folder'
}

function templatePriority(raw: string): number {
  switch (raw.toUpperCase()) {
    case 'UHD':
    case '4K':
      return 6
    case 'QHD':
    case '2K':
      return 5
    case 'FHD':
    case '1080P':
      return 4
    case 'HD':
    case '720P':
      return 3
    case 'SD':
    case '480P':
      return 2
    case 'LD':
      return 1
    default:
      return 0
  }
}

function pathExtension(rawURL: string): string {
  try {
    const last = new URL(rawURL).pathname.split('/').pop() ?? ''
    const dot = last.lastIndexOf('.')
    return dot > 0 ? last.slice(dot + 1).toLowerCase() : ''
  } catch {
    return ''
  }
}

function mapAliyunApiError(
  code: string,
  message: string,
  httpStatus?: number,
  failureContext?: string
): CloudDriveProviderError {
  const lowered = message.toLowerCase()
  if (
    httpStatus === 429 ||
    code === 'TooManyRequests' ||
    code === 'BlockException' ||
    lowered.includes('toomanyrequests')
  ) {
    return new CloudDriveProviderError(
      'aliyun',
      'rateLimited',
      `${failureContext ? `${failureContext}：` : ''}阿里云盘请求过于频繁，请稍后重试`,
      { apiCode: code, httpStatus }
    )
  }
  switch (code) {
    case 'ShareLink.Cancelled':
      return new CloudDriveProviderError(
        'aliyun',
        'shareUnavailable',
        '阿里云盘分享已被分享者取消',
        { apiCode: code, httpStatus }
      )
    case 'ShareLink.Forbidden':
      return new CloudDriveProviderError(
        'aliyun',
        'shareUnavailable',
        '阿里云盘分享被禁止访问或已失效',
        { apiCode: code, httpStatus }
      )
    case 'NotFound.ShareLink':
      return new CloudDriveProviderError(
        'aliyun',
        'shareUnavailable',
        '阿里云盘分享不存在或已失效',
        { apiCode: code, httpStatus }
      )
    case 'ShareLinkTokenInvalid':
      return new CloudDriveProviderError(
        'aliyun',
        'apiError',
        '阿里云盘分享令牌已失效，请重试',
        { apiCode: code, httpStatus }
      )
    case 'SharePwdInvalid':
    case 'InvalidParameter.SharePwd':
    case 'ShareLink.PasswordError':
      return new CloudDriveProviderError(
        'aliyun',
        'apiError',
        '阿里云盘分享提取码错误',
        { apiCode: code, httpStatus }
      )
    default:
      if (lowered.includes('password') || lowered.includes('share_pwd')) {
        return new CloudDriveProviderError(
          'aliyun',
          'apiError',
          '阿里云盘分享提取码错误',
          { apiCode: code, httpStatus }
        )
      }
      return new CloudDriveProviderError(
        'aliyun',
        'apiError',
        `阿里云盘接口返回错误：${message === '' ? '未知错误' : message}（${code}）`,
        { apiCode: code, httpStatus }
      )
  }
}

export class AliyunClient implements CloudDriveShareProvider {
  readonly providerKind = 'aliyun' as const
  readonly httpClient: HttpClient

  constructor(
    httpClient: HttpClient = createFetchHttpClient(),
    private readonly wait: (milliseconds: number) => Promise<void> = (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds))
  ) {
    this.httpClient = httpClient
  }

  /** Bounded retries for transient read-only 429s; never retry copies or deletes. */
  private async readWithRateLimitRetry<T>(operation: () => Promise<T>): Promise<T> {
    const delays = [1500, 3000]
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await operation()
      } catch (error) {
        if (
          !(error instanceof CloudDriveProviderError) ||
          error.code !== 'rateLimited' ||
          attempt >= delays.length
        ) {
          throw error
        }
        await this.wait(delays[attempt])
      }
    }
  }

  private makeRequest(path: string, body: Record<string, unknown>, shareToken?: string, accessToken?: string): HttpRequestInit {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'User-Agent': ALIYUN_BROWSER_UA,
      Origin: 'https://www.alipan.com',
      Referer: 'https://www.alipan.com/',
      'X-Canary': ALIYUN_CANARY_HEADER
    }
    if (shareToken !== undefined && shareToken !== '') {
      headers['x-share-token'] = shareToken
    }
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`
    return {
      url: `${ALIYUN_API_BASE}/${path.replace(/^\/+/, '')}`,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      timeoutMs: 25_000
    }
  }

  private async sendJSON(
    request: HttpRequestInit,
    failureContext: string,
    secrets: Array<string | undefined | null> = [],
    allowCodeField = false
  ): Promise<Record<string, unknown>> {
    let response
    try {
      response = await this.httpClient.send(request)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new CloudDriveProviderError(
        'aliyun',
        'network',
        redactSensitiveText(`阿里云盘请求失败：${failureContext}：${detail}`, secrets)
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8').decode(response.body)) as unknown
    } catch {
      parsed = undefined
    }
    const object = recordOf(parsed)
    const code = object ? (looseStringOf(object.code) ?? '') : ''
    const rawMessage = object ? (stringOf(object.message) ?? '') : ''
    if (object && code !== '' && (!allowCodeField || response.status < 200 || response.status >= 300)) {
      throw mapAliyunApiError(
        code,
        redactSensitiveText(rawMessage, secrets),
        response.status,
        failureContext
      )
    }
    if (response.status === 429) {
      throw new CloudDriveProviderError(
        'aliyun',
        'rateLimited',
        `${failureContext}：阿里云盘请求过于频繁，请稍后重试`,
        { httpStatus: response.status }
      )
    }
    if (object && rawMessage.toLowerCase().includes('toomanyrequests')) {
      throw new CloudDriveProviderError(
        'aliyun',
        'rateLimited',
        `${failureContext}：阿里云盘请求过于频繁，请稍后重试`,
        { httpStatus: response.status }
      )
    }
    if (response.status < 200 || response.status >= 300) {
      throw new CloudDriveProviderError(
        'aliyun',
        'httpStatus',
        `${failureContext}：阿里云盘服务返回 HTTP ${response.status}`,
        { httpStatus: response.status }
      )
    }
    if (!object) {
      throw new CloudDriveProviderError(
        'aliyun',
        'invalidResponse',
        `${failureContext}响应不是 JSON`
      )
    }
    return object
  }

  async getShareToken(shareID: string, passcode = ''): Promise<AliyunShareToken> {
    const id = shareID.trim()
    if (id === '') {
      throw new CloudDriveProviderError(
        'aliyun',
        'invalidResponse',
        '阿里云盘分享链接缺少分享 ID'
      )
    }
    const body: Record<string, unknown> = { share_id: id }
    if (passcode !== '') body.share_pwd = passcode
    return this.readWithRateLimitRetry(async () => {
      const request = this.makeRequest('/v2/share_link/get_share_token', body)
      const object = await this.sendJSON(request, '获取阿里云盘分享令牌', [passcode])
      const token = nonEmptyStringOf(object.share_token)
      if (!token) {
        throw new CloudDriveProviderError(
          'aliyun',
          'invalidResponse',
          '分享令牌响应缺少 share_token'
        )
      }
      const result: AliyunShareToken = { shareToken: token }
      const expiresIn = intOf(object.expires_in)
      if (expiresIn !== undefined) result.expiresIn = expiresIn
      const expireTime = stringOf(object.expire_time)
      if (expireTime !== undefined) result.expireTime = expireTime
      return result
    })
  }

  async listShareFiles(
    shareID: string,
    shareToken: string,
    parentFileID = 'root',
    limit = 200,
    maxPages = 50
  ): Promise<AliyunShareFile[]> {
    if (shareID === '' || shareToken === '') {
      throw new CloudDriveProviderError(
        'aliyun',
        'invalidResponse',
        '缺少阿里云盘分享标识'
      )
    }
    const all: AliyunShareFile[] = []
    let marker = ''
    let page = 0
    for (;;) {
      page += 1
      const body: Record<string, unknown> = {
        share_id: shareID,
        parent_file_id: parentFileID,
        limit: Math.max(1, Math.min(limit, 200)),
        order_by: 'name',
        order_direction: 'ASC',
        marker,
        image_thumbnail_process: 'image/resize,w_160/format,jpeg',
        image_url_process: 'image/resize,w_1920/format,jpeg',
        video_thumbnail_process: 'video/snapshot,t_1000,f_jpg,ar_auto,w_300'
      }
      const request = this.makeRequest('/adrive/v3/file/list', body, shareToken)
      const object = await this.readWithRateLimitRetry(() =>
        this.sendJSON(request, '列出阿里云盘分享目录', [shareToken])
      )
      const items = arrayOf(object.items) ?? []
      for (const rawItem of items) {
        const item = recordOf(rawItem)
        if (!item) continue
        const fileID = nonEmptyStringOf(item.file_id)
        const name = stringOf(item.name)
        if (!fileID || name === undefined) continue
        const driveID = stringOf(item.drive_id) ?? ''
        const parent = stringOf(item.parent_file_id)
        const type = stringOf(item.type) ?? 'file'
        const size = numberOf(item.size)
        const file: AliyunShareFile = {
          fileID,
          driveID,
          name,
          type,
          relativePath: name
        }
        if (parent !== undefined) file.parentFileID = parent
        if (size !== undefined) file.size = size
        all.push(file)
      }
      marker = stringOf(object.next_marker) ?? ''
      if (!(marker !== '' && page < maxPages)) break
    }
    return all
  }

  async listShareFilesRecursive(
    shareID: string,
    shareToken: string,
    maxDepth = 8,
    maxFolders = 80
  ): Promise<AliyunShareFile[]> {
    const files: AliyunShareFile[] = []
    const queue: Array<{ id: string; prefix: string; depth: number }> = [
      { id: 'root', prefix: '', depth: 0 }
    ]
    const visited = new Set<string>()
    let folderCount = 0
    while (queue.length > 0) {
      const current = queue.shift()
      if (!current) break
      if (current.depth > maxDepth) continue
      if (visited.has(current.id)) continue
      visited.add(current.id)
      if (current.id !== 'root') {
        folderCount += 1
        if (folderCount > maxFolders) break
      }
      const items = await this.listShareFiles(shareID, shareToken, current.id)
      const sorted = [...items].sort((lhs, rhs) => naturalCompare(lhs.name, rhs.name))
      for (const item of sorted) {
        const path = current.prefix === '' ? item.name : `${current.prefix}/${item.name}`
        if (isFolder(item)) {
          queue.push({ id: item.fileID, prefix: path, depth: current.depth + 1 })
        } else {
          files.push({ ...item, relativePath: path })
        }
      }
    }
    return files
  }

  async videoPreview(
    shareID: string,
    driveID: string,
    fileID: string,
    shareToken: string,
    passcode = ''
  ): Promise<AliyunPlaybackPreview> {
    if (shareID === '' || fileID === '' || shareToken === '') {
      throw new CloudDriveProviderError(
        'aliyun',
        'invalidResponse',
        '缺少阿里云盘播放所需信息'
      )
    }
    const body: Record<string, unknown> = {
      share_id: shareID,
      drive_id: driveID,
      file_id: fileID,
      category: 'live_transcoding',
      template_id: '',
      get_preview_url: true,
      get_subtitle_info: true
    }
    const request = this.makeRequest(
      '/adrive/v2/file/get_video_preview_play_info_by_share',
      body,
      shareToken
    )
    const object = await this.sendJSON(request, '获取阿里云盘视频播放地址', [shareToken, passcode])
    return this.parseVideoPreview(object)
  }

  private parseVideoPreview(object: Record<string, unknown>): AliyunPlaybackPreview {
    const info = recordOf(object.video_preview_play_info) ?? {}
    const meta = recordOf(info.meta) ?? {}
    const duration = numberOf(meta.duration)
    const quick = arrayOf(info.quick_video_list) ?? []
    const live = arrayOf(info.live_transcoding_task_list) ?? []
    const tasks = live.length > 0 ? live : quick
    let best: { score: number; preview: AliyunPlaybackPreview } | undefined
    for (const rawTask of tasks) {
      const task = recordOf(rawTask)
      if (!task) continue
      const status = (stringOf(task.status) ?? '').toLowerCase()
      if (status === 'failed') continue
      const urlString = nonEmptyStringOf(task.url) ?? nonEmptyStringOf(task.preview_url) ?? ''
      if (urlString === '') continue
      // Raw `{}` in OSS process query values gets a 403 SignatureDoesNotMatch;
      // percent-encoding braces before handing the URL to HTTP/HLS clients
      // matches the official web player behavior.
      const normalizedURL = urlString.replace(/\{/g, '%7B').replace(/\}/g, '%7D')
      let url: URL
      try {
        const parsed = new URL(normalizedURL)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
        url = parsed
      } catch {
        continue
      }
      const templateID = stringOf(task.template_id) ?? ''
      const width = intOf(task.template_width)
      const height = intOf(task.template_height)
      const pixels = (width ?? 0) * (height ?? 0)
      const score = pixels > 0 ? pixels : templatePriority(templateID)
      const preview: AliyunPlaybackPreview = { url, templateID }
      if (width !== undefined) preview.width = width
      if (height !== undefined) preview.height = height
      if (duration !== undefined) preview.duration = duration
      if (!best || score > best.score) best = { score, preview }
    }
    if (!best) {
      if (tasks.length > 0) {
        throw new CloudDriveProviderError(
          'aliyun',
          'invalidResponse',
          '阿里云盘视频正在转码或暂未返回可播放地址，请稍后重试'
        )
      }
      throw new CloudDriveProviderError(
        'aliyun',
        'invalidResponse',
        '阿里云盘未返回视频播放信息'
      )
    }
    return best.preview
  }

  /**
   * Official read-only share-original route used by consumer clients after QR
   * login. It does not copy the shared file into the user's own drive.
   */
  private async originalSharePlayback(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    accessToken: string
  ): Promise<CloudDrivePlaybackInfo> {
    const token = await this.getShareToken(shareID, passcode)
    const request = this.makeRequest('/v2/file/get_share_link_download_url', {
      share_id: shareID,
      drive_id: file.driveID,
      file_id: file.fileID,
      expire_sec: 600
    }, token.shareToken, accessToken)
    const object = await this.readWithRateLimitRetry(() =>
      this.sendJSON(request, '获取阿里云盘公开分享原画地址', [token.shareToken, accessToken, passcode])
    )
    const rawURL = nonEmptyStringOf(object.download_url)
    if (!rawURL) {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '阿里云盘原画接口未返回下载地址')
    }
    let url: URL
    try {
      url = new URL(rawURL)
    } catch {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '阿里云盘原画地址无效')
    }
    if (url.protocol !== 'https:') {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '阿里云盘原画地址未使用 HTTPS')
    }
    const format = pathExtension(rawURL) || 'mp4'
    return {
      provider: 'aliyun',
      url: url.toString(),
      format,
      qualityLabel: `原画 · ${format.toUpperCase()}`,
      resolution: '原画',
      right: 'official-account-original',
      notice: '阿里云盘账号已登录，使用官方公开分享原画只读接口；未转存、保存、写入或删除任何文件。',
      ...(file.size !== undefined ? { size: file.size } : {})
    }
  }

  private async exactShareFile(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string
  ): Promise<CloudDriveShareFile> {
    const token = await this.getShareToken(shareID, passcode)
    const files = await this.listShareFilesRecursive(shareID, token.shareToken)
    const match = files.find((item) =>
      item.fileID === file.fileID && item.driveID === file.driveID && item.name === file.fileName
    )
    if (!match || !Number.isSafeInteger(match.size) || (match.size ?? 0) <= 0) {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '无法从官方分享列表核对当前选集的准确名称和大小，已拒绝临时转存')
    }
    return {
      provider: 'aliyun',
      fileID: match.fileID,
      driveID: match.driveID,
      fileName: match.name,
      size: match.size,
      isDirectory: false,
      isVideo: true,
      relativePath: match.relativePath,
      ...(match.parentFileID !== undefined ? { parentID: match.parentFileID } : {})
    }
  }

  private async ownFileMetadata(
    driveID: string,
    fileID: string,
    accessToken: string
  ): Promise<Record<string, unknown>> {
    return this.readWithRateLimitRetry(() => this.sendJSON(this.makeRequest('/v2/file/get', {
      drive_id: driveID,
      file_id: fileID
    }, undefined, accessToken), '核对阿里云盘临时副本', [accessToken]))
  }

  private async singleFileBatch(
    operation: 'copy' | 'delete',
    body: Record<string, unknown>,
    accessToken: string,
    shareToken?: string
  ): Promise<Record<string, unknown>> {
    const object = await this.sendJSON(this.makeRequest('/adrive/v2/batch', {
      requests: [{
        id: stringOf(body.file_id) ?? 'temporary-file',
        method: 'POST',
        url: `/file/${operation}`,
        headers: { 'Content-Type': 'application/json' },
        body
      }],
      resource: 'file'
    }, shareToken, accessToken), operation === 'copy' ? '临时转存单个文件' : '删除本次临时副本', [accessToken, shareToken])
    const responses = arrayOf(object.responses) ?? []
    if (responses.length !== 1) {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '阿里云盘单文件批处理响应数量异常')
    }
    const response = recordOf(responses[0])
    if (!response) {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '阿里云盘单文件批处理响应无效')
    }
    const responseBody = recordOf(response.body)
    const status = intOf(response.status)
    // Ordinary deletion commonly returns 202 with no nested body. The caller
    // still has to reread the exact new file and confirm trashed/not-found.
    if (operation === 'delete' && status !== undefined && status >= 200 && status < 300 && !responseBody) {
      return {}
    }
    if (!responseBody) {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '阿里云盘单文件批处理响应无效')
    }
    const code = looseStringOf(responseBody.code) ?? ''
    if (code !== '') {
      throw mapAliyunApiError(
        code,
        stringOf(responseBody.message) ?? '',
        intOf(response.status),
        operation === 'copy' ? '临时转存单个文件' : '删除本次临时副本'
      )
    }
    if (status !== undefined && (status < 200 || status >= 300)) {
      throw new CloudDriveProviderError('aliyun', 'httpStatus', `阿里云盘单文件批处理返回 HTTP ${status}`, { httpStatus: status })
    }
    return responseBody
  }

  private async deleteTemporaryCopy(
    copy: CloudDriveTemporaryCopy,
    accessToken: string
  ): Promise<CloudDriveTemporaryCopyCleanup> {
    await this.singleFileBatch('delete', {
      drive_id: copy.driveID,
      file_id: copy.fileID
    }, accessToken)
    let lastError: unknown
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const metadata = await this.ownFileMetadata(copy.driveID, copy.fileID, accessToken)
        if (metadata.trashed === true) return { fileID: copy.fileID, state: 'trashed' }
      } catch (error) {
        lastError = error
        if (error instanceof CloudDriveProviderError && (
          error.httpStatus === 404 || error.apiCode === 'NotFound.File'
        )) {
          return { fileID: copy.fileID, state: 'notFound' }
        }
      }
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 500))
    }
    throw new CloudDriveProviderError(
      'aliyun',
      'invalidResponse',
      `临时副本 ${copy.fileID} 已提交普通删除，但回读仍无法确认回收站状态${lastError instanceof Error ? `：${lastError.message}` : ''}；请只在阿里云盘回收站手动核对这个文件 ID，不要清空整个回收站。`
    )
  }

  private externalRequest(
    url: string,
    body: Record<string, unknown>,
    authorization?: string
  ): HttpRequestInit {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'User-Agent': ALIYUN_BROWSER_UA,
      Referer: 'https://www.aliyundrive.com/'
    }
    if (authorization) headers.Authorization = authorization
    return { url, method: 'POST', headers, body: JSON.stringify(body), timeoutMs: 25_000 }
  }

  private openAuthorizationURL(): string {
    const url = new URL('https://open.aliyundrive.com/oauth/users/authorize')
    url.search = new URLSearchParams({
      client_id: ALIYUN_OPEN_CLIENT_ID,
      redirect_uri: ALIYUN_OPEN_REDIRECT_URI,
      scope: ALIYUN_OPEN_SCOPE,
      response_type: 'code',
      state: 'Ojo=',
      relogin: 'true'
    }).toString()
    return url.toString()
  }

  private openAuthorizationCode(object: Record<string, unknown>): string | undefined {
    const direct = nonEmptyStringOf(object.code)
    if (direct) return direct
    const redirectURI = nonEmptyStringOf(object.redirectUri)
    if (!redirectURI) return undefined
    try {
      return nonEmptyStringOf(new URL(redirectURI).searchParams.get('code'))
    } catch {
      return undefined
    }
  }

  private openSessionFromResponse(object: Record<string, unknown>): AliyunOpenSession {
    const accessToken = nonEmptyStringOf(object.access_token)
    const refreshToken = nonEmptyStringOf(object.refresh_token)
    if (!accessToken || !refreshToken) {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '源码同款 Open OAuth 换票未返回完整令牌')
    }
    return {
      tokenType: nonEmptyStringOf(object.token_type) ?? 'Bearer',
      accessToken,
      refreshToken
    }
  }

  private async createOpenSession(accessToken: string): Promise<AliyunOpenSession> {
    const authorization = await this.sendJSON(this.externalRequest(this.openAuthorizationURL(), {
      authorize: 1,
      scope: ALIYUN_OPEN_SCOPE
    }, `Bearer ${accessToken}`), '获取源码同款 Open OAuth 授权码', [accessToken], true)
    const code = this.openAuthorizationCode(authorization)
    if (!code) {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '阿里云盘 Open OAuth 未返回授权码')
    }
    // Explicitly authorized source-compatible exchange. The authorization
    // code and refresh token never enter logs, storage, IPC or the renderer.
    const exchanged = await this.sendJSON(this.externalRequest(ALIST_OPEN_CODE_URL, {
      code,
      grant_type: 'authorization_code',
      client_id: '',
      client_secret: ''
    }), '通过已授权的 AList 服务交换本次 Open OAuth 令牌', [code])
    return this.openSessionFromResponse(exchanged)
  }

  private async refreshOpenSession(session: AliyunOpenSession): Promise<void> {
    const url = new URL(ALIST_OPEN_TOKEN_URL)
    url.search = new URLSearchParams({
      refresh_ui: session.refreshToken,
      server_use: 'true',
      driver_txt: 'alicloud_qr'
    }).toString()
    const refreshed = await this.sendJSON({
      url: url.toString(),
      method: 'GET',
      headers: {
        'User-Agent': ALIYUN_BROWSER_UA,
        Referer: 'https://alistgo.com/'
      },
      timeoutMs: 25_000
    }, '通过已授权的 AList 服务刷新本次 Open OAuth 令牌', [session.refreshToken])
    const next = this.openSessionFromResponse(refreshed)
    session.tokenType = next.tokenType
    session.accessToken = next.accessToken
    session.refreshToken = next.refreshToken
  }

  private async openJSON(
    path: string,
    body: Record<string, unknown>,
    session: AliyunOpenSession,
    retry = true
  ): Promise<Record<string, unknown>> {
    const request = this.externalRequest(
      `${ALIYUN_OPEN_API_BASE}/${path.replace(/^\/+/, '')}`,
      body,
      `${session.tokenType} ${session.accessToken}`
    )
    try {
      return await this.sendJSON(request, '调用源码同款本人文件 Open 接口', [session.accessToken])
    } catch (error) {
      if (
        retry && error instanceof CloudDriveProviderError &&
        (error.httpStatus === 400 || error.httpStatus === 401)
      ) {
        await this.refreshOpenSession(session)
        return this.openJSON(path, body, session, false)
      }
      throw error
    }
  }

  private async createTemporaryCopy(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    accessToken: string,
    ownDriveID: string
  ): Promise<CloudDriveTemporaryCopy> {
    const token = await this.getShareToken(shareID, passcode)
    const response = await this.singleFileBatch('copy', {
      drive_id: file.driveID,
      file_id: file.fileID,
      share_id: shareID,
      to_drive_id: ownDriveID,
      to_parent_file_id: 'root',
      auto_rename: false
    }, accessToken, token.shareToken)
    const newFileID = nonEmptyStringOf(response.file_id)
    if (!newFileID || newFileID === file.fileID) {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '阿里云盘未返回有效的新临时副本 ID')
    }
    const copy: CloudDriveTemporaryCopy = {
      driveID: ownDriveID,
      fileID: newFileID,
      parentID: 'root',
      fileName: file.fileName,
      size: file.size ?? 0
    }
    try {
      const metadata = await this.ownFileMetadata(ownDriveID, newFileID, accessToken)
      const actualName = stringOf(metadata.name)
      const actualSize = numberOf(metadata.size)
      const actualParent = stringOf(metadata.parent_file_id)
      const actualDrive = stringOf(metadata.drive_id)
      if (
        actualName !== file.fileName ||
        actualSize !== file.size ||
        actualParent !== 'root' ||
        (actualDrive !== undefined && actualDrive !== ownDriveID)
      ) {
        throw new CloudDriveProviderError('aliyun', 'invalidResponse', '新临时副本的名称、大小或目录与授权目标不一致')
      }
      return copy
    } catch (error) {
      try {
        await this.deleteTemporaryCopy(copy, accessToken)
      } catch (cleanupError) {
        throw new CloudDriveProviderError(
          'aliyun',
          'invalidResponse',
          `${error instanceof Error ? error.message : String(error)}；新临时副本 ${newFileID} 自动清理也失败：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
        )
      }
      throw error
    }
  }

  private async temporaryTransferPlayback(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    options: CloudDrivePlaybackOptions
  ): Promise<CloudDrivePlaybackInfo> {
    const confirmation = options.temporaryTransfer
    const accessToken = options.accessToken
    const ownDriveID = options.ownDriveID
    if (!confirmation || confirmation.confirmed !== true || !accessToken || !ownDriveID) {
      throw new CloudDriveProviderError('aliyun', 'notAuthenticated', '临时转存需要阿里云盘登录和本次单文件确认')
    }
    if (
      confirmation.shareID !== shareID ||
      confirmation.fileID !== file.fileID ||
      confirmation.driveID !== file.driveID ||
      confirmation.fileName !== file.fileName ||
      confirmation.size !== file.size ||
      !Number.isFinite(file.size) ||
      (file.size ?? 0) <= 0
    ) {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '单文件确认与当前选集的分享 ID、文件 ID、名称或大小不一致，已拒绝转存')
    }
    // Establish the explicitly authorized, ephemeral Open session before a
    // copy so an OAuth failure cannot leave an unnecessary temporary file.
    const openSession = await this.createOpenSession(accessToken)
    const copy = await this.createTemporaryCopy(file, shareID, passcode, accessToken, ownDriveID)
    try {
      const object = await this.readWithRateLimitRetry(() => this.openJSON('openFile/getDownloadUrl', {
        file_id: copy.fileID,
        drive_id: copy.driveID,
        expire_sec: 900
      }, openSession))
      const rawURL = nonEmptyStringOf(object.url) ?? nonEmptyStringOf(object.download_url)
      if (!rawURL) {
        throw new CloudDriveProviderError('aliyun', 'invalidResponse', '源码同款 Open 原画接口未返回下载地址')
      }
      let url: URL
      try {
        url = new URL(rawURL)
      } catch {
        throw new CloudDriveProviderError('aliyun', 'invalidResponse', '源码同款 Open 原画地址无效')
      }
      if (url.protocol !== 'https:') {
        throw new CloudDriveProviderError('aliyun', 'invalidResponse', '源码同款 Open 原画地址未使用 HTTPS')
      }
      const urlString = url.toString()
      const format = pathExtension(urlString) || 'mp4'
      return {
        provider: 'aliyun',
        url: urlString,
        format,
        qualityLabel: `原画 · ${format.toUpperCase()}`,
        resolution: '原画',
        size: copy.size,
        right: 'confirmed-temporary-own-file',
        notice: `经你对确切文件的本次确认，已为 ${copy.fileName} 建立临时副本，并经已授权的 AList 服务交换内存 Open OAuth 会话取得原画地址；Open 令牌不保存，退出、切集或播放结束后只普通删除该新副本，不清空回收站。`,
        temporaryCopy: copy,
        cleanupTemporaryCopy: () => this.deleteTemporaryCopy(copy, accessToken)
      }
    } catch (error) {
      try {
        await this.deleteTemporaryCopy(copy, accessToken)
      } catch (cleanupError) {
        throw new CloudDriveProviderError(
          'aliyun',
          'invalidResponse',
          `${error instanceof Error ? error.message : String(error)}；临时副本 ${copy.fileID} 清理失败：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
        )
      }
      throw error
    } finally {
      // Best-effort release of references; none of these values are persisted.
      openSession.accessToken = ''
      openSession.refreshToken = ''
    }
  }

  async loadShareListing(shareID: string, passcode: string): Promise<CloudDriveShareListing> {
    const token = await this.getShareToken(shareID, passcode)
    const files = await this.listShareFilesRecursive(shareID, token.shareToken)
    const videos: CloudDriveShareFile[] = []
    for (const file of files) {
      if (isFolder(file)) continue
      if (!isCloudDriveVideo(file.name, '', undefined)) continue
      const mapped: CloudDriveShareFile = {
        provider: 'aliyun',
        fileID: file.fileID,
        fileName: file.name,
        isDirectory: false,
        isVideo: true,
        relativePath: file.relativePath,
        driveID: file.driveID
      }
      if (file.size !== undefined) mapped.size = file.size
      if (file.parentFileID !== undefined) mapped.parentID = file.parentFileID
      videos.push(mapped)
    }
    return {
      provider: 'aliyun',
      shareID,
      title: shareID,
      files: videos,
      skippedDirectoryCount: 0
    }
  }

  async playbackInfo(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    options: CloudDrivePlaybackOptions
  ): Promise<CloudDrivePlaybackInfo> {
    if (file.provider !== 'aliyun') {
      throw new CloudDriveProviderError('aliyun', 'invalidResponse', '选集不属于阿里云盘')
    }
    if (!file.driveID) {
      throw new CloudDriveProviderError(
        'aliyun',
        'invalidResponse',
        '阿里云盘选集缺少 drive 标识'
      )
    }
    if (options.temporaryTransfer) {
      const exactFile = Number.isSafeInteger(file.size) && (file.size ?? 0) > 0
        ? file
        : await this.exactShareFile(file, shareID, passcode)
      return this.temporaryTransferPlayback(exactFile, shareID, passcode, options)
    }
    if (options.accessToken) {
      try {
        return await this.originalSharePlayback(file, shareID, passcode, options.accessToken)
      } catch (error) {
        const reason = error instanceof CloudDriveProviderError && error.httpStatus
          ? `HTTP ${error.httpStatus}`
          : '接口未返回可用原画地址'
        const originalUnavailable = error instanceof CloudDriveProviderError && (
          error.httpStatus === 410 || error.code === 'invalidResponse'
        )
        if (options.ownDriveID && originalUnavailable) {
          const exactFile = Number.isSafeInteger(file.size) && (file.size ?? 0) > 0
            ? file
            : await this.exactShareFile(file, shareID, passcode)
          // Never turn a resolve request into a write. Main binds this exact
          // identity to an opaque, expiring, one-shot challenge for its UI.
          throw new AliyunTransferConfirmationRequiredError(shareID, exactFile)
        }
        const fallback = await this.playbackInfo(file, shareID, passcode, {})
        fallback.notice = `阿里云盘已登录，但官方分享原画接口暂不可用（${reason}），本次回退到公开预览；实际时长以播放列表为准，未转存、写入或删除文件。`
        return fallback
      }
    }
    const token = await this.getShareToken(shareID, passcode)
    const preview = await this.videoPreview(
      shareID,
      file.driveID,
      file.fileID,
      token.shareToken,
      passcode
    )
    const url = preview.url.toString()
    const format = pathExtension(url) || 'm3u8'
    const info: CloudDrivePlaybackInfo = {
      provider: 'aliyun',
      url,
      format,
      qualityLabel: makeCloudDriveQualityLabel({
        resolution: preview.templateID,
        width: preview.width,
        height: preview.height,
        format,
        url
      }),
      resolution: preview.templateID
    }
    if (preview.width !== undefined) info.width = preview.width
    if (preview.height !== undefined) info.height = preview.height
    if (preview.duration !== undefined) info.duration = preview.duration
    return info
  }
}
