import type { WebContents } from 'electron'
import type { ResolvedPlaybackView } from '../shared/ipc'
import {
  cloudPreviewNotice,
  cloudProviderLabel,
  mediaFormatForCloudPlayback,
  type CloudDrivePlaybackInfo,
  type CloudDrivePlaybackOptions
} from '../core'
import type { CloudAuthManager } from './cloudAuth'
import type { CloudMediaRequestAuthorizer } from './cloudMediaRequestAuthorizer'
import { describePlaybackResource } from '../core/playbackResource'
import { shouldRemuxCloudPlayback, type MediaRemuxService } from './mediaRemux'
import type { SourceLocator } from './sourceLocator'
import type { SourceRuntimeServices } from './sourceRuntime'
import {
  beginSpiderPlaybackResolution,
  clearSpiderPlaybackHeaders,
  destroySpiderPlaybackHeaders,
  registerSpiderPlaybackHeaders,
  resolveSpiderPlaybackProxyURL
} from './spiderPlaybackHeaders'
import type { TemporaryPlaybackSessions } from './temporaryPlayback'
import { optionalString } from './validation'

export interface PlaybackQuery {
  siteId: string
  rawUrl: string
  flag?: unknown
  videoId?: unknown
}

interface PlaybackResolverDependencies {
  locator: SourceLocator
  services: SourceRuntimeServices
  cloudAuth: CloudAuthManager
  temporaryPlayback: TemporaryPlaybackSessions
  cloudMediaRequests: CloudMediaRequestAuthorizer
  mediaRemux: MediaRemuxService | undefined
}

/** Owns playback resolution, per-window tickets and temporary playback cleanup. */
export class PlaybackResolver {
  private readonly monitoredSpiderSenders = new WeakSet<WebContents>()

  constructor(private readonly deps: PlaybackResolverDependencies) {}

  async resolve(query: PlaybackQuery, sender: WebContents): Promise<ResolvedPlaybackView> {
    const { siteId, rawUrl } = query
    const site = this.deps.locator.resolveSite(siteId)
    const resource = describePlaybackResource(rawUrl, site.compatibility.kind)
    const playbackGeneration = this.beginPlayback(sender)
    if (resource.kind === 'jsSpider') {
      const flag = optionalString(query.flag, 300) ?? ''
      const videoId = optionalString(query.videoId, 200)
      const playback = await this.deps.services.jsSpider.play(
        this.deps.locator.resolveJSSpiderTarget(siteId),
        flag,
        rawUrl,
        videoId
      )
      registerSpiderPlaybackHeaders(sender.id, playbackGeneration, playback.url, playback.headers)
      return {
        provider: 'jsSpider',
        url: await resolveSpiderPlaybackProxyURL(sender.id, playbackGeneration),
        format: playback.format,
        qualityLabel: 'Spider 解析',
        officialPreviewNotice: ''
      }
    }
    if (resource.kind === 'androidSpider') {
      const flag = optionalString(query.flag, 300) ?? ''
      const videoId = optionalString(query.videoId, 200)
      const playback = await this.deps.services.cspSpider.play(
        this.deps.locator.resolveCspSpiderTarget(siteId),
        flag,
        rawUrl,
        videoId
      )
      registerSpiderPlaybackHeaders(sender.id, playbackGeneration, playback.url, playback.headers)
      return {
        provider: 'androidSpider',
        url: await resolveSpiderPlaybackProxyURL(sender.id, playbackGeneration),
        format: playback.format,
        qualityLabel: 'Android Spider 解析',
        officialPreviewNotice: ''
      }
    }
    if (resource.kind === 'pythonSpider') {
      const flag = optionalString(query.flag, 300) ?? ''
      const videoId = optionalString(query.videoId, 200)
      const playback = await this.deps.services.pythonSpider.play(
        this.deps.locator.resolvePythonSpiderTarget(siteId),
        flag,
        rawUrl,
        videoId
      )
      registerSpiderPlaybackHeaders(sender.id, playbackGeneration, playback.url, playback.headers)
      return {
        provider: 'pythonSpider',
        url: await resolveSpiderPlaybackProxyURL(sender.id, playbackGeneration),
        format: playback.format,
        qualityLabel: 'Python Spider 解析',
        officialPreviewNotice: ''
      }
    }
    if (resource.kind === 'huyaLive') {
      // The temporary line URL is resolved here and only kept in renderer memory.
      const resolved = await this.deps.services.huya.resolvePlayback(rawUrl)
      return {
        provider: 'huya',
        url: resolved.url,
        format: resolved.format,
        qualityLabel: resolved.qualityLabel,
        isLive: resolved.isLive,
        officialPreviewNotice: ''
      }
    }
    this.deps.locator.resolveWoggSiteId(siteId)
    if (!rawUrl.toLowerCase().startsWith('wogg://')) {
      throw new Error('仅支持解析玩偶哥哥云盘选集地址')
    }
    const options: CloudDrivePlaybackOptions = rawUrl.toLowerCase().startsWith('wogg://quark/')
      ? await this.deps.cloudAuth.getQuarkPlaybackOptions()
      : await this.deps.cloudAuth.getAliyunPlaybackOptions()
    const info = await this.deps.services.wogg.resolveEpisodePlayback(rawUrl, options)
    return this.presentPlayback(info, sender.id)
  }

