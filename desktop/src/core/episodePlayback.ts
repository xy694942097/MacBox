import { huyaEpisodeFormat } from './huya'
import type { MediaFormat } from './media'
import { describePlaybackResource, type PlaybackResource } from './playbackResource'
import type { SiteCompatibility } from './tvbox'

export interface EpisodePlaybackDescription {
  resource: PlaybackResource
  playable: boolean
  tooltip: string
  /** Deferred Spider and cloud resources do not have a format until playback is resolved. */
  format?: MediaFormat
}

/** One episode contract for both the detail grid and the player drawer. */
export function describeEpisodePlayback(
  rawURL: string,
  sourceKind: SiteCompatibility['kind']
): EpisodePlaybackDescription {
  const resource = describePlaybackResource(rawURL, sourceKind)
  if (resource.resolution === 'ready') {
    return { resource, playable: true, tooltip: rawURL, format: resource.format }
  }
  if (resource.resolution === 'unsupported') {
    return { resource, playable: false, tooltip: resource.reason, format: resource.format }
  }
  if (resource.kind === 'huyaLive') {
    return {
      resource,
      playable: true,
      tooltip: '播放时获取虎牙公开直播地址',
      format: huyaEpisodeFormat(rawURL)
    }
  }
  return {
    resource,
    playable: true,
    tooltip: resource.kind === 'cloudDrive'
      ? '云盘公开分享选集，播放时解析临时播放地址'
      : '播放时由已启用的 Spider 解析公开播放地址'
  }
}
