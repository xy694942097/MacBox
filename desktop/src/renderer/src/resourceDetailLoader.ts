import type { CMSVideoDetail } from '../../core/cmsModels'
import type { PlaybackHistoryEntry } from '../../core/playbackHistory'
import type { CMSDetailQuery } from '../../shared/ipc'
import { toErrorMessage } from './utils'

interface DetailLoadOptions extends CMSDetailQuery {
  resume?: PlaybackHistoryEntry
  isActive?: () => boolean
}

interface DetailLoadCallbacks {
  onStart: () => void
  onSuccess: (detail: CMSVideoDetail) => void
  onError: (message: string) => void
  onFinish: () => void
}

/** Refuse to resume a different line or episode when the upstream detail changed. */
export function validateResumeTarget(detail: CMSVideoDetail, entry: PlaybackHistoryEntry): void {
  const source = detail.playSources[entry.sourceIndex]
  if (!source || source.name.trim() !== entry.sourceName.trim()) {
    throw new Error(`原线路“${entry.sourceName}”已变化，未播放其他线路。`)
  }
  const episode = source.episodes[entry.episodeIndex]
  if (!episode || episode.title.trim() !== entry.episodeTitle.trim()) {
    throw new Error(`原选集“${entry.episodeTitle}”已变化或下线，未播放其他选集。`)
  }
}

/** Serializes detail loads so an older response cannot replace the latest selection. */
export class ResourceDetailLoader {
  private latestRequest = 0

  constructor(private readonly fetchDetail: (query: CMSDetailQuery) => Promise<CMSVideoDetail>) {}

  async load(options: DetailLoadOptions, callbacks: DetailLoadCallbacks): Promise<void> {
    const request = ++this.latestRequest
    const isCurrent = () => request === this.latestRequest && (options.isActive?.() ?? true)
    callbacks.onStart()
    try {
      const { siteId, videoId, videoName } = options
      const detail = await this.fetchDetail({ siteId, videoId, videoName })
      if (!isCurrent()) return
      if (options.resume) validateResumeTarget(detail, options.resume)
      callbacks.onSuccess(detail)
    } catch (error) {
      if (!isCurrent()) return
      const prefix = options.resume ? '无法快速续播：' : ''
      callbacks.onError(`${prefix}${toErrorMessage(error)}`)
    } finally {
      if (isCurrent()) callbacks.onFinish()
    }
  }
}
