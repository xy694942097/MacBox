/**
 * Quark public-share client, ported from QuarkClient.swift. Public read-only
 * share APIs only: token, recursive directory listing and video preview.
 * There is no login, save/transfer, write or delete call in this client.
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
  QUARK_PROTOCOL_CONFIG,
  ShareCloudCoreError,
  ShareCloudPreview,
  ShareCloudProtocolCore,
  ShareCloudToken
} from './shareCloudCore'

function mapQuarkError(error: unknown, secrets: Array<string | undefined | null> = []): CloudDriveProviderError {
  const safe = (message: string): string => redactSensitiveText(message, secrets)
  if (error instanceof CloudDriveProviderError) return error
  if (error instanceof ShareCloudCoreError) {
    switch (error.kind) {
      case 'network':
        return new CloudDriveProviderError('quark', 'network', safe(`夸克请求失败：${error.message}`))
      case 'httpStatus':
        return new CloudDriveProviderError(
          'quark',
          'httpStatus',
          safe(`夸克服务返回 HTTP ${error.httpStatus ?? ''}`),
          { httpStatus: error.httpStatus }
        )
      case 'notAuthenticated':
        return new CloudDriveProviderError(
          'quark',
          'notAuthenticated',
          '夸克公开分享需要登录或当前分享不可公开访问，MacBox 当前仅支持匿名公开分享'
        )
      case 'rateLimited':
        return new CloudDriveProviderError(
          'quark',
          'rateLimited',
          '夸克网盘请求过于频繁，请稍后重试'
        )
      case 'invalidResponse':
        return new CloudDriveProviderError(
          'quark',
          'invalidResponse',
          safe(`夸克响应无法识别：${error.message}`)
        )
      case 'emptyShare':
        return new CloudDriveProviderError('quark', 'emptyShare', safe(error.message))
      case 'apiError': {
        if (error.httpStatus !== undefined && (error.httpStatus < 200 || error.httpStatus >= 300)) {
          const suffix = error.message && error.message !== '未知错误' ? `：${error.message}` : ''
          return new CloudDriveProviderError(
            'quark',
            'httpStatus',
            safe(`夸克服务返回 HTTP ${error.httpStatus}${suffix}`),
            { httpStatus: error.httpStatus, apiCode: error.code ?? error.apiStatus }
          )
        }
        return new CloudDriveProviderError(
          'quark',
          'apiError',
          safe(`夸克接口返回错误：${error.message}`),
          { apiCode: error.code ?? error.apiStatus }
        )
      }
    }
  }
  const detail = error instanceof Error ? error.message : String(error)
  return new CloudDriveProviderError('quark', 'network', safe(`夸克请求失败：${detail}`))
}

function quarkPlaybackFromPreview(preview: ShareCloudPreview): CloudDrivePlaybackInfo {
  const url = preview.url.toString()
  const info: CloudDrivePlaybackInfo = {
    provider: 'quark',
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

export class QuarkClient implements CloudDriveShareProvider {
  readonly providerKind = 'quark' as const
  readonly core: ShareCloudProtocolCore

  constructor(httpClient: HttpClient = createFetchHttpClient()) {
    this.core = new ShareCloudProtocolCore(QUARK_PROTOCOL_CONFIG, httpClient)
  }

  async getShareToken(shareID: string, passcode = ''): Promise<ShareCloudToken> {
    const id = shareID.trim()
    if (id === '') {
      throw new CloudDriveProviderError('quark', 'invalidResponse', '夸克分享链接缺少分享 ID')
    }
    try {
      return await this.core.getShareToken(id, passcode)
    } catch (error) {
      throw mapQuarkError(error, [passcode])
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
      throw mapQuarkError(error, [stoken])
    }
  }

  async videoPreview(input: {
    shareID: string
    stoken: string
    fid: string
    fidToken: string
    pdirFID?: string
    passcode?: string
    cookie?: string
    headers?: Record<string, string>
  }): Promise<CloudDrivePlaybackInfo> {
    try {
      const preview = await this.core.videoPreview({
        shareID: input.shareID,
        stoken: input.stoken,
        fid: input.fid,
        fidToken: input.fidToken,
        pdirFID: input.pdirFID,
        passcode: input.passcode,
        sessionCookie: input.cookie,
        headers: input.headers
      })
      return quarkPlaybackFromPreview(preview)
    } catch (error) {
      throw mapQuarkError(error, [
        input.stoken,
        input.fidToken,
        input.passcode,
        input.cookie
      ])
    }
  }

  async listShareFiles(shareID: string, passcode = ''): Promise<CloudDriveShareListing> {
    let token: ShareCloudToken | undefined
    try {
      const result = await this.core.listShareFiles(shareID.trim(), passcode)
      token = result.token
      const files: CloudDriveShareFile[] = result.files.map((item) => ({
        provider: 'quark',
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
        provider: 'quark',
        shareID: result.token.shareID,
        title: result.token.title,
        files,
        skippedDirectoryCount: result.skippedDirectoryCount
      }
    } catch (error) {
      throw mapQuarkError(error, [passcode, token?.stoken])
    }
  }

  async loadShareListing(shareID: string, passcode: string): Promise<CloudDriveShareListing> {
    return this.listShareFiles(shareID, passcode)
  }

  async playbackInfo(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    options: CloudDrivePlaybackOptions
  ): Promise<CloudDrivePlaybackInfo> {
    if (file.provider !== 'quark') {
      throw new CloudDriveProviderError('quark', 'invalidResponse', '选集不属于夸克网盘')
    }
    let stoken = ''
    let freshToken = ''
    try {
      const token = await this.getShareToken(shareID, passcode)
      stoken = token.stoken
      // The gateway binds share_fid_token to the current stoken; always
      // refresh the file token using the same stoken used for preview.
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
      throw mapQuarkError(error, [passcode, stoken, freshToken, options.cookie])
    }
  }
}
