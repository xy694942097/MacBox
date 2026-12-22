/**
 * Typed, restricted IPC contract between main, preload and renderer.
 * Only these high-level operations are exposed; renderer never gets raw
 * ipcRenderer, Node, filesystem or shell access.
 */

import type {
  CMSCategory,
  CMSPage,
  CMSVideoDetail,
  DanmakuQuery,
  DanmakuResult,
  CloudDriveProviderKind,
  MediaFormat,
  PlaybackHistoryEntry,
  PlaybackPreferences,
  PlaybackPreferencesPatch,
  PlaybackProgressInput,
  ScopedSearchResult,
  SearchHistoryEntry,
  SiteCompatibility,
  SourceLibraryPreferences,
  SourceLibraryPreferencesPatch
} from '../core'

export const IPC_CHANNELS = {
  bootstrap: 'macbox:app:bootstrap',
  addRemoteConfig: 'macbox:config:add-remote',
  importLocalConfig: 'macbox:config:import-local',
  refreshConfigs: 'macbox:config:refresh',
  refreshConfig: 'macbox:config:refresh-one',
  setConfigEnabled: 'macbox:config:set-enabled',
  removeConfig: 'macbox:config:remove',
  updatePreferences: 'macbox:preferences:update',
  updatePlaybackPreferences: 'macbox:playback:preferences:update',
  recordSearch: 'macbox:history:search:record',
  removeSearchHistory: 'macbox:history:search:remove',
  clearSearchHistory: 'macbox:history:search:clear',
  savePlaybackProgress: 'macbox:history:playback:save',
  removePlaybackHistory: 'macbox:history:playback:remove',
  clearPlaybackHistory: 'macbox:history:playback:clear',
  selectSite: 'macbox:site:select',
  setSpiderEnabled: 'macbox:site:spider-enabled',
  cmsCategories: 'macbox:cms:categories',
  cmsVideos: 'macbox:cms:videos',
  cmsSearch: 'macbox:cms:search',
  cmsSearchScoped: 'macbox:cms:search-scoped',
  cancelScopedSearch: 'macbox:cms:search-scoped-cancel',
  cmsDetail: 'macbox:cms:detail',
  cmsResolvePlayback: 'macbox:cms:resolve-playback',
  cmsClearSpiderPlayback: 'macbox:cms:clear-spider-playback',
  cmsPoster: 'macbox:cms:poster',
  danmakuLoad: 'macbox:danmaku:load',
  danmakuCancel: 'macbox:danmaku:cancel',
  cacheStats: 'macbox:cache:stats',
  clearCache: 'macbox:cache:clear',
  cloudAuthStatus: 'macbox:cloud:auth-status',
  cloudQuarkQrStart: 'macbox:cloud:quark-qr-start',
  cloudQuarkQrPoll: 'macbox:cloud:quark-qr-poll',
  cloudQuarkQrCancel: 'macbox:cloud:quark-qr-cancel',
  cloudQuarkLogout: 'macbox:cloud:quark-logout',
  cloudAliyunQrStart: 'macbox:cloud:aliyun-qr-start',
  cloudAliyunQrPoll: 'macbox:cloud:aliyun-qr-poll',
  cloudAliyunQrCancel: 'macbox:cloud:aliyun-qr-cancel',
  cloudAliyunLogout: 'macbox:cloud:aliyun-logout',
  cloudConfirmAliyunTransfer: 'macbox:cloud:confirm-aliyun-transfer',
  cloudCancelAliyunTransfer: 'macbox:cloud:cancel-aliyun-transfer',
  cloudCleanupTemporaryPlayback: 'macbox:cloud:cleanup-temporary-playback'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]

export interface SiteView {
  id: string
  configId: string
  configName: string
  key: string
  name: string
  type?: string
  api: string
  searchable: boolean
  quickSearch: boolean
  filterable: boolean
  compatibility: SiteCompatibility
  /** Present for JS Spider sources; false forbids loading any rule script. */
  spiderEnabled?: boolean
}

