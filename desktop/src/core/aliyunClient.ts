/**
 * Aliyun Drive public-share client, ported from AliyunClient.swift.
 * Public read-only share protocol:
 *   POST /v2/share_link/get_share_token
 *   POST /adrive/v3/file/list          (x-share-token)
 *   POST /adrive/v2/file/get_video_preview_play_info_by_share
 * No account credential, login, save/transfer, write or delete call exists.
 */

import {
  CloudDrivePlaybackInfo,
  CloudDrivePlaybackOptions,
  CloudDriveProviderError,
  CloudDriveShareFile,
  CloudDriveShareListing,
  CloudDriveShareProvider,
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
  httpStatus?: number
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
      '阿里云盘请求过于频繁，请稍后重试',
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

  constructor(httpClient: HttpClient = createFetchHttpClient()) {
    this.httpClient = httpClient
  }

  private makeRequest(path: string, body: Record<string, unknown>, shareToken?: string): HttpRequestInit {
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
    secrets: Array<string | undefined | null> = []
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
    if (object && code !== '') {
      throw mapAliyunApiError(
        code,
        redactSensitiveText(rawMessage, secrets),
        response.status
      )
    }
    if (response.status === 429) {
      throw new CloudDriveProviderError(
        'aliyun',
        'rateLimited',
        '阿里云盘请求过于频繁，请稍后重试',
        { httpStatus: response.status }
      )
    }
    if (object && rawMessage.toLowerCase().includes('toomanyrequests')) {
      throw new CloudDriveProviderError(
        'aliyun',
        'rateLimited',
        '阿里云盘请求过于频繁，请稍后重试',
        { httpStatus: response.status }
      )
    }
    if (response.status < 200 || response.status >= 300) {
      throw new CloudDriveProviderError(
        'aliyun',
        'httpStatus',
        `阿里云盘服务返回 HTTP ${response.status}`,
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
      const object = await this.sendJSON(request, '列出阿里云盘分享目录', [shareToken])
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
      category: 'quick_video',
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
    const info = recordOf(object.video_preview_play_info) ?? {}
    const meta = recordOf(info.meta) ?? {}
    const duration = numberOf(meta.duration)
    const quick = arrayOf(info.quick_video_list) ?? []
    const live = arrayOf(info.live_transcoding_task_list) ?? []
    const tasks = quick.length > 0 ? quick : live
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
        '阿里云盘分享未返回视频播放信息'
      )
    }
    return best.preview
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
    _options: CloudDrivePlaybackOptions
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
