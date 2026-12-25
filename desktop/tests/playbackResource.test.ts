import { describe, expect, it } from 'vitest'
import type { CMSVideoDetail } from '../src/core/cmsModels'
import { describePlaybackResource } from '../src/core/playbackResource'
import type { SiteCompatibility } from '../src/core/tvbox'
import { WoggEpisodeURL } from '../src/core/wogg'

function detailWithEpisodes(rawURLs: string[]): CMSVideoDetail {
  return {
    summary: { id: 'mixed', name: 'Mixed resources' },
    playSources: [{
      id: 0,
      name: 'default',
      episodes: rawURLs.map((rawURL, id) => ({ id, title: `Episode ${id + 1}`, rawURL }))
    }]
  }
}

describe('playback resources', () => {
  it('selects MP4, HLS and FLV handling independently for episodes from one source', () => {
    const detail = detailWithEpisodes([
      'https://media.example.test/episode-1.mp4?token=fixture',
      'https://media.example.test/episode-2.m3u8',
      'https://media.example.test/episode-3.flv',
      'https://media.example.test/episode-4.mp4'
    ])

    const resources = detail.playSources[0].episodes.map((episode) =>
      describePlaybackResource(episode.rawURL, 'appleCMSJSON')
    )

    expect(resources.map((resource) => [resource.resolution, resource.kind])).toEqual([
      ['ready', 'mp4'],
      ['ready', 'hls'],
      ['ready', 'flv'],
      ['ready', 'mp4']
    ])
    expect(resources.map((resource) => resource.resolution === 'ready' ? resource.transport : undefined)).toEqual([
      'native',
      'hls',
      'flv',
      'native'
    ])
    expect(resources[0]).toMatchObject({
      url: 'https://media.example.test/episode-1.mp4?token=fixture',
      format: { kind: 'mp4' }
    })
    expect(resources[1]).toMatchObject({ format: { kind: 'm3u8' } })
  })

  it('distinguishes web pages and unsupported media without making them playable', () => {
    const web = describePlaybackResource('https://media.example.test/watch.HTML?episode=1', 'appleCMSJSON')
    const mkv = describePlaybackResource('https://media.example.test/episode.mkv', 'appleCMSJSON')

    expect(web).toMatchObject({ resolution: 'unsupported', kind: 'webPage' })
    expect(web.resolution === 'unsupported' && web.format.kind).toBe('unsupported')
    expect(web.resolution === 'unsupported' && web.reason).toContain('网页/iframe')
    expect(mkv).toMatchObject({ resolution: 'unsupported', kind: 'unsupported' })
    expect(mkv.resolution === 'unsupported' && mkv.reason).toContain('暂不支持 .mkv')
  })

  it('keeps cloud providers deferred per episode instead of fixing one provider on the source', () => {
    const detail = detailWithEpisodes([
      WoggEpisodeURL.make('share-q', 'file-q', 'token-q', 'root', '01.mp4'),
      WoggEpisodeURL.makeAliyun('share-a', 'file-a', 'drive-a', '02.mkv', '1234'),
      WoggEpisodeURL.makeUC('share-u', 'file-u', 'token-u', null, '03.mp4', '6666')
    ])

    const resources = detail.playSources[0].episodes.map((episode) =>
      describePlaybackResource(episode.rawURL, 'woggCloud')
    )

    expect(resources.map((resource) => [resource.resolution, resource.kind])).toEqual([
      ['deferred', 'cloudDrive'],
      ['deferred', 'cloudDrive'],
      ['deferred', 'cloudDrive']
    ])
    expect(detail.playSources[0].episodes.map((episode) => WoggEpisodeURL.parse(episode.rawURL)?.provider)).toEqual([
      'quark',
      'aliyun',
      'uc'
    ])
    expect(resources.map((resource) => resource.resolution === 'deferred' ? resource.rawURL : undefined)).toEqual(
      detail.playSources[0].episodes.map((episode) => episode.rawURL)
    )
  })

  it.each(['jsSpider', 'androidSpider', 'pythonSpider', 'huyaLive'] as const)(
    'preserves deferred %s priority over a cloud-looking opaque URL',
    (kind) => {
      const rawURL = WoggEpisodeURL.make('share-q', 'file-q', 'token-q', 'root', '01.mp4')
      expect(describePlaybackResource(rawURL, kind)).toEqual({
        resolution: 'deferred',
        kind,
        rawURL
      })
    }
  )

  it('defers an unclassified runtime kind instead of treating its URL as direct media', () => {
    const sourceKind = 'futureSpider' as unknown as SiteCompatibility['kind']
    const rawURL = 'https://media.example.test/episode.mp4'
    expect(describePlaybackResource(rawURL, sourceKind)).toEqual({
      resolution: 'deferred',
      kind: 'futureSpider',
      rawURL
    })
  })
})
