/**
 * Danmaku from third-party servers that speak the dandanplay open API (v2).
 *
 * The user adds such servers in Settings → Playback → Danmaku sources. They
 * are usually self-hosted copies of an open-source danmaku server, which
 * collect comments from 腾讯视频, 爱奇艺, 优酷, 芒果TV and others that MacBox
 * cannot read directly. Nothing is sent to a third party until the user adds
 * a server; when one is used, the title and episode number of the video are
 * sent to it, which the settings screen says as well.
 *
 * Requests go to `<server>/api/v2/...` on the server the user typed. The
 * server address may contain its access token in the path, so it is stored
 * only in the local state file and never shown in error messages or logs.
 */

import type { HttpClient } from './http'
import {
  BoundedDanmakuCache,
  cleanDanmakuText,
  cleanMediaTitle,
  danmakuNotFoundMessage,
  parseBilibiliDanmakuXML,
  prepareDanmakuQuery,
  scoreDanmakuCandidate,
  selectDanmakuEpisode,
  DANMAKU_ITEM_LIMIT,
  DANMAKU_MAX_TIME_SECONDS,
  type DanmakuItem,
  type DanmakuMode,
  type DanmakuQuery,
  type DanmakuResult
} from './danmaku'

/** A reasonable number of servers to try one after another. */
export const DANMAKU_SERVER_LIMIT = 8
const DANMAKU_SERVER_MAX_LENGTH = 300
const RESULT_TTL_MS = 30 * 60 * 1000
const RESULT_CACHE_LIMIT = 32
/** Similar titles are tried in order until one of them has comments. */
const CANDIDATE_LIMIT = 3
const REQUEST_TIMEOUT_MS = 20_000

/**
 * Reads one server address: an http(s) URL without query or fragment, e.g.
 * `http://192.168.1.7:9321` or `https://example.com/<token>`. Returns
 * undefined for anything else.
 */
export function parseDanmakuServer(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > DANMAKU_SERVER_MAX_LENGTH || /\s/.test(trimmed)) return undefined
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username || url.password || url.search || url.hash) return undefined
  return url.toString().replace(/\/+$/, '')
}

/** The part of a server address that is safe to show: host and port only. */
export function danmakuServerLabel(server: string): string {
  try {
    return new URL(server).host
  } catch {
    return '第三方弹幕接口'
  }
}

/**
 * Reads the stored server list. Entries that are not valid addresses are
 * dropped; the result is null when the value is not a list at all.
 */