  clear(senderID: number): void {
    this.deps.mediaRemux?.revokeOwner(senderID)
    clearSpiderPlaybackHeaders(senderID)
  }

  async cleanupTemporaryPlayback(sessionID: string) {
    try {
      return await this.deps.temporaryPlayback.cleanup(sessionID)
    } finally {
      this.deps.mediaRemux?.revoke(sessionID)
      this.deps.cloudMediaRequests.revoke(sessionID)
    }
  }

  private beginPlayback(sender: WebContents): number {
    this.deps.mediaRemux?.revokeOwner(sender.id)
    if (!this.monitoredSpiderSenders.has(sender)) {
      this.monitoredSpiderSenders.add(sender)
      sender.once('destroyed', () => {
        this.deps.mediaRemux?.revokeOwner(sender.id)
        destroySpiderPlaybackHeaders(sender.id)
      })
    }
    return beginSpiderPlaybackResolution(sender.id)
  }

  private async presentPlayback(info: CloudDrivePlaybackInfo, ownerID: number): Promise<ResolvedPlaybackView> {
    const temporaryView = this.deps.temporaryPlayback.register(info)
    const format = mediaFormatForCloudPlayback(info)
    let resolvedFormat = format
    const display = cloudProviderLabel(info.provider)
    let qualityLabel =
      info.qualityLabel ||
      (info.width && info.height
        ? `${info.width}×${info.height}`
        : `${display}在线播放`)
    let url = info.url
    let notice = info.notice ?? cloudPreviewNotice(info.provider)
    if (shouldRemuxCloudPlayback(info) && format.kind === 'unsupported') {
      if (!this.deps.mediaRemux) {
        format.reason = '当前安装包缺少 FFmpeg/FFprobe 组件，无法对 MKV 进行无损转封装'
      } else {
        try {
          const remux = await this.deps.mediaRemux.createSession(
            info.url,
            info.mediaRequestHeaders ?? {},
            ownerID,
            temporaryView?.sessionID
          )
          url = remux.url
          resolvedFormat = { kind: 'remux' }
          qualityLabel += ' · 无损转封装'
          notice += ' MKV 中的 H.264/AAC 仅转封装为 fMP4，不重新编码或降低画质；内嵌 ASS/SSA 字幕和额外音轨暂不显示。'
        } catch (error) {
          if (temporaryView) await this.deps.temporaryPlayback.cleanup(temporaryView.sessionID).catch(() => undefined)
          throw error
        }
      }
    } else if (temporaryView && info.mediaRequestHeaders) {
      try {
        this.deps.cloudMediaRequests.authorize(temporaryView.sessionID, info.url, info.mediaRequestHeaders)
      } catch (error) {
        void this.deps.temporaryPlayback.cleanup(temporaryView.sessionID).catch(() => undefined)
        throw error
      }
    }
    const view: ResolvedPlaybackView = {
      provider: info.provider,
      url,
      format: resolvedFormat,
      qualityLabel,
      officialPreviewNotice: notice
    }
    if (info.resolution !== undefined) view.resolution = info.resolution
    if (info.width !== undefined) view.width = info.width
    if (info.height !== undefined) view.height = info.height
    if (info.duration !== undefined) view.duration = info.duration
    if (info.size !== undefined) view.size = info.size
    if (info.codec !== undefined) view.codec = info.codec
    if (info.right !== undefined) view.right = info.right
    if (info.transcodingStatus !== undefined) view.transcodingStatus = info.transcodingStatus
    if (temporaryView !== undefined) view.temporaryPlayback = temporaryView
    return view
  }
}
