/**
 * Stable cloud-drive provider contracts shared by Wogg and future desktop
 * integrations, ported from CloudDriveProvider.swift.
 *
 * Public-share reads are unauthenticated by default. When signed-in Aliyun
 * share-original playback is unavailable, main must obtain a fresh, exact-file
 * confirmation before one temporary copy with session-scoped ordinary deletion.
 * No credential or blanket file-operation capability is exposed to renderer.
 */

import { classifyMediaURL, MediaFormat } from './media'

export type CloudDriveProviderKind = 'quark' | 'aliyun' | 'uc'

export const CLOUD_DRIVE_PROVIDER_KINDS: CloudDriveProviderKind[] = ['quark', 'aliyun', 'uc']

export const CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES: Record<CloudDriveProviderKind, string> = {
  quark: '夸克网盘',
  aliyun: '阿里云盘',
  uc: 'UC网盘'
}

export interface CloudDriveShareFile {
  provider: CloudDriveProviderKind
  fileID: string
  fileName: string
  isDirectory: boolean
  isVideo: boolean
  size?: number
  relativePath: string
  parentID?: string
  /** Quark/UC share_fid_token */
  fileToken?: string
  /** Aliyun file drive id */
  driveID?: string
}

export interface CloudDriveShareListing {
  provider: CloudDriveProviderKind
  shareID: string
  title: string
  files: CloudDriveShareFile[]
  skippedDirectoryCount: number
}

export interface CloudDriveTemporaryTransferConfirmation {
  confirmed: true
  shareID: string
  fileID: string
  driveID: string
  fileName: string
  size: number
}

export interface CloudDriveTemporaryCopy {
  driveID: string
  fileID: string
  parentID: 'root'
  fileName: string
  size: number
}

export interface CloudDriveTemporaryCopyCleanup {
  fileID: string
  state: 'trashed' | 'deleted' | 'notFound'
}

export interface CloudDrivePlaybackInfo {
  provider: CloudDriveProviderKind
  url: string
  format: string
  qualityLabel: string
  /** Optional route-specific notice, without credentials or signed URLs. */
  notice?: string
  resolution?: string
  width?: number
  height?: number
  duration?: number
  size?: number
  codec?: string
  right?: string
  transcodingStatus?: string
  /** Main-only exact-URL request authorization; never serialized to renderer. */
  mediaRequestHeaders?: Record<string, string>
  /** Main-only record of the one copy created by this playback request. */
  temporaryCopy?: CloudDriveTemporaryCopy
  /** Main-only cleanup closure; never serialized to the renderer. */
  cleanupTemporaryCopy?: () => Promise<CloudDriveTemporaryCopyCleanup>
}

export interface CloudDrivePlaybackOptions {
  /** Optional signed-in session cookie. Public-share playback works without it. */
  cookie?: string
  /** Main-only opt-in for authenticated exact-file temporary full playback. */
  temporaryFullPlayback?: boolean
  /** Main-process-only official consumer token; never exposed through IPC views. */
  accessToken?: string
  /** Main-process own drive ID for the default original-playback policy. */
  ownDriveID?: string
  /** Exact main-built identity guard; never accepted from renderer IPC. */
  temporaryTransfer?: CloudDriveTemporaryTransferConfirmation
}

/**
 * Shared contract implemented by Quark, Aliyun and UC clients. Writes, when
 * supported, require exact-file confirmation and are scoped to that operation.
 */
export interface CloudDriveShareProvider {
  readonly providerKind: CloudDriveProviderKind
  loadShareListing(shareID: string, passcode: string): Promise<CloudDriveShareListing>
  playbackInfo(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    options: CloudDrivePlaybackOptions
  ): Promise<CloudDrivePlaybackInfo>
}

export class CloudDriveProviderError extends Error {
  readonly provider: CloudDriveProviderKind
  readonly code:
    | 'notImplemented'
    | 'notAuthenticated'
    | 'network'
    | 'httpStatus'
    | 'invalidResponse'
    | 'apiError'
    | 'shareUnavailable'
    | 'emptyShare'
    | 'rateLimited'

  readonly apiCode?: string | number
  readonly httpStatus?: number

  constructor(
    provider: CloudDriveProviderKind,
    code: CloudDriveProviderError['code'],
    message: string,
    meta: { apiCode?: string | number; httpStatus?: number } = {}
  ) {
    super(message)
    this.name = 'CloudDriveProviderError'
    this.provider = provider
    this.code = code
    if (meta.apiCode !== undefined) this.apiCode = meta.apiCode
    if (meta.httpStatus !== undefined) this.httpStatus = meta.httpStatus
  }
}