export function danmakuServersFrom(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const servers: string[] = []
  for (const entry of value) {
    const server = parseDanmakuServer(entry)
    if (server && !servers.includes(server)) servers.push(server)
    if (servers.length >= DANMAKU_SERVER_LIMIT) break
  }
  return servers
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function colorFrom(value: unknown): string {
  const color = Number(value)
  if (!Number.isInteger(color) || color < 0 || color > 0xffffff) return '#ffffff'
  return `#${color.toString(16).padStart(6, '0')}`
}

function modeFrom(rawMode: number): DanmakuMode {
  return rawMode === 4 ? 'bottom' : rawMode === 5 ? 'top' : 'scroll'
}

function readEpisodes(list: unknown): { ids: number[]; titles: string[] } {
  const ids: number[] = []
  const titles: string[] = []
  for (const episode of Array.isArray(list) ? list : []) {
    const record = asRecord(episode)
    const episodeId = positiveInteger(record?.episodeId)
    if (!record || !episodeId) continue
    ids.push(episodeId)
    titles.push(cleanDanmakuText(record.episodeTitle) ?? '')
    if (ids.length >= 2000) break
  }
  return { ids, titles }
}

interface ServerAnime {
  animeId: number
  title: string
  episodeIds: number[]
  episodeTitles: string[]
}

/** Reads `animes` (danmu_api) as well as `bangumis` (dandanplay) search results. */
export function parseServerSearch(raw: unknown): ServerAnime[] {
  const root = asRecord(raw)
  if (!root || root.success === false) throw new Error('弹幕接口返回了错误结果')
  const list = Array.isArray(root.animes) ? root.animes : Array.isArray(root.bangumis) ? root.bangumis : []
  const animes: ServerAnime[] = []
  for (const value of list) {
    const record = asRecord(value)
    const animeId = positiveInteger(record?.animeId)
    const title = typeof record?.animeTitle === 'string' ? cleanMediaTitle(record.animeTitle) : ''
    if (!record || !animeId || !title) continue
    const episodes = readEpisodes(record.episodes)
    animes.push({ animeId, title, episodeIds: episodes.ids, episodeTitles: episodes.titles })
    if (animes.length >= 30) break
  }
  return animes
}

/** Reads `/bangumi/{animeId}`, used when the search result lists no episodes. */
export function parseServerBangumi(raw: unknown): { title: string; episodes: ServerAnime } {
  const root = asRecord(raw)
  const bangumi = asRecord(root?.bangumi)
  if (!root || root.success === false || !bangumi) throw new Error('弹幕接口返回了错误的剧集信息')
  const episodes = readEpisodes(bangumi.episodes)
  return {
    title: typeof bangumi.title === 'string' ? cleanMediaTitle(bangumi.title) : '',
    episodes: { animeId: 0, title: '', episodeIds: episodes.ids, episodeTitles: episodes.titles }
  }
}

/**
 * Reads comments in either format the API offers: Bilibili-style XML (asked
 * for with `?format=xml`) or the dandanplay JSON list, where `p` holds
 * `time,mode,color`.
 */
export function parseServerComments(body: string): DanmakuItem[] {
  const text = body.trimStart()
  if (text.startsWith('<')) return parseBilibiliDanmakuXML(text)
  let root: Record<string, unknown> | undefined
  try {
    root = asRecord(JSON.parse(text))
  } catch {
    throw new Error('弹幕接口返回了无法读取的弹幕')
  }
  const items: DanmakuItem[] = []
  for (const value of Array.isArray(root?.comments) ? root.comments : []) {
    const record = asRecord(value)
    const fields = typeof record?.p === 'string' ? record.p.split(',') : []
    const time = Number(fields[0])
    if (!record || !Number.isFinite(time) || time < 0 || time > DANMAKU_MAX_TIME_SECONDS) continue
    const comment = cleanDanmakuText(record.m)
    if (!comment) continue
    items.push({ time, text: comment, color: colorFrom(fields[2]), mode: modeFrom(Number(fields[1])) })
    if (items.length >= DANMAKU_ITEM_LIMIT) break
  }
  return items.sort((left, right) => left.time - right.time)
}

export class DandanplayDanmakuProvider {
  private readonly resultCache: BoundedDanmakuCache<DanmakuResult>
  private readonly now: () => number

  constructor(
    private readonly httpClient: HttpClient,
    options: { now?: () => number } = {}
  ) {
    this.now = options.now ?? Date.now
    this.resultCache = new BoundedDanmakuCache(RESULT_CACHE_LIMIT, RESULT_TTL_MS, this.now)
  }

  private async get(server: string, path: string, accept: string, signal?: AbortSignal): Promise<string> {
    const response = await this.httpClient.send({
      url: `${server}/api/v2${path}`,
      timeoutMs: REQUEST_TIMEOUT_MS,
      signal,
      accept
    })
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`弹幕接口返回 HTTP ${response.status}`)
    }
    return new TextDecoder('utf-8').decode(response.body)
  }

  private async episodes(server: string, anime: ServerAnime, signal?: AbortSignal): Promise<ServerAnime> {
    if (anime.episodeIds.length > 0) return anime
    const body = await this.get(server, `/bangumi/${anime.animeId}`, 'application/json', signal)
    const detail = parseServerBangumi(JSON.parse(body))
    return {
      animeId: anime.animeId,
      title: detail.title || anime.title,
      episodeIds: detail.episodes.episodeIds,
      episodeTitles: detail.episodes.episodeTitles
    }
  }

  private async comments(server: string, episodeId: number, signal?: AbortSignal): Promise<DanmakuItem[]> {
    const body = await this.get(server, `/comment/${episodeId}?format=xml`, 'application/xml, application/json', signal)
    return parseServerComments(body)
  }

  async load(server: string, rawQuery: DanmakuQuery, signal?: AbortSignal): Promise<DanmakuResult> {
    const { keyword, episodeNumber, seasonNumber } = prepareDanmakuQuery(rawQuery)
    const cacheKey = `${server}|${keyword}|${episodeNumber}`
    const cached = this.resultCache.get(cacheKey)
    if (cached) return cached

    const search = parseServerSearch(
      JSON.parse(
        await this.get(server, `/search/anime?keyword=${encodeURIComponent(keyword)}`, 'application/json', signal)
      )
    )
    // Several servers list the same title once per video platform. Similar
    // titles are tried best first until one of them has comments.
    const ranked = search
      .map((anime) => ({ anime, score: scoreDanmakuCandidate(keyword, anime.title, seasonNumber) }))
      .filter((entry) => entry.score >= 55)
      .sort((left, right) => right.score - left.score)
      .slice(0, CANDIDATE_LIMIT)
    if (ranked.length === 0) throw new Error(danmakuNotFoundMessage(keyword))

    for (const { anime: candidate } of ranked) {
      const anime = await this.episodes(server, candidate, signal)
      const index = selectDanmakuEpisode(
        anime.episodeTitles.map((title) => ({ title })),
        episodeNumber
      )
      const episodeId = anime.episodeIds[index]
      if (!episodeId) continue
      const comments = await this.comments(server, episodeId, signal)
      if (comments.length === 0) continue
      const result: DanmakuResult = {
        source: 'dandanplay',
        sourceName: `${danmakuServerLabel(server)} 弹幕`,
        matchedTitle: anime.title,
        matchedEpisodeTitle: anime.episodeTitles[index] || `第 ${episodeNumber} 集`,
        episodeNumber,
        comments
      }
      this.resultCache.set(cacheKey, result)
      return result
    }
    throw new Error(danmakuNotFoundMessage(keyword))
  }
}

