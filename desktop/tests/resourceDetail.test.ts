import { describe, expect, it, vi } from 'vitest'
import type { CMSVideoDetail } from '../src/core/cmsModels'
import type { CloudDriveProviderKind, CloudDriveShareListing } from '../src/core/cloudDrive'
import type { HttpClient } from '../src/core/http'
import { describePlaybackResource } from '../src/core/playbackResource'
import { parseResourceDetail } from '../src/core/resourceDetailParsing'
import { WoggClient, WoggEpisodeURL } from '../src/core/wogg'

function shareListing(
  provider: CloudDriveProviderKind,
  shareID: string,
  title: string
): CloudDriveShareListing {
  return {
    provider,
    shareID,
    title,
    skippedDirectoryCount: 0,
    files: ['第1集.mp4', '第2集.mkv'].map((fileName, index) => ({
      provider,
      fileID: `${shareID}-file-${index + 1}`,
      fileName,
      isDirectory: false,
      isVideo: true,
      relativePath: fileName,
      parentID: 'root',
      fileToken: `fixture-token-${index + 1}`,
      driveID: 'fixture-drive'
    }))
  }
}

describe('ResourceDetail playback catalog', () => {
  it('keeps multiple lines and episodes, with playback media types decided per episode', () => {
    const detail = parseResourceDetail(JSON.stringify({
      list: [{
        vod_id: 101,
        vod_name: '星海航线',
        vod_content: '<p>第一段</p><p>第二段</p>',
        vod_play_from: 'm3u8$$$mp4',
        vod_play_url:
          '第1集$https://cdn.example.test/01.m3u8#第2集$https://cdn.example.test/02.mp4$$$' +
          '备用1$https://backup.example.test/01.m3u8#备用2$https://backup.example.test/02.mp4'
      }]
    }))

    expect(detail.content).toBe('第一段\n第二段')
    expect(detail.playSources.map((source) => source.name)).toEqual(['m3u8', 'mp4'])
    expect(detail.playSources.map((source) => source.episodes.map((episode) => episode.title))).toEqual([
      ['第1集', '第2集'],
      ['备用1', '备用2']
    ])
    for (const source of detail.playSources) {
      expect(source.episodes.map((episode) => episode.id)).toEqual([0, 1])
      expect(source.episodes.map((episode) =>
        describePlaybackResource(episode.rawURL, 'appleCMSJSON').kind
      )).toEqual(['hls', 'mp4'])
    }

    // Existing IPC/persistence consumers can continue to use the CMS alias.
    const legacyDetail: CMSVideoDetail = detail
    expect(legacyDetail).toBe(detail)
  })

  it('keeps every Wogg share as a separate play source across and within providers', async () => {
    const html = `
      <h1 class="page-title">古乐</h1>
      <button data-clipboard-text="https://pan.quark.cn/s/quarkOne"></button>
      <button data-clipboard-text="https://pan.quark.cn/s/quarkTwo"></button>
      <button data-clipboard-text="https://www.aliyundrive.com/s/aliyunOne"></button>
      <button data-clipboard-text="https://drive.uc.cn/s/ucOne"></button>
    `
    const httpClient: HttpClient = {
      async send(request) {
        expect(request.url).toBe('https://wogg.example.test/voddetail/42.html')
        return { status: 200, body: new TextEncoder().encode(html) }
      }
    }
    const client = new WoggClient(httpClient, 'https://wogg.example.test')
    vi.spyOn(client.quark, 'loadShareListing').mockImplementation(async (shareID) =>
      shareListing('quark', shareID, shareID === 'quarkOne' ? '古乐一' : '古乐二')
    )
    vi.spyOn(client.aliyun, 'loadShareListing').mockImplementation(async (shareID) =>
      shareListing('aliyun', shareID, '阿里分享')
    )
    vi.spyOn(client.uc, 'loadShareListing').mockImplementation(async (shareID) =>
      shareListing('uc', shareID, 'UC分享')
    )

    const detail = await client.fetchDetail('42')

    expect(detail.summary.name).toBe('古乐')
    expect(detail.playSources.map((source) => source.name)).toEqual([
      '夸克网盘 · 古乐一',
      '夸克网盘 · 古乐二',
      '阿里云盘 · 阿里分享',
      'UC网盘 · UC分享'
    ])
    expect(detail.playSources.map((source) => source.id)).toEqual([0, 1, 2, 3])

    const expectedShares = [
      { provider: 'quark', shareID: 'quarkOne' },
      { provider: 'quark', shareID: 'quarkTwo' },
      { provider: 'aliyun', shareID: 'aliyunOne' },
      { provider: 'uc', shareID: 'ucOne' }
    ]
    detail.playSources.forEach((source, sourceIndex) => {
      expect(source.episodes.map((episode) => episode.title)).toEqual(['第1集', '第2集'])
      expect(source.episodes.map((episode) => episode.id)).toEqual([0, 1])
      for (const episode of source.episodes) {
        // Provider identity comes from the episode URL, not duplicated source metadata.
        expect(WoggEpisodeURL.parse(episode.rawURL)).toMatchObject(expectedShares[sourceIndex])
        expect(describePlaybackResource(episode.rawURL, 'woggCloud')).toMatchObject({
          resolution: 'deferred',
          kind: 'cloudDrive'
        })
      }
    })
  })
})
