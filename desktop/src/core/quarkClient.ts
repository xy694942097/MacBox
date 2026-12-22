/**
 * Quark share client. Public read-only listing is shared with UC; signed-in
 * full playback saves only the selected file, then cleans only that new copy.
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
import { arrayOf, intOf, nonEmptyStringOf, numberOf, recordOf, stringOf } from './looseJson'
import { redactSensitiveText } from './redaction'
import {
  QUARK_PROTOCOL_CONFIG,
  ShareCloudCoreError,
  ShareCloudFileRecord,
  ShareCloudPreview,
  ShareCloudProtocolCore,
  ShareCloudToken
} from './shareCloudCore'

const QUARK_PC_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch'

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
          '需要登录或当前分享不可公开访问，请检查分享或重新登录夸克'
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

const TASK_POLL_BACKOFF_MS = [100, 200, 400] as const

export interface QuarkSaveTaskState {
  taskID: string
  status?: number
  finished: boolean
  savedFIDs: string[]
  message?: string
}

export interface QuarkClientOptions {
  sleep?: (milliseconds: number) => Promise<void>
  pollIntervalMs?: number
  maxTaskAttempts?: number
}

export class QuarkClient implements CloudDriveShareProvider {
  readonly providerKind = 'quark' as const
  readonly core: ShareCloudProtocolCore
  private readonly sleep: (milliseconds: number) => Promise<void>
  private readonly pollIntervalMs: number
  private readonly maxTaskAttempts: number

  constructor(httpClient: HttpClient = createFetchHttpClient(), options: QuarkClientOptions = {}) {
    this.core = new ShareCloudProtocolCore(QUARK_PROTOCOL_CONFIG, httpClient)
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)))
    this.pollIntervalMs = options.pollIntervalMs ?? 500
    this.maxTaskAttempts = options.maxTaskAttempts ?? 120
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

  async freshShareFile(
    shareID: string,
    stoken: string,
    fid: string,
    pdirFID?: string
  ): Promise<ShareCloudFileRecord> {
    try {
      return await this.core.freshShareFile(shareID, stoken, fid, pdirFID)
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

  private requireCookie(cookie: string): void {
    if (cookie.trim() === '') {
      throw new CloudDriveProviderError('quark', 'notAuthenticated', '夸克完整播放需要先在设置中登录')
    }
  }

  async saveShareFile(input: {
    shareID: string
    stoken: string
    fid: string
    fidToken: string
    cookie: string
    toParentFID?: string
    parentFID?: string
  }): Promise<string> {
    this.requireCookie(input.cookie)
    const object = await this.core.requestJSON('share/sharepage/save', {
      method: 'POST',
      extraQuery: { app: 'clouddrive' },
      body: {
        fid_list: [input.fid],
        fid_token_list: [input.fidToken],
        to_pdir_fid: input.toParentFID || '0',
        pwd_id: input.shareID,
        stoken: input.stoken,
        pdir_fid: input.parentFID || '0',
        scene: 'link'
      },
      sessionCookie: input.cookie
    }, [input.stoken, input.fidToken, input.cookie])
    const taskID = nonEmptyStringOf(recordOf(object.data)?.task_id)
    if (!taskID) {
      throw new ShareCloudCoreError('invalidResponse', '转存响应缺少 data.task_id')
    }
    return taskID
  }

  async pollSaveTask(taskID: string, cookie: string, retryIndex = 0): Promise<QuarkSaveTaskState> {
    this.requireCookie(cookie)
    const object = await this.core.requestJSON('task', {
      extraQuery: { task_id: taskID, retry_index: String(Math.max(0, retryIndex)) },
      sessionCookie: cookie
    }, [cookie])
    const data = recordOf(object.data) ?? {}
    const status = intOf(data.status)
    const saveAs = recordOf(data.save_as)
    const savedFIDs = (arrayOf(saveAs?.save_as_top_fids) ?? arrayOf(data.save_as_top_fids) ?? [])
      .map((value) => nonEmptyStringOf(value))
      .filter((value): value is string => value !== undefined)
    const message = stringOf(data.task_title) ?? stringOf(data.message) ?? stringOf(object.message)
    const state: QuarkSaveTaskState = {
      taskID: nonEmptyStringOf(data.task_id) ?? taskID,
      finished: status === 2 || (status === undefined && savedFIDs.length > 0),
      savedFIDs
    }
    if (status !== undefined) state.status = status
    if (message !== undefined) state.message = message
    return state
  }

  async waitForSaveTask(taskID: string, cookie: string): Promise<QuarkSaveTaskState> {
    for (let attempt = 0; attempt < Math.max(1, this.maxTaskAttempts); attempt += 1) {
      const state = await this.pollSaveTask(taskID, cookie, attempt)
      if (state.finished) return state
      if (state.status === 3) {
        throw new ShareCloudCoreError('apiError', state.message ?? '转存任务失败', { code: state.status })
      }
      if (attempt + 1 < this.maxTaskAttempts) {
        // Avoid quantizing a fast save to a fixed 500ms tick, then retain the
        // configured steady-state cap. A shorter custom cap is never increased.
        const earlyDelay = TASK_POLL_BACKOFF_MS[attempt]
        await this.sleep(earlyDelay === undefined
          ? this.pollIntervalMs
          : Math.min(earlyDelay, this.pollIntervalMs))
      }
    }
    throw new ShareCloudCoreError('apiError', '夸克转存任务等待超时，请稍后重试')
  }

  async downloadOriginalFile(fid: string, cookie: string, file: CloudDriveShareFile): Promise<CloudDrivePlaybackInfo> {
    this.requireCookie(cookie)
    const pcCore = new ShareCloudProtocolCore({
      ...this.core.config,
      baseURL: 'https://drive-pc.quark.cn/1/clouddrive',
      userAgent: QUARK_PC_USER_AGENT
    }, this.core.httpClient)
    const request = {
      method: 'POST' as const,
      headers: { 'User-Agent': QUARK_PC_USER_AGENT },
      body: { fids: [fid] },
      sessionCookie: cookie
    }
    let object: Record<string, unknown>
    try {
      object = await pcCore.requestJSON('file/download', request, [cookie])
    } catch (error) {
      // Some networks cannot reach drive-pc from Electron main. Retry only a
      // transport failure on the Web host with the same PC client identity,
      // exact saved FID and cookie; API errors such as size limits do not retry.
      if (!(error instanceof ShareCloudCoreError) || error.kind !== 'network') throw error
      object = await this.core.requestJSON('file/download', request, [cookie])
    }
    // Only one exact saved FID was requested. If the service returns identity,
    // it must match; never substitute another record from the response.
    const record = (arrayOf(object.data) ?? []).map((value) => recordOf(value)).find((item) =>
      item && (stringOf(item.fid) === undefined || stringOf(item.fid) === fid)
    )
    const rawURL = nonEmptyStringOf(record?.download_url)
    if (!rawURL) throw new ShareCloudCoreError('invalidResponse', '原画下载接口未返回当前文件的下载地址')
    let url: URL
    try {
      url = new URL(rawURL)
    } catch {
      throw new ShareCloudCoreError('invalidResponse', '原画下载地址无效')
    }
    if (url.protocol !== 'https:') throw new ShareCloudCoreError('invalidResponse', '原画下载地址未使用 HTTPS')
    const hostname = url.hostname.toLowerCase()
    if (hostname !== 'quark.cn' && !hostname.endsWith('.quark.cn')) {
      throw new ShareCloudCoreError('invalidResponse', '原画下载地址不在夸克官方域名，拒绝附加登录请求头')
    }
    const format = file.fileName.split('.').pop()?.toLowerCase() || 'video'
    return {
      provider: 'quark',
      url: url.toString(),
      format,
      qualityLabel: `原画 · ${format.toUpperCase()}`,
      resolution: '原画',
      ...(file.size !== undefined ? { size: file.size } : {}),
      mediaRequestHeaders: {
        'User-Agent': QUARK_PC_USER_AGENT,
        Referer: 'https://pan.quark.cn/',
        Cookie: cookie
      },
      notice: '夸克网盘已登录，仅为当前选集建立一个临时副本并使用原画下载地址；退出、切集或播放失败后只清理该新副本及其匹配的回收站记录。'
    }
  }

  private async deleteSavedFile(fid: string, cookie: string): Promise<string | undefined> {
    this.requireCookie(cookie)
    const object = await this.core.requestJSON('file/delete', {
      method: 'POST',
      body: { action_type: 2, filelist: [fid], exclude_fids: [] },
      sessionCookie: cookie
    }, [cookie])
    return nonEmptyStringOf(recordOf(object.data)?.task_id) ?? nonEmptyStringOf(object.task_id)
  }

  async cleanupSavedFile(fid: string, cookie: string): Promise<number> {
    const taskID = await this.deleteSavedFile(fid, cookie)
    if (taskID) await this.waitForSaveTask(taskID, cookie)
    for (let page = 1; page <= 5; page += 1) {
      const object = await this.core.requestJSON('file/recycle/list', {
        extraQuery: { _page: String(page), _size: '100' },
        sessionCookie: cookie
      }, [cookie])
      const records = arrayOf(recordOf(object.data)?.list) ?? []
      if (records.length === 0) break
      const matchingRecordIDs = records
        .map((value) => recordOf(value))
        .filter((record) => record && stringOf(record.fid) === fid)
        .map((record) => nonEmptyStringOf(record?.record_id))
        .filter((value): value is string => value !== undefined)
      if (matchingRecordIDs.length > 0) {
        await this.core.requestJSON('file/recycle/remove', {
          method: 'POST',
          body: { select_mode: 2, record_list: matchingRecordIDs },
          sessionCookie: cookie
        }, [cookie])
        return matchingRecordIDs.length
      }
    }
    return 0
  }

  private async temporaryPlayback(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    stoken: string,
    fidToken: string,
    cookie: string
  ): Promise<CloudDrivePlaybackInfo> {
    let savedFID: string | undefined
    const secrets = [passcode, stoken, fidToken, cookie]
    try {
      const taskID = await this.saveShareFile({
        shareID,
        stoken,
        fid: file.fileID,
        fidToken,
        cookie,
        parentFID: file.parentID
      })
      const state = await this.waitForSaveTask(taskID, cookie)
      savedFID = state.savedFIDs[0]
      if (!savedFID) {
        throw new ShareCloudCoreError('invalidResponse', '转存完成但未返回网盘文件 ID，无法获取播放地址')
      }
      const info = await this.downloadOriginalFile(savedFID, cookie, file)
      const ownedFID = savedFID
      info.temporaryCopy = {
        driveID: 'quark',
        fileID: ownedFID,
        parentID: 'root',
        fileName: file.fileName,
        size: file.size ?? 0
      }
      info.right = 'automatic-temporary-own-file'
      info.notice = '为完整播放已仅转存当前选集；播放结束或切换时会删除本轮新副本，并仅清理该副本的回收站记录。'
      info.cleanupTemporaryCopy = async () => {
        await this.cleanupSavedFile(ownedFID, cookie)
        return { fileID: ownedFID, state: 'deleted' }
      }
      return info
    } catch (error) {
      const playbackError = mapQuarkError(error, secrets)
      if (!savedFID) throw playbackError
      try {
        await this.cleanupSavedFile(savedFID, cookie)
      } catch (cleanupError) {
        const cleanup = mapQuarkError(cleanupError, secrets)
        throw new CloudDriveProviderError(
          'quark',
          playbackError.code,
          redactSensitiveText(`${playbackError.message}；本次临时副本清理失败：${cleanup.message}；文件 ID：${savedFID}`, secrets),
          { apiCode: playbackError.apiCode, httpStatus: playbackError.httpStatus }
        )
      }
      throw playbackError
    }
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
      // refresh the file token using the same stoken used for save/preview.
      const freshFile = await this.freshShareFile(shareID, stoken, file.fileID, file.parentID)
      freshToken = freshFile.shareFidToken
      if (!freshToken) throw new ShareCloudCoreError('invalidResponse', '该分享文件缺少访问令牌')
      const exactFile: CloudDriveShareFile = {
        ...file,
        fileName: freshFile.fileName,
        size: freshFile.size,
        parentID: freshFile.parentFID,
        fileToken: freshToken
      }
      if (options.temporaryFullPlayback && options.cookie?.trim()) {
        return await this.temporaryPlayback(exactFile, shareID, passcode, stoken, freshToken, options.cookie)
      }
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