/**
 * Tries the built-in Bilibili provider first, then the user's third-party
 * servers in the configured order, and returns the first result. When every
 * source fails, the message lists each source and why it failed.
 */
export class DanmakuSources {
  private servers: string[] = []

  constructor(
    private readonly bilibili: { load(query: DanmakuQuery, signal?: AbortSignal): Promise<DanmakuResult> },
    private readonly dandanplay: { load(server: string, query: DanmakuQuery, signal?: AbortSignal): Promise<DanmakuResult> }
  ) {}

  setServers(servers: string[]): void {
    this.servers = danmakuServersFrom(servers) ?? []
  }

  async load(query: DanmakuQuery, signal?: AbortSignal): Promise<DanmakuResult> {
    const failures: string[] = []
    const sources: Array<{ label: string; load: () => Promise<DanmakuResult> }> = [
      { label: 'Bilibili', load: () => this.bilibili.load(query, signal) },
      ...this.servers.map((server) => ({
        label: danmakuServerLabel(server),
        load: () => this.dandanplay.load(server, query, signal)
      }))
    ]
    for (const source of sources) {
      try {
        return await source.load()
      } catch (error) {
        // A cancelled request is the caller's decision, not a source failure.
        if (signal?.aborted) throw error
        failures.push(failures.length === 0 && sources.length === 1
          ? describe(error)
          : `${source.label}：${describe(error)}`)
      }
    }
    if (failures.length === 0) throw new Error('没有可用的弹幕来源')
    throw new Error(failures.join('；'))
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : '弹幕匹配失败'
}