export interface ConfigView {
  id: string
  name: string
  /** Whole-configuration alias; populated by main when source aliases are available. */
  alias?: string
  author?: string
  kind: 'preset' | 'remote' | 'local' | 'repository'
  /** Original source kind; retained for repository containers so UI can show remote/local. */
  origin: 'preset' | 'remote' | 'local'
  enabled: boolean
  parentId?: string
  url?: string
  fileName?: string
  fetchedAt: string
  lastError?: string
  warnings: string[]
  siteCount: number
  supportedCount: number
  unsupportedCount: number
}

export interface PlaybackCapabilities {
  html5: {
    available: true
    hlsJs: true
    formats: string[]
  }
  libmpv: {
    available: boolean
    planned: boolean
    reason: string
  }
}

export interface AppBootstrap {
  configs: ConfigView[]
  sites: SiteView[]
  selectedSiteId?: string
  preferences: SourceLibraryPreferences
  playbackPreferences: PlaybackPreferences
  searchHistory: SearchHistoryEntry[]
  playbackHistory: PlaybackHistoryEntry[]
  stateWarning?: string
  playback: PlaybackCapabilities
}

export interface CMSVideosQuery {
  siteId: string
  categoryId?: string
  page: number
}

export interface CMSSearchQuery {
  siteId: string
  keyword: string
  page: number
}

export interface ScopedSearchQuery {
  sourceIds: string[]
  keyword: string
  page: number
}

export interface CMSDetailQuery {
  siteId: string
  videoId: string
}

export interface ResolvePlaybackQuery {
  siteId: string
  /** Raw episode URL from detail, e.g. wogg://quark/... */
  rawUrl: string
  /** JS Spider play() context. Ignored by native adapters. */
  flag?: string
  videoId?: string
}

export interface CMSPosterQuery {
  siteId: string
  url: string
}

export interface CMSPosterView {
  /** Base64 data URL for a cached public CMS poster image. */
  dataURL: string
}

export interface CacheStatsView {
  schemaVersion: number
  entries: number
  bytes: number
  maxBytes: number
  maxEntries: number
  maxEntryBytes: number
  metadataTtlMs: number
  posterTtlMs: number
  posterMaxBytes: number
  hits: number
  misses: number
  evictions: number
  expired: number
  corruptions: number
}

export interface TemporaryPlaybackView {
  sessionID: string
  provider: CloudDriveProviderKind
  fileID: string
  parentID: 'root'
  fileName: string
  size: number
}

export interface TemporaryPlaybackCleanupView {
  fileID: string
  state: 'trashed' | 'deleted' | 'notFound'
  message: string
}

export interface ResolvedPlaybackView {
  provider: CloudDriveProviderKind | 'huya' | 'jsSpider' | 'androidSpider'
  /** Temporary official playback URL. Kept in renderer memory, never logged. */
  url: string
  format: MediaFormat
  qualityLabel: string
  isLive?: boolean
  resolution?: string
  width?: number
  height?: number
  duration?: number
  size?: number
  codec?: string
  right?: string
  transcodingStatus?: string
  officialPreviewNotice: string
  temporaryPlayback?: TemporaryPlaybackView
}

/** Display-only challenge: no source IDs, credentials or signed URLs. */
export interface AliyunTransferChallengeView {
  challengeID: string
  fileName: string
  size: number
  expiresAt: string
}

export type CMSResolvePlaybackResult =
  | { type: 'playback'; playback: ResolvedPlaybackView }
  | { type: 'confirmationRequired'; challenge: AliyunTransferChallengeView }

export interface ConfirmAliyunTransferQuery {
  challengeID: string
  /** Repeated only to prove the challenge still belongs to this selection. */
  siteId: string
  rawUrl: string
}

export type CloudLoginProvider = 'quark' | 'aliyun'

export interface CloudProviderAuthView {
  provider: CloudLoginProvider
  displayName: string
  loggedIn: boolean
  configured: true
  /** ISO timestamp; never contains credential material. */
  savedAt?: string
  message?: string
}

