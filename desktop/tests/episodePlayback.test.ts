import { describe, expect, it } from 'vitest'
import { describeEpisodePlayback } from '../src/core/episodePlayback'
import { WoggEpisodeURL } from '../src/core/wogg'

describe('episode playback presentation', () => {
  it.each([
    { name: 'MP4', rawURL: 'https://media.example.test/episode.mp4?token=fixture', format: { kind: 'mp4' } },
    { name: 'HLS', rawURL: 'https://media.example.test/episode.m3u8', format: { kind: 'm3u8' } },
    { name: 'FLV', rawURL: 'https://media.example.test/episode.flv', format: { kind: 'flv' } }
  ])('keeps a direct $name episode ready with its real format', ({ rawURL, format }) => {
    const episode = describeEpisodePlayback(rawURL, 'appleCMSJSON')

    expect(episode).toMatchObject({
      playable: true,
      tooltip: rawURL,
      format,
      resource: { resolution: 'ready', format }
    })
  })

  it('disables unsupported media and exposes the same reason used by the grid', () => {
    const episode = describeEpisodePlayback('https://media.example.test/episode.mkv', 'appleCMSJSON')

    expect(episode.playable).toBe(false)
    expect(episode.format).toMatchObject({ kind: 'unsupported' })
    expect(episode.tooltip).toContain('暂不支持 .mkv')
    expect(episode.resource).toMatchObject({
      resolution: 'unsupported',
      reason: episode.tooltip,
      format: episode.format
    })
  })

  it('keeps Wogg shares deferred without inventing a media format', () => {
    const rawURL = WoggEpisodeURL.make('share-q', 'file-q', 'token-q', 'root', '01.mp4')
    const episode = describeEpisodePlayback(rawURL, 'woggCloud')

    expect(episode).toMatchObject({
      playable: true,
      tooltip: '云盘公开分享选集，播放时解析临时播放地址',
      resource: { resolution: 'deferred', kind: 'cloudDrive', rawURL }
    })
    expect(episode.format).toBeUndefined()
  })

  it.each(['jsSpider', 'androidSpider', 'pythonSpider'] as const)(
    'treats an opaque %s episode as deferred instead of unsupported',
    (sourceKind) => {
      const rawURL = 'spider://opaque/episode-1'
      const episode = describeEpisodePlayback(rawURL, sourceKind)

      expect(episode).toMatchObject({
        playable: true,
        tooltip: '播放时由已启用的 Spider 解析公开播放地址',
        resource: { resolution: 'deferred', kind: sourceKind, rawURL }
      })
      expect(episode.format).toBeUndefined()
    }
  )

  it.each([
    { name: 'typed HLS', rawURL: 'huya://hls/HS/123456', format: { kind: 'm3u8' } },
    { name: 'default HLS', rawURL: 'huya://123456', format: { kind: 'm3u8' } },
    { name: 'FLV', rawURL: 'huya://flv/TX/123456', format: { kind: 'flv' } }
  ])('keeps Huya $name format and deferred live guidance', ({ rawURL, format }) => {
    const episode = describeEpisodePlayback(rawURL, 'huyaLive')

    expect(episode).toMatchObject({
      playable: true,
      tooltip: '播放时获取虎牙公开直播地址',
      format,
      resource: { resolution: 'deferred', kind: 'huyaLive', rawURL }
    })
  })
})