function prettyResolution(raw: string): string {
  const lower = raw.toLowerCase()
  switch (lower) {
    case '4k':
    case 'uhd':
    case '2160p':
      return '4K'
    case '2k':
    case 'qhd':
    case '1440p':
      return '2K'
    case 'super':
      return 'Super'
    case 'high':
    case 'fhd':
    case '1080p':
      return '1080P'
    case 'normal':
    case 'hd':
      return '720P'
    case '720p':
      return '720P'
    case 'low':
    case 'ld':
      return 'LOW'
    case 'sd':
    case '480p':
      return '480P'
    default:
      return raw
  }
}

export function makeCloudDriveQualityLabel(input: {
  resolution?: string
  width?: number
  height?: number
  codec?: string
  format: string
  url?: string
}): string {
  const parts: string[] = []
  if (input.resolution) parts.push(prettyResolution(input.resolution))
  if (input.width && input.height && input.width > 0 && input.height > 0) {
    parts.push(`${input.width}×${input.height}`)
  }
  if (input.codec) parts.push(input.codec.toUpperCase())
  const lowerFormat = input.format.toLowerCase()
  let ext = ''
  if (input.url) {
    try {
      const pathname = new URL(input.url).pathname
      const last = pathname.split('/').pop() ?? ''
      const dot = last.lastIndexOf('.')
      ext = dot > 0 ? last.slice(dot + 1).toLowerCase() : ''
    } catch {
      ext = ''
    }
  }
  if (lowerFormat.includes('m3u8') || ext === 'm3u8') parts.push('HLS')
  else if (lowerFormat.includes('mp4') || ext === 'mp4') parts.push('MP4')
  return parts.join(' · ')
}

export const CLOUD_DRIVE_VIDEO_EXTENSIONS = new Set([
  'mp4',
  'mkv',
  'mov',
  'm4v',
  'avi',
  'flv',
  'ts',
  'm2ts',
  'webm',
  'wmv',
  'rmvb',
  'rm',
  'mpg',
  'mpeg',
  '3gp'
])

export function isCloudDriveVideo(fileName: string, formatType: string, category?: number): boolean {
  if ((category ?? 0) === 1) return true
  if (formatType.toLowerCase().startsWith('video/')) return true
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0) return false
  return CLOUD_DRIVE_VIDEO_EXTENSIONS.has(fileName.slice(dot + 1).toLowerCase())
}

export function mediaFormatForCloudPlayback(
  info: Pick<CloudDrivePlaybackInfo, 'url' | 'format'>
): MediaFormat {
  const format = (info.format || '').toLowerCase()
  let ext = ''
  try {
    const last = new URL(info.url).pathname.split('/').pop() ?? ''
    const dot = last.lastIndexOf('.')
    ext = dot > 0 ? last.slice(dot + 1).toLowerCase() : ''
  } catch {
    ext = ''
  }
  if (format.includes('m3u8') || ext === 'm3u8') return { kind: 'm3u8' }
  if (
    format.includes('mp4') ||
    format.includes('mov') ||
    ext === 'mp4' ||
    ext === 'm4v' ||
    ext === 'mov'
  ) {
    return { kind: 'mp4' }
  }
  return classifyMediaURL(info.url)
}

/**
 * Honest, user-facing note about official public-share preview limits.
 * Implementations never login, save/transfer, write or delete cloud files.
 */
export function cloudPreviewNotice(provider: CloudDriveProviderKind): string {
  switch (provider) {
    case 'quark':
      return '夸克网盘公开分享仅使用官方匿名预览接口，实际可播放时长以返回的播放列表为准（历史上多为约 2 分钟预览）；不登录、不转存、不写入或删除网盘文件。'
    case 'aliyun':
      return '阿里云盘公开分享仅使用官方匿名只读接口，实际可播放时长以返回的播放列表为准；本应用不使用账号令牌获取额外权限，也不执行转存、保存、写入或删除操作。'
    case 'uc':
      return 'UC 网盘公开分享预览时长因文件而异（部分约 2 分钟，部分较完整，以实际播放列表为准）；不登录、不转存、不写入或删除网盘文件。'
  }
}

export function cloudProviderLabel(provider: CloudDriveProviderKind): string {
  return CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES[provider]
}
