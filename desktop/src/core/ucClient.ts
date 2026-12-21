/**
 * UC Drive public-share client, ported from UCClient.swift and sharing the
 * read-only gateway protocol with Quark. Protocol endpoints (official web
 * share bundle cloud-drive-web/2.21.6/share.js):
 *   POST /1/clouddrive/share/sharepage/token
 *   GET  /1/clouddrive/share/sharepage/detail
 *   GET  /1/clouddrive/share/sharepage/video_preview
 * No login, save/transfer, write or delete call exists.
 */

import {
  CloudDrivePlaybackInfo,
  CloudDrivePlaybackOptions,
  CloudDriveProviderError,
  CloudDriveShareFile,
  CloudDriveShareListing,
  CloudDriveShareProvider,
  makeCloudDriveQualityLabel
} from './cloudDrive'
import { HttpClient, createFetchHttpClient } from './http'
import { redactSensitiveText } from './redaction'
import {
  ShareCloudCoreError,
  ShareCloudListingResult,
  ShareCloudPreview,
  ShareCloudProtocolCore,
  ShareCloudToken,
  UC_PROTOCOL_CONFIG
} from './shareCloudCore'

function mapUcError(error: unknown, secrets: Array<string | undefined | null> = []): CloudDriveProviderError {
  const safe = (message: string): string => redactSensitiveText(message, secrets)
  if (error instanceof CloudDriveProviderError) return error
  if (error instanceof ShareCloudCoreError) {
    switch (error.kind) {
      case 'network':
        return new CloudDriveProviderError('uc', 'network', safe(`UC网盘请求失败：${error.message}`))
      case 'httpStatus': {
        const status = error.httpStatus
        return new CloudDriveProviderError(
          'uc',
          status === 429 ? 'rateLimited' : 'httpStatus',
          status === 429
            ? 'UC网盘请求过于频繁，请稍后重试'
            : safe(`UC网盘服务返回 HTTP ${status ?? ''}`),
          { httpStatus: status }
        )
      }
      case 'notAuthenticated':
        return new CloudDriveProviderError(
          'uc',
          'notAuthenticated',
          '该 UC 网盘分享需要登录后访问，MacBox 当前仅支持公开分享播放'
        )
      case 'rateLimited':
        return new CloudDriveProviderError(
          'uc',
          'rateLimited',
          'UC网盘请求过于频繁，请稍后重试'
        )
      case 'invalidResponse':
        return new CloudDriveProviderError(
          'uc',
          'invalidResponse',
          safe(`UC网盘响应无法识别：${error.message}`)
        )
      case 'emptyShare':
        return new CloudDriveProviderError('uc', 'emptyShare', safe(error.message))
      case 'apiError': {
        const effective = error.code ?? error.apiStatus
        const providerError = (code: CloudDriveProviderError['code'], message: string): CloudDriveProviderError =>
          new CloudDriveProviderError('uc', code, safe(message), { apiCode: error.code })
        switch (effective) {
          case 41006:
            return providerError('shareUnavailable', 'UC网盘分享不存在或已失效')
          case 41009:
            return providerError('shareUnavailable', 'UC网盘分享已被分享者删除')
          case 41012:
            return providerError('shareUnavailable', 'UC网盘分享已被分享者取消')
          case 41019:
            return providerError('shareUnavailable', 'UC网盘分享已过期')
          case 41010:
          case 41011:
            return providerError('shareUnavailable', 'UC网盘分享内容违规或已失效')
          case 41022:
          case 41023:
            return providerError('shareUnavailable', 'UC网盘分享正在审核中，暂不可访问')
          case 41029:
            return providerError('shareUnavailable', 'UC网盘分享者账号受限，无法访问')
          case 41031:
            return providerError('shareUnavailable', 'UC网盘分享访问受限')
          case 41036:
            return providerError('shareUnavailable', 'UC网盘分享文件尚未准备完成，请稍后重试')
          case 41007:
            return providerError('apiError', 'UC网盘分享提取码错误')
          case 41008:
            return providerError('apiError', '该 UC 网盘分享需要提取码')
          case 41016:
            return providerError('apiError', 'UC网盘分享令牌已失效，请重试')
          case 31001:
            return providerError('notAuthenticated', '该 UC 网盘分享需要登录后访问，MacBox 当前仅支持公开分享播放')
          default:
            return providerError('apiError', `UC网盘接口返回错误：${error.message}`)
        }
      }
    }
  }
  const detail = error instanceof Error ? error.message : String(error)
  return new CloudDriveProviderError('uc', 'network', safe(`UC网盘请求失败：${detail}`))
}

