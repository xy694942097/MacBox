import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DanmakuSources,
  DandanplayDanmakuProvider,
  DANMAKU_SERVER_LIMIT,
  danmakuServerLabel,
  danmakuServersFrom,
  parseDanmakuServer,
  parseServerComments
} from '../src/core/danmakuServers'
import { createFetchHttpClient } from '../src/core/http'
import type { DanmakuResult } from '../src/core/danmaku'
import { applyPlaybackPreferencesPatch, defaultPlaybackPreferences, normalizePlaybackPreferences } from '../src/core/playbackHistory'

describe('third-party server addresses', () => {
  it('accepts http(s) addresses with an optional token path and normalizes the slash', () => {
    expect(parseDanmakuServer(' http://192.168.1.7:9321/ ')).toBe('http://192.168.1.7:9321')
    expect(parseDanmakuServer('https://example.com/my-token')).toBe('https://example.com/my-token')
    expect(parseDanmakuServer('https://example.com/api/v2')).toBe('https://example.com/api/v2')
  })

  it('rejects other protocols, credentials, parameters and junk', () => {
    for (const value of ['file:///etc/passwd', 'ftp://host', 'https://user:pw@host', 'https://host?token=1', 'https://host#x', 'not a url', 'https://a b', '']) {
      expect(parseDanmakuServer(value)).toBeUndefined()
    }
    expect(parseDanmakuServer(42)).toBeUndefined()
  })

  it('drops invalid and duplicate entries and caps the list', () => {
    expect(danmakuServersFrom(['https://a.com/', 'junk', 'https://a.com', 7])).toEqual(['https://a.com'])
    expect(danmakuServersFrom('https://a.com')).toBeNull()
    expect(danmakuServersFrom(Array.from({ length: 20 }, (_, index) => `https://s${index}.com`))).toHaveLength(DANMAKU_SERVER_LIMIT)
  })

  it('shows only the host of a server, never its token', () => {
    expect(danmakuServerLabel('https://example.com/my-secret-token')).toBe('example.com')
  })
})

describe('comment formats of third-party servers', () => {
  it('reads the Bilibili-style XML form', () => {
    expect(parseServerComments('<i><d p="1,5,25,255,0,0,x,1">顶部</d><d p="2,4,25,0,0,0,x,1">底部</d></i>')).toEqual([
      { time: 1, text: '顶部', color: '#0000ff', mode: 'top' },
      { time: 2, text: '底部', color: '#000000', mode: 'bottom' }
    ])
  })

  it('reads the dandanplay JSON form, where p is time,mode,color', () => {
    const body = JSON.stringify({ count: 3, comments: [
      { cid: 1, p: '12.5,1,16777215,100', m: 'A &amp; B' },
      { cid: 2, p: '-1,1,0,100', m: 'too early' },
      { cid: 3, p: '3,6,16777215,100', m: '  ' }
    ] })
    expect(parseServerComments(body)).toEqual([{ time: 12.5, text: 'A &amp; B', color: '#ffffff', mode: 'scroll' }])
  })

  it('rejects a body that is neither form', () => {
    expect(() => parseServerComments('<html>blocked</html>')).not.toThrow()
    expect(parseServerComments('<html>blocked</html>')).toEqual([])
    expect(() => parseServerComments('not json')).toThrow('无法读取')
  })
})

interface ServerState {
  search: unknown
  bangumi: unknown
  comments: Record<string, unknown>
  requests: string[]
}

/** A small stand-in for a dandanplay-compatible server on 127.0.0.1. */
async function startServer(state: ServerState): Promise<{ server: Server; base: string }> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    state.requests.push(url.pathname)
    const send = (body: unknown, status = 200): void => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    if (url.pathname.endsWith('/api/v2/search/anime')) return send(state.search)
    const bangumi = url.pathname.match(/\/api\/v2\/bangumi\/(\d+)$/)
    if (bangumi) return send(state.bangumi)
    const comment = url.pathname.match(/\/api\/v2\/comment\/(\d+)$/)
    if (comment) return send(state.comments[comment[1]] ?? { count: 0, comments: [] })
    send({ errorCode: 404, success: false }, 404)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  return { server, base: `http://127.0.0.1:${address.port}` }
}

