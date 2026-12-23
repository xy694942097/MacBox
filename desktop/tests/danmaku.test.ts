import { describe, expect, it } from 'vitest'
import {
  BilibiliDanmakuProvider,
  BoundedDanmakuCache,
  cleanDanmakuText,
  cleanMediaTitle,
  danmakuCommentY,
  danmakuRegion,
  danmakuStartIndex,
  extractEpisodeNumber,
  extractSeasonNumber,
  isDanmakuTimelineJump,
  normalizeDanmakuTitle,
  parseBilibiliDanmakuXML,
  scoreDanmakuCandidate,
  selectDanmakuEpisode,
  type DanmakuItem
} from '../src/core/danmaku'
import type { HttpClient, HttpRequestInit } from '../src/core/http'

function response(body: string): { status: number; body: Uint8Array } {
  return { status: 200, body: new TextEncoder().encode(body) }
}

describe('danmaku text and XML sanitization', () => {
  it('keeps remote comments as bounded plain text and removes controls', () => {
    expect(cleanDanmakuText('  hello\n world\u0000  ')).toBe('hello world')
    expect(cleanDanmakuText('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>')
    expect(cleanDanmakuText('x'.repeat(300))).toHaveLength(160)
    expect(cleanDanmakuText('\n\u0000')).toBeUndefined()
  })

  it('parses timestamps, colors and modes, decodes XML and drops invalid entries', () => {
    const items = parseBilibiliDanmakuXML(`<?xml version="1.0"?><i>
      <d p="12.5,1,25,16777215,0,0,x,1">A &lt;tag&gt; &amp; B</d>
      <d p="1,5,25,255,0,0,x,1">顶部</d>
      <d p="2,4,25,0,0,0,x,1">底部</d>
      <d p="-2,1,25,0,0,0,x,1">bad time</d>
      <d p="3,1,25,0,0,0,x,1"> </d>
    </i>`)
    expect(items).toEqual([
      { time: 1, text: '顶部', color: '#0000ff', mode: 'top' },
      { time: 2, text: '底部', color: '#000000', mode: 'bottom' },
      { time: 12.5, text: 'A <tag> & B', color: '#ffffff', mode: 'scroll' }
    ])
  })
})

describe('danmaku display region', () => {
  it('uses 10, 20 and 50 percent of the video height', () => {
    expect(danmakuRegion(1000, 0.1, 'top')).toEqual({ top: 0, height: 100 })
    expect(danmakuRegion(1000, 0.2, 'top')).toEqual({ top: 0, height: 200 })
    expect(danmakuRegion(1000, 0.5, 'top')).toEqual({ top: 0, height: 500 })
  })

  it('attaches the selected region to the bottom without changing its height', () => {
    expect(danmakuRegion(1000, 0.1, 'bottom')).toEqual({ top: 900, height: 100 })
    expect(danmakuRegion(1000, 0.5, 'bottom')).toEqual({ top: 500, height: 500 })
  })

  it('keeps scrolling, top-fixed and bottom-fixed comments inside the region', () => {
    const region = danmakuRegion(1000, 0.2, 'bottom')
    expect(danmakuCommentY(region, 0, 20, 'scroll')).toBe(810)
    expect(danmakuCommentY(region, 0, 20, 'top')).toBe(810)
    expect(danmakuCommentY(region, 0, 20, 'bottom')).toBe(990)
  })
})

describe('title and episode matching', () => {
  it('cleans media decorations and applies finite traditional aliases', () => {
    expect(cleanMediaTitle('凡人修仙传 S01E02 1080p WEB-DL.mp4')).toBe('凡人修仙传')
    expect(normalizeDanmakuTitle('凡人修仙傳 第二季')).toBe(normalizeDanmakuTitle('凡人修仙传'))
    expect(extractSeasonNumber('某影片', 'S02E03')).toBe(2)
    expect(extractEpisodeNumber('第 12 集', 1)).toBe(12)
    expect(extractEpisodeNumber('S02E08', 1)).toBe(8)
  })

  it('prefers exact titles and the requested season', () => {
    expect(scoreDanmakuCandidate('凡人修仙传', '凡人修仙传')).toBeGreaterThan(
      scoreDanmakuCandidate('凡人修仙传', '凡人修仙传 特别篇')
    )
    expect(scoreDanmakuCandidate('某影片', '某影片 第二季', 2)).toBeGreaterThan(
      scoreDanmakuCandidate('某影片', '某影片', 2)
    )
    expect(scoreDanmakuCandidate('完全不同的标题', '凡人修仙传')).toBe(-1)
  })

  it('selects explicit episode numbers before positional fallback', () => {
    const episodes = [{ title: '预告' }, { title: '1', longTitle: '启程' }, { title: '2', longTitle: '同行' }]
    expect(selectDanmakuEpisode(episodes, 2)).toBe(2)
    expect(selectDanmakuEpisode(episodes, 4)).toBe(3)
  })
})

describe('timeline and bounded cache', () => {
  const items: DanmakuItem[] = [
    { time: 1, text: 'a', color: '#fff', mode: 'scroll' },
    { time: 4, text: 'b', color: '#fff', mode: 'scroll' },
    { time: 4.5, text: 'c', color: '#fff', mode: 'scroll' },
    { time: 8, text: 'd', color: '#fff', mode: 'scroll' }
  ]

  it('finds deterministic insertion points for load and seek', () => {
    expect(danmakuStartIndex(items, 0)).toBe(0)
    expect(danmakuStartIndex(items, 4)).toBe(1)
    expect(danmakuStartIndex(items, 5)).toBe(3)
    expect(danmakuStartIndex(items, 99)).toBe(4)
    expect(isDanmakuTimelineJump(10, 2)).toBe(true)
    expect(isDanmakuTimelineJump(10, 12)).toBe(true)
    expect(isDanmakuTimelineJump(10, 10)).toBe(false)
    expect(isDanmakuTimelineJump(10, 10.016)).toBe(false)
  })

  it('expires entries and evicts the least recently used entry', () => {
    let now = 100
    const cache = new BoundedDanmakuCache<string>(2, 50, () => now)
    cache.set('a', 'A')
    cache.set('b', 'B')
    expect(cache.get('a')).toBe('A')
    cache.set('c', 'C')
    expect(cache.get('b')).toBeUndefined()
    expect(cache.size).toBe(2)
    now += 51
    expect(cache.get('a')).toBeUndefined()
  })
})

describe('Bilibili provider', () => {
  it('matches a real-shaped search/season/XML chain and reuses bounded caches', async () => {
    const requests: HttpRequestInit[] = []
    const client: HttpClient = {
      send: async (request) => {
        requests.push(request)
        if (request.url.includes('/search/type')) {
          return response(JSON.stringify({ code: 0, data: { result: [
            { title: '<em class="keyword">凡人修仙传</em>', season_id: 28747, season_type_name: '国创' }
          ] } }))
        }
        if (request.url.includes('/pgc/view/web/season')) {
          return response(JSON.stringify({ code: 0, result: { title: '凡人修仙传', episodes: [
            { title: '1', long_title: '凡人风起天南1重制版', cid: 1022370693 },
            { title: '2', long_title: '第二集', cid: 1022370020 }
          ] } }))
        }
        return response('<?xml version="1.0"?><i><d p="0.239,1,25,16777215,0,0,x,1">我来看重制版了</d></i>')
      }
    }
    const provider = new BilibiliDanmakuProvider(client, { minRequestIntervalMs: 0 })
    const query = { title: '凡人修仙传 1080p', episodeTitle: '第1集', episodeNumber: 1 }
    const first = await provider.load(query)
    expect(first).toMatchObject({
      source: 'bilibili',
      matchedTitle: '凡人修仙传',
      matchedEpisodeTitle: '1 · 凡人风起天南1重制版',
      episodeNumber: 1
    })
    expect(first.comments[0]).toMatchObject({ time: 0.239, text: '我来看重制版了' })
    await provider.load(query)
    expect(requests).toHaveLength(3)
    expect(requests.every((request) => request.url.startsWith('https://') && !request.url.includes('1080p'))).toBe(true)
  })
})