function ucPlaybackFromPreview(preview: ShareCloudPreview): CloudDrivePlaybackInfo {
  const url = preview.url.toString()
  const info: CloudDrivePlaybackInfo = {
    provider: 'uc',
    url,
    format: preview.format,
    qualityLabel: makeCloudDriveQualityLabel({
      resolution: preview.resolution,
      width: preview.width,
      height: preview.height,
      codec: preview.codec,
      format: preview.format,
      url
    })
  }
  if (preview.resolution !== undefined) info.resolution = preview.resolution
  if (preview.width !== undefined) info.width = preview.width
  if (preview.height !== undefined) info.height = preview.height
  if (preview.duration !== undefined) info.duration = preview.duration
  if (preview.size !== undefined) info.size = preview.size
  if (preview.codec !== undefined) info.codec = preview.codec
  if (preview.right !== undefined) info.right = preview.right
  if (preview.transcodingStatus !== undefined) {
    info.transcodingStatus = preview.transcodingStatus
  }
  return info
}

export class UCClient implements CloudDriveShareProvider {
  readonly providerKind = 'uc' as const
  readonly core: ShareCloudProtocolCore

  constructor(httpClient: HttpClient = createFetchHttpClient()) {
    this.core = new ShareCloudProtocolCore(UC_PROTOCOL_CONFIG, httpClient)
  }

  async getShareToken(shareID: string, passcode = ''): Promise<ShareCloudToken> {
    const id = shareID.trim()
    if (id === '') {
      throw new CloudDriveProviderError('uc', 'invalidResponse', 'UC网盘分享链接缺少分享 ID')
    }
    try {
      return await this.core.getShareToken(id, passcode)
    } catch (error) {
      throw mapUcError(error, [passcode])
    }
  }

  async freshShareFileToken(
    shareID: string,
    stoken: string,
    fid: string,
    pdirFID?: string
  ): Promise<string> {
    try {
      return await this.core.freshShareFileToken(shareID, stoken, fid, pdirFID)
    } catch (error) {
      throw mapUcError(error, [stoken])
    }
  }

  private mapListing(result: ShareCloudListingResult): CloudDriveShareListing {
    const files: CloudDriveShareFile[] = result.files.map((item) => ({
      provider: 'uc',
      fileID: item.fid,
      fileName: item.fileName,
      isDirectory: item.isDirectory,
      isVideo: item.isVideo,
      size: item.size,
      relativePath: item.relativePath,
      parentID: item.parentFID,
      fileToken: item.shareFidToken
    }))
    return {
      provider: 'uc',
      shareID: result.token.shareID,
      title: result.token.title,
      files,
      skippedDirectoryCount: result.skippedDirectoryCount
    }
  }

  async listShareFiles(shareID: string, passcode = ''): Promise<CloudDriveShareListing> {
    let token: ShareCloudToken | undefined
    try {
      const result = await this.core.listShareFiles(shareID.trim(), passcode)
      token = result.token
      return this.mapListing(result)
    } catch (error) {
      throw mapUcError(error, [passcode, token?.stoken])
    }
  }

  async loadShareListing(shareID: string, passcode: string): Promise<CloudDriveShareListing> {
    return this.listShareFiles(shareID, passcode)
  }

  async videoPreview(input: {
    shareID: string
    stoken: string
    fid: string
    fidToken: string
    pdirFID?: string
    passcode?: string
    cookie?: string
    cloudDriveST?: string
  }): Promise<CloudDrivePlaybackInfo> {
    const headers: Record<string, string> = {}
    if (input.cloudDriveST !== undefined && input.cloudDriveST !== '') {
      headers['x-clouddrive-st'] = input.cloudDriveST
    }
    try {
      const preview = await this.core.videoPreview({
        shareID: input.shareID,
        stoken: input.stoken,
        fid: input.fid,
        fidToken: input.fidToken,
        pdirFID: input.pdirFID,
        passcode: input.passcode,
        sessionCookie: input.cookie,
        headers
      })
      return ucPlaybackFromPreview(preview)
    } catch (error) {
      throw mapUcError(error, [
        input.stoken,
        input.fidToken,
        input.passcode,
        input.cookie,
        input.cloudDriveST
      ])
    }
  }

  async playbackInfo(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    options: CloudDrivePlaybackOptions
  ): Promise<CloudDrivePlaybackInfo> {
    if (file.provider !== 'uc') {
      throw new CloudDriveProviderError('uc', 'invalidResponse', '选集不属于 UC 网盘')
    }
    let stoken = ''
    let freshToken = ''
    try {
      const token = await this.getShareToken(shareID, passcode)
      stoken = token.stoken
      freshToken = await this.freshShareFileToken(shareID, stoken, file.fileID, file.parentID)
      return await this.videoPreview({
        shareID,
        stoken,
        fid: file.fileID,
        fidToken: freshToken,
        pdirFID: file.parentID,
        passcode,
        cookie: options.cookie
      })
    } catch (error) {
      throw mapUcError(error, [passcode, stoken, freshToken, options.cookie])
    }
  }
}