describe('dandanplay-compatible provider', () => {
  let server: Server
  let state: ServerState

  beforeAll(async () => {
    state = {
      requests: [],
      search: { errorCode: 0, success: true, animes: [
        { animeId: 11, animeTitle: '斗破苍穹 动态漫 第五季', type: 'tvseries', episodes: [{ episodeId: 1101, episodeTitle: '1' }] },
        { animeId: 10, animeTitle: '斗破苍穹', type: 'tvseries', episodes: [] },
        { animeId: 12, animeTitle: '完全不同的标题', type: 'tvseries', episodes: [{ episodeId: 1201, episodeTitle: '1' }] }
      ] },
      bangumi: { success: true, bangumi: { title: '斗破苍穹', episodes: [
        { episodeId: 1001, episodeTitle: '第1集' },
        { episodeId: 1002, episodeTitle: '第2集' }
      ] } },
      comments: {
        1001: { count: 1, comments: [{ cid: 1, p: '1,1,16777215,1', m: 'a' }] },
        1002: '<i><d p="2,1,25,16777215,0,0,x,1">b</d></i>'
      }
    }
    ;({ server } = await startServer(state))
  })

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
  })

  const provider = (): DandanplayDanmakuProvider => new DandanplayDanmakuProvider(createFetchHttpClient())
  const address = async (): Promise<string> => {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no port')
    return `http://127.0.0.1:${address.port}/token`
  }

  it('searches, reads the episode list, reads comments and names the server by host', async () => {
    const result = await provider().load(await address(), { title: '斗破苍穹 1080p', episodeNumber: 2 })
    expect(result).toMatchObject({
      source: 'dandanplay',
      sourceName: expect.stringMatching(/^127\.0\.0\.1:\d+ 弹幕$/),
      matchedTitle: '斗破苍穹',
      matchedEpisodeTitle: '第2集',
      episodeNumber: 2
    })
    expect(result.comments).toEqual([{ time: 2, text: 'b', color: '#ffffff', mode: 'scroll' }])
    expect(state.requests.slice(-3)).toEqual(['/token/api/v2/search/anime', '/token/api/v2/bangumi/10', '/token/api/v2/comment/1002'])
  })

  it('falls back to the next similar title when the first one has no comments', async () => {
    const result = await provider().load(await address(), { title: '斗破苍穹', episodeNumber: 1 })
    expect(result.matchedEpisodeTitle).toBe('第1集')
    expect(result.comments).toEqual([{ time: 1, text: 'a', color: '#ffffff', mode: 'scroll' }])
  })

  it('reuses a cached result instead of asking the server again', async () => {
    const before = state.requests.length
    const dandanplay = provider()
    const query = { title: '缓存测试', episodeNumber: 1 }
    await dandanplay.load(await address(), query).catch(() => undefined)
    await dandanplay.load(await address(), query).catch(() => undefined)
    expect(state.requests.length - before).toBeLessThanOrEqual(2)
  })

  it('does not match an unrelated title', async () => {
    await expect(provider().load(await address(), { title: '某部不存在的影片', episodeNumber: 1 })).rejects.toThrow('未找到与“某部不存在的影片”匹配的公开弹幕')
  })

  it('reports HTTP errors without echoing the token in the address', async () => {
    await expect(provider().load(await address(), { title: '404', episodeNumber: 1 })).rejects.toThrow(/未找到/)
    state.search = { errorCode: 500, success: false }
    const error = await provider().load(await address(), { title: '404', episodeNumber: 1 }).catch((value: Error) => value.message)
    expect(error).not.toContain('token')
  })
})

describe('source order', () => {
  const query = { title: '某影片', episodeNumber: 1 }
  const result = (source: 'bilibili' | 'dandanplay'): DanmakuResult => ({
    source, sourceName: source, matchedTitle: '', matchedEpisodeTitle: '', episodeNumber: 1, comments: []
  })

  it('returns the Bilibili result without asking any third-party server', async () => {
    const asked: string[] = []
    const sources = new DanmakuSources(
      { load: async () => result('bilibili') },
      { load: async (server) => { asked.push(server); return result('dandanplay') } }
    )
    sources.setServers(['https://a.com', 'https://b.com'])
    expect((await sources.load(query)).source).toBe('bilibili')
    expect(asked).toEqual([])
  })

  it('moves on to the third-party servers in order and stops at the first success', async () => {
    const asked: string[] = []
    const sources = new DanmakuSources(
      { load: async () => { throw new Error('未找到匹配') } },
      { load: async (server) => {
        asked.push(server)
        if (server === 'https://a.com') throw new Error('弹幕接口返回 HTTP 502')
        return result('dandanplay')
      } }
    )
    sources.setServers(['https://a.com', 'https://b.com'])
    expect((await sources.load(query)).source).toBe('dandanplay')
    expect(asked).toEqual(['https://a.com', 'https://b.com'])
  })

  it('lists every failed source when all of them fail', async () => {
    const sources = new DanmakuSources(
      { load: async () => { throw new Error('未找到匹配') } },
      { load: async () => { throw new Error('弹幕接口返回 HTTP 502') } }
    )
    sources.setServers(['https://a.com/token'])
    await expect(sources.load(query)).rejects.toThrow('Bilibili：未找到匹配；a.com：弹幕接口返回 HTTP 502')
  })

  it('keeps Bilibili\'s own message when it is the only source', async () => {
    const sources = new DanmakuSources({ load: async () => { throw new Error('未找到匹配') } }, { load: async () => result('dandanplay') })
    await expect(sources.load(query)).rejects.toThrow(/^未找到匹配$/)
  })

  it('stops at a cancelled request instead of trying the next source', async () => {
    const asked: string[] = []
    const controller = new AbortController()
    const sources = new DanmakuSources(
      { load: async () => { controller.abort(); throw new Error('cancelled') } },
      { load: async (server) => { asked.push(server); return result('dandanplay') } }
    )
    sources.setServers(['https://a.com'])
    await expect(sources.load(query, controller.signal)).rejects.toThrow('cancelled')
    expect(asked).toEqual([])
  })
})

describe('danmaku server preference', () => {
  it('is empty by default, tolerant when loading and applies patches', () => {
    expect(defaultPlaybackPreferences().danmakuServers).toEqual([])
    expect(normalizePlaybackPreferences({ danmakuServers: ['https://a.com', 'bad'] }).danmakuServers).toEqual(['https://a.com'])
    expect(normalizePlaybackPreferences({ danmakuServers: 'bad' }).danmakuServers).toEqual([])
    const next = applyPlaybackPreferencesPatch(defaultPlaybackPreferences(), { danmakuServers: ['https://a.com'] })
    expect(next.danmakuServers).toEqual(['https://a.com'])
    expect(applyPlaybackPreferencesPatch(next, { volume: 0.5 }).danmakuServers).toEqual(['https://a.com'])
  })
})
