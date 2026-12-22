import { describe, expect, it } from 'vitest'
import {
  CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES,
  WoggEpisodeURL,
  classifyMediaURL,
  isCloudDriveVideo,
  isPlayableFormat,
  makeCloudDriveQualityLabel,
  mediaFormatBadge,
  resolveMediaURL
} from '../src/core'

describe('MediaURLResolver', () => {
  it('classifies direct MP4/M3U8/FLV and extension-less HTTP URLs', () => {
    expect(classifyMediaURL('https://cdn.example.com/a.mp4')).toEqual({ kind: 'mp4' })
    expect(classifyMediaURL('https://cdn.example.com/a.m3u8?token=1')).toEqual({ kind: 'm3u8' })
    expect(classifyMediaURL('https://cdn.example.com/live.flv?token=1')).toEqual({ kind: 'flv' })
    expect(classifyMediaURL('https://cdn.example.com/redirect')).toEqual({ kind: 'httpOther' })
    expect(mediaFormatBadge({ kind: 'mp4' })).toBe('MP4')
    expect(mediaFormatBadge({ kind: 'flv' })).toBe('FLV')
    expect(isPlayableFormat({ kind: 'm3u8' })).toBe(true)
    expect(isPlayableFormat({ kind: 'flv' })).toBe(true)
  })

  it('rejects MKV, iframe HTML pages and non-HTTP protocols upfront', () => {
    const mkv = classifyMediaURL('https://cdn.example.com/movie.mkv')
    expect(mkv.kind).toBe('unsupported')
    if (mkv.kind === 'unsupported') expect(mkv.reason).toContain('MKV'.toLowerCase())
    expect(mediaFormatBadge(mkv)).toBe('不支持')

    const html = classifyMediaURL('https://example.com/player.html?uri=abc')
    expect(html.kind).toBe('unsupported')
    if (html.kind === 'unsupported') expect(html.reason).toContain('iframe')

    const ftp = classifyMediaURL('ftp://cdn.example.com/a.mp4')
    expect(ftp.kind).toBe('unsupported')
    if (ftp.kind === 'unsupported') expect(ftp.reason).toContain('ftp')

    expect(classifyMediaURL('')).toMatchObject({ kind: 'unsupported' })
    expect(classifyMediaURL('not a url')).toMatchObject({ kind: 'unsupported' })
  })

  it('resolves playable URLs and reports reasons for failures', () => {
    const ok = resolveMediaURL('  https://cdn.example.com/a.m3u8  ')
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.url).toBe('https://cdn.example.com/a.m3u8')
      expect(ok.format).toEqual({ kind: 'm3u8' })
    }
    const bad = resolveMediaURL('https://cdn.example.com/a.mkv')
    expect(bad.ok).toBe(false)
  })
})

describe('Cloud drive provider contracts', () => {
  it('exposes provider kinds, display names and quality labels', () => {
    expect(CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES).toEqual({
      quark: '夸克网盘',
      aliyun: '阿里云盘',
      uc: 'UC网盘'
    })
    expect(
      makeCloudDriveQualityLabel({
        resolution: '1080p',
        width: 1920,
        height: 1080,
        codec: 'h264',
        format: 'application/vnd.apple.mpegurl',
        url: 'https://cdn.example.com/a.m3u8'
      })
    ).toBe('1080P · 1920×1080 · H264 · HLS')
    expect(isCloudDriveVideo('movie.mkv', 'application/octet-stream', 0)).toBe(true)
    expect(isCloudDriveVideo('note.txt', 'text/plain', 0)).toBe(false)
    expect(isCloudDriveVideo('x', 'video/mp4', 0)).toBe(true)
    expect(isCloudDriveVideo('x', 'text/plain', 1)).toBe(true)
  })

  it('encodes and parses wogg:// episode URLs for quark, aliyun and uc', () => {
    const quark = WoggEpisodeURL.make('share123', 'fid456', 'tok+/=', 'pdir1', '第01集.mp4')
    const parsedQuark = WoggEpisodeURL.parse(quark)
    expect(parsedQuark).toEqual({
      provider: 'quark',
      shareID: 'share123',
      fid: 'fid456',
      fidToken: 'tok+/=',
      pdirFID: 'pdir1',
      fileName: '第01集.mp4'
    })

    const aliyun = WoggEpisodeURL.makeAliyun('s1', 'f1', 'drive9', 'movie.mkv', 'abcd')
    expect(WoggEpisodeURL.parse(aliyun)).toEqual({
      provider: 'aliyun',
      shareID: 's1',
      fid: 'f1',
      fidToken: '',
      fileName: 'movie.mkv',
      driveID: 'drive9',
      passcode: 'abcd'
    })

    const uc = WoggEpisodeURL.makeUC('s2', 'f2', 'tok', null, 'ep.mp4', '6666')
    expect(WoggEpisodeURL.parse(uc)).toEqual({
      provider: 'uc',
      shareID: 's2',
      fid: 'f2',
      fidToken: 'tok',
      fileName: 'ep.mp4',
      passcode: '6666'
    })

    expect(WoggEpisodeURL.parse('wogg://quark/s/f')).toBeUndefined()
    expect(WoggEpisodeURL.parse('https://example.com')).toBeUndefined()
    expect(WoggEpisodeURL.parse('wogg://quark/onlyone?token=x')).toBeUndefined()
  })
})