export interface CloudAuthStatusView {
  quark: CloudProviderAuthView
  aliyun: CloudProviderAuthView
  /** No arbitrary file writes; one confirmed scoped copy may be created. */
  writeOperationsEnabled: false
  transferConfirmationRequired: true
  automaticTemporaryOriginal: false
}

export interface CloudQrLoginStartView {
  provider: CloudLoginProvider
  /** Official login URL to render locally; transient and never logged. */
  loginURL: string
  createdAt: string
  expiresInSeconds: number
  instructions: string
}

export interface CloudQrLoginPollView {
  provider: CloudLoginProvider
  state: 'waiting' | 'scanned' | 'authorized' | 'expired'
  message: string
  savedAt?: string
}

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string }

export interface MacBoxBridge {
  bootstrap(): Promise<AppBootstrap>
  addRemoteConfig(url: string, alias?: string): Promise<AppBootstrap>
  importLocalConfig(): Promise<AppBootstrap>
  refreshConfigs(): Promise<AppBootstrap>
  refreshConfig(configId: string): Promise<AppBootstrap>
  setConfigEnabled(configId: string, enabled: boolean): Promise<AppBootstrap>
  removeConfig(configId: string): Promise<AppBootstrap>
  updatePreferences(patch: SourceLibraryPreferencesPatch): Promise<AppBootstrap>
  updatePlaybackPreferences(patch: PlaybackPreferencesPatch): Promise<AppBootstrap>
  recordSearch(keyword: string): Promise<AppBootstrap>
  removeSearchHistory(keyword: string): Promise<AppBootstrap>
  clearSearchHistory(): Promise<AppBootstrap>
  savePlaybackProgress(progress: PlaybackProgressInput): Promise<AppBootstrap>
  removePlaybackHistory(id: string): Promise<AppBootstrap>
  clearPlaybackHistory(): Promise<AppBootstrap>
  selectSite(siteId: string | null): Promise<AppBootstrap>
  setSpiderEnabled(siteId: string, enabled: boolean): Promise<AppBootstrap>
  cmsCategories(siteId: string): Promise<CMSCategory[]>
  cmsVideos(query: CMSVideosQuery): Promise<CMSPage>
  cmsSearch(query: CMSSearchQuery): Promise<CMSPage>
  cmsSearchScoped(query: ScopedSearchQuery): Promise<ScopedSearchResult>
  cancelScopedSearch(): Promise<void>
  cmsDetail(query: CMSDetailQuery): Promise<CMSVideoDetail>
  cmsResolvePlayback(query: ResolvePlaybackQuery): Promise<CMSResolvePlaybackResult>
  cmsClearSpiderPlayback(): Promise<void>
  cmsPoster(query: CMSPosterQuery): Promise<CMSPosterView>
  danmakuLoad(query: DanmakuQuery): Promise<DanmakuResult>
  danmakuCancel(): Promise<void>
  cacheStats(): Promise<CacheStatsView>
  clearCache(): Promise<CacheStatsView>
  cloudAuthStatus(): Promise<CloudAuthStatusView>
  cloudQuarkQrStart(): Promise<CloudQrLoginStartView>
  cloudQuarkQrPoll(): Promise<CloudQrLoginPollView>
  cloudQuarkQrCancel(): Promise<CloudAuthStatusView>
  cloudQuarkLogout(): Promise<CloudAuthStatusView>
  cloudAliyunQrStart(): Promise<CloudQrLoginStartView>
  cloudAliyunQrPoll(): Promise<CloudQrLoginPollView>
  cloudAliyunQrCancel(): Promise<CloudAuthStatusView>
  cloudAliyunLogout(): Promise<CloudAuthStatusView>
  cloudConfirmAliyunTransfer(query: ConfirmAliyunTransferQuery): Promise<ResolvedPlaybackView>
  cloudCancelAliyunTransfer(challengeID: string): Promise<void>
  cloudCleanupTemporaryPlayback(sessionID: string): Promise<TemporaryPlaybackCleanupView>
  readonly platform: string
}
