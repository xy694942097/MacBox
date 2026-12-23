/**
 * Built-in Bilibili public, read-only danmaku provider.
 *
 * No account, login cookie, signing key or private credential is used. The
 * endpoints are the same public JSON/XML resources used by Bilibili's web
 * pages. Their shapes are documented by the community bilibili-API-collect
 * project. Only fixed HTTPS endpoints are constructed here; callers cannot
 * turn this provider into an arbitrary URL fetcher.
 */

import type { HttpClient, HttpRequestInit, HttpResponse } from './http'

export interface DanmakuQuery {
  title: string
  episodeNumber: number
  episodeTitle?: string
  /** Optional user replacement for the automatically cleaned video title. */
  keyword?: string
}

export type DanmakuMode = 'scroll' | 'top' | 'bottom'

export type DanmakuPosition = 'top' | 'bottom'

export const DANMAKU_DISPLAY_AREAS = [0.1, 0.2, 0.5] as const
export const DANMAKU_POSITIONS = ['top', 'bottom'] as const
export const DANMAKU_MODES = ['scroll', 'top', 'bottom'] as const

/**
 * Read a list of comment types from stored or incoming data. Unknown entries
 * are dropped; the result is null when the value is not a list at all.
 */
export function danmakuModesFrom(value: unknown): DanmakuMode[] | null {
  if (!Array.isArray(value)) return null
  const modes = value.filter((mode): mode is DanmakuMode =>
    (DANMAKU_MODES as readonly unknown[]).includes(mode)
  )
  return [...new Set(modes)]
}

/** The selected vertical band, in CSS pixels from the top of the video. */
export interface DanmakuRegion {
  top: number
  height: number
}

export function danmakuRegion(
  videoHeight: number,
  displayArea: number,
  position: DanmakuPosition
): DanmakuRegion {
  const height = videoHeight * displayArea
  return {
    top: position === 'bottom' ? videoHeight - height : 0,
    height
  }
}

/** Center of a text lane. Bottom-fixed comments stack upward inside the band. */
export function danmakuCommentY(
  region: DanmakuRegion,
  lane: number,
  lineHeight: number,
  mode: DanmakuMode
): number {
  return mode === 'bottom'
    ? region.top + region.height - (lane + 0.5) * lineHeight
    : region.top + (lane + 0.5) * lineHeight
}

export interface DanmakuItem {
  /** Media timestamp in seconds. */
  time: number
  text: string
  color: string
  mode: DanmakuMode
}

export interface DanmakuResult {
  /** `dandanplay` servers are the third-party ones configured by the user. */
  source: 'bilibili' | 'dandanplay'
  sourceName: string
  matchedTitle: string
  matchedEpisodeTitle: string
  episodeNumber: number
  comments: DanmakuItem[]
}

export const DANMAKU_TEXT_MAX_LENGTH = 160
export const DANMAKU_ITEM_LIMIT = 6000
export const DANMAKU_MAX_TIME_SECONDS = 24 * 60 * 60

const SEARCH_RESULT_LIMIT = 20
const CACHE_LIMIT = 32
const SEARCH_TTL_MS = 6 * 60 * 60 * 1000
const SEASON_TTL_MS = 6 * 60 * 60 * 1000
const COMMENTS_TTL_MS = 30 * 60 * 1000
const BILIBILI_PAGE = 'https://www.bilibili.com/'
// Issues the anonymous visitor identifiers that every browser receives on its
// first visit to bilibili.com. No account is involved.
const BILIBILI_FINGERPRINT_URL = 'https://api.bilibili.com/x/frontend/finger/spi'
const GUEST_COOKIE_TTL_MS = 6 * 60 * 60 * 1000
const RATE_LIMITED_MESSAGE = 'Bilibili 公开接口暂时限流，请稍后重试'
// Electron is Chromium. A normal browser-compatible UA is required by this
// public web endpoint; it does not represent a logged-in user or carry cookies.
const PUBLIC_WEB_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

interface SearchCandidate {
  title: string
  seasonId: number
  mediaType: string
}

interface SeasonEpisode {
  title: string
  longTitle: string
  cid: number
}

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

/** Small in-memory LRU with hard entry and TTL bounds. */
export class BoundedDanmakuCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>()

  constructor(
    private readonly limit = CACHE_LIMIT,
    private readonly ttlMs = COMMENTS_TTL_MS,
    private readonly now: () => number = Date.now
  ) {}

  get(key: string): T | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key)
      return undefined
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key: string, value: T): void {
    this.entries.delete(key)
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs })
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  clear(): void {
    this.entries.clear()
  }

  get size(): number {
    return this.entries.size
  }
}

const TRADITIONAL_ALIASES: Record<string, string> = {
  後: '后', 髮: '发', 裏: '里', 這: '这', 個: '个', 來: '来', 時: '时',
  間: '间', 說: '说', 話: '话', 見: '见', 開: '开', 關: '关', 門: '门',
  問: '问', 聞: '闻', 學: '学', 國: '国', 臺: '台', 灣: '湾', 龍: '龙',
  鳳: '凤', 戰: '战', 鬥: '斗', 萬: '万', 與: '与', 為: '为', 無: '无',
  雙: '双', 愛: '爱', 樂: '乐', 靈: '灵', 異: '异', 錄: '录', 傳: '传',
  劍: '剑', 俠: '侠', 醫: '医', 藥: '药', 師: '师', 職: '职', 業: '业',
  動: '动', 畫: '画', 劇: '剧', 場: '场', 版: '版', 語: '语', 聲: '声',
  優: '优', 華: '华', 機: '机', 戀: '恋', 夢: '梦', 氣: '气', 風: '风',
  雲: '云', 電: '电', 視: '视', 頻: '频', 長: '长', 遠: '远', 過: '过',
  還: '还', 應: '应', 該: '该', 將: '将', 軍: '军', 號: '号', 線: '线',
  義: '义', 親: '亲'
}

function replaceTraditionalAliases(value: string): string {
  return [...value].map((character) => TRADITIONAL_ALIASES[character] ?? character).join('')
}

export function cleanDanmakuText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = value
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return undefined
  return [...cleaned].slice(0, DANMAKU_TEXT_MAX_LENGTH).join('')
}

export function cleanMediaTitle(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/\.(?:mp4|mkv|m4v|mov|avi|flv|ts)$/i, '')
    .replace(/[【\[][^\]】]*(?:1080p|2160p|4k|8k|蓝光|超清|高清|国语|粤语|中字|字幕|修复|完整版)[^\]】]*[】\]]/gi, ' ')
    .replace(/\b(?:s\d{1,2}e\d{1,4}|第\s*\d{1,2}\s*季)\b/gi, ' ')
    .replace(/(?:^|\s)(?:19|20)\d{2}(?=\s|$)/g, ' ')
    .replace(/\b(?:2160p|1080p|720p|480p|4k|8k|web-?dl|blu-?ray|hdtv|x26[45]|hevc)\b/gi, ' ')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s\-–—_|·.。:：]+|[\s\-–—_|·.。:：]+$/g, '')
    .slice(0, 100)
}

export function normalizeDanmakuTitle(value: string): string {
  const cleaned = cleanMediaTitle(value)
  return replaceTraditionalAliases(cleaned)
    .toLocaleLowerCase()
    .replace(/第\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*季/g, '')
    .replace(/[\s\-–—_|·.。:：,，!！?？'’‘"“”()（）<>《》【】\[\]{}]/g, '')
}

function chineseSeasonNumber(value: string): number | undefined {
  const digits: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (value === '十') return 10
  const tens = value.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/)
  if (tens) return (tens[1] ? digits[tens[1]] : 1) * 10 + (tens[2] ? digits[tens[2]] : 0)
  return digits[value]
}

export function extractSeasonNumber(title: string, episodeTitle = ''): number {
  const input = `${title} ${episodeTitle}`.normalize('NFKC')
  const explicit = input.match(/(?:^|[^\d])s(\d{1,2})(?:e\d{1,4})?(?:[^\d]|$)/i)
  if (explicit) return Number(explicit[1])
  const numeric = input.match(/第\s*(\d{1,2})\s*季/)
  if (numeric) return Number(numeric[1])
  const chinese = input.match(/第\s*([一二三四五六七八九十两]{1,3})\s*季/)
  return chinese ? chineseSeasonNumber(chinese[1]) ?? 1 : 1
}

export function extractEpisodeNumber(episodeTitle: string | undefined, fallback: number): number {
  if (!episodeTitle) return fallback
  const input = episodeTitle.normalize('NFKC')
  const combined = input.match(/s\d{1,2}e(\d{1,4})(?:[^\d]|$)/i) ?? input.match(/(?:^|[^\d])e(\d{1,4})(?:[^\d]|$)/i)
  if (combined) return Number(combined[1])
  const chinese = input.match(/第\s*(\d{1,4})\s*[集话話回]/)
  if (chinese) return Number(chinese[1])
  const bare = input.trim().match(/^(?:ep(?:isode)?\s*)?(\d{1,4})$/i)
  return bare ? Number(bare[1]) : fallback
}

function decodeXMLText(value: string): string {
  return value.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|amp|lt|gt|quot|apos);/gi, (whole, decimal, hex) => {
    if (decimal || hex) {
      const codePoint = Number.parseInt(decimal ? decimal : hex, decimal ? 10 : 16)
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try { return String.fromCodePoint(codePoint) } catch { return '' }
      }
      return ''
    }
    const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    return entities[whole.slice(1, -1).toLocaleLowerCase()] ?? whole
  })
}

function stripSearchHighlight(value: string): string {
  return decodeXMLText(value.replace(/<\/?em(?:\s+[^>]*)?>/gi, '')).trim()
}

function parseColor(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffff) return '#ffffff'
  return `#${value.toString(16).padStart(6, '0')}`
}

export function parseBilibiliDanmakuXML(xml: string): DanmakuItem[] {
  const items: DanmakuItem[] = []
  const pattern = /<d\s+p="([^"]{1,256})">([\s\S]*?)<\/d>/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(xml)) && items.length < DANMAKU_ITEM_LIMIT) {
    const fields = match[1].split(',')
    const time = Number(fields[0])
    const rawMode = Number(fields[1])
    const color = Number(fields[3])
    if (!Number.isFinite(time) || time < 0 || time > DANMAKU_MAX_TIME_SECONDS) continue
    const mode: DanmakuMode = rawMode === 4 ? 'bottom' : rawMode === 5 ? 'top' : rawMode === 1 || rawMode === 2 || rawMode === 3 ? 'scroll' : 'scroll'
    const text = cleanDanmakuText(decodeXMLText(match[2]))
    if (!text) continue
    items.push({ time, text, color: parseColor(color), mode })
  }
  return items.sort((left, right) => left.time - right.time)
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function asFinitePositiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function parseSearchResponse(raw: unknown): SearchCandidate[] {
  const root = asRecord(raw)
  if (!root || root.code !== 0) throw new Error('Bilibili 搜索暂时不可用')
  const data = asRecord(root.data)
  if (!Array.isArray(data?.result)) return []
  const candidates: SearchCandidate[] = []
  for (const value of data.result) {
    const record = asRecord(value)
    const seasonId = asFinitePositiveInteger(record?.season_id)
    const title = typeof record?.title === 'string' ? cleanMediaTitle(stripSearchHighlight(record.title)) : ''
    if (!record || !seasonId || !title) continue
    candidates.push({
      title,
      seasonId,
      mediaType: typeof record.season_type_name === 'string' ? record.season_type_name.slice(0, 30) : ''
    })
    if (candidates.length >= SEARCH_RESULT_LIMIT) break
  }
  return candidates
}

function parseSeasonResponse(raw: unknown): { title: string; episodes: SeasonEpisode[] } {
  const root = asRecord(raw)
  const result = asRecord(root?.result)
  if (!root || root.code !== 0 || !result) throw new Error('Bilibili 剧集信息暂时不可用')
  const title = typeof result.title === 'string' ? cleanMediaTitle(result.title) : ''
  const rawEpisodes: unknown[] = []
  if (Array.isArray(result.episodes)) rawEpisodes.push(...result.episodes)
  if (Array.isArray(result.section)) {
    for (const section of result.section) {
      const sectionRecord = asRecord(section)
      if (Array.isArray(sectionRecord?.episodes)) rawEpisodes.push(...sectionRecord.episodes)
    }
  }
  const episodes: SeasonEpisode[] = []
  const seenCids = new Set<number>()
  for (const value of rawEpisodes) {
    const record = asRecord(value)
    const cid = asFinitePositiveInteger(record?.cid)
    const episodeTitle = typeof record?.title === 'string' ? cleanDanmakuText(record.title) : undefined
    if (!record || !cid || !episodeTitle || seenCids.has(cid)) continue
    seenCids.add(cid)
    episodes.push({
      title: episodeTitle,
      longTitle: typeof record.long_title === 'string' ? cleanDanmakuText(record.long_title) ?? '' : '',
      cid
    })
    if (episodes.length >= 2000) break
  }
  if (!title || episodes.length === 0) throw new Error('公开弹幕源没有可用选集')
  return { title, episodes }
}

export function scoreDanmakuCandidate(
  queryTitle: string,
  candidateTitle: string,
  seasonNumber = 1
): number {
  const query = normalizeDanmakuTitle(queryTitle)
  const candidate = normalizeDanmakuTitle(candidateTitle)
  if (!query || !candidate) return -1
  let score = query === candidate ? 120 : candidate.startsWith(query) ? 90 : candidate.includes(query) ? 70 : query.includes(candidate) && candidate.length >= 2 ? 55 : -1
  if (score < 0) return score
  // A season number in the result only matters when the user asked for another season.
  // Otherwise 斗破苍穹 第五季 would rank as high as the untitled first season.
  const candidateSeason = extractSeasonNumber(candidateTitle)
  if (seasonNumber > 1) score += candidateSeason === seasonNumber ? 45 : candidateSeason === 1 ? -35 : 0
  else if (candidateSeason > 1) score -= 35
  if (candidate.length > query.length) score -= Math.min(15, candidate.length - query.length)
  return score
}

export function selectDanmakuEpisode(
  episodes: Array<{ title: string; longTitle?: string }>,
  episodeNumber: number
): number {
  const exact = episodes.findIndex((episode) => extractEpisodeNumber(episode.title, -1) === episodeNumber)
  if (exact >= 0) return exact
  const longTitle = episodes.findIndex((episode) => extractEpisodeNumber(episode.longTitle, -1) === episodeNumber)
  return longTitle >= 0 ? longTitle : episodeNumber - 1
}

export interface PreparedDanmakuQuery {
  keyword: string
  episodeNumber: number
  seasonNumber: number
}

/** Validates a query and derives what both providers need for matching. */
export function prepareDanmakuQuery(rawQuery: DanmakuQuery): PreparedDanmakuQuery {
  if (!rawQuery || typeof rawQuery.title !== 'string') throw new Error('弹幕匹配标题无效')
  if (!Number.isInteger(rawQuery.episodeNumber) || rawQuery.episodeNumber < 1 || rawQuery.episodeNumber > 10000) {
    throw new Error('弹幕匹配选集无效')
  }
  const keyword = cleanMediaTitle(rawQuery.keyword?.trim() || rawQuery.title)
  if (!keyword) throw new Error('没有可用于弹幕匹配的标题')
  return {
    keyword,
    episodeNumber: extractEpisodeNumber(rawQuery.episodeTitle, rawQuery.episodeNumber),
    seasonNumber: extractSeasonNumber(rawQuery.title, rawQuery.episodeTitle)
  }
}

export function danmakuNotFoundMessage(keyword: string): string {
  return `未找到与“${keyword}”匹配的公开弹幕，可修改匹配关键词`
}

/** The best title match, or undefined when nothing is similar enough. */
export function pickDanmakuCandidate<T extends { title: string }>(
  keyword: string,
  candidates: T[],
  seasonNumber: number
): T | undefined {
  return candidates
    .map((candidate) => ({ candidate, score: scoreDanmakuCandidate(keyword, candidate.title, seasonNumber) }))
    .filter((entry) => entry.score >= 55)
    .sort((left, right) => right.score - left.score)[0]?.candidate
}

export interface BilibiliDanmakuProviderOptions {
  now?: () => number
  minRequestIntervalMs?: number
}

export class BilibiliDanmakuProvider {
  private readonly searchCache: BoundedDanmakuCache<SearchCandidate[]>
  private readonly seasonCache: BoundedDanmakuCache<{ title: string; episodes: SeasonEpisode[] }>
  private readonly commentsCache: BoundedDanmakuCache<DanmakuItem[]>
  private readonly now: () => number
  private readonly minRequestIntervalMs: number
  private lastRequestAt = 0
  private requestQueue: Promise<void> = Promise.resolve()
  private guestCookieValue: { value: string; expiresAt: number } | null = null

  constructor(private readonly httpClient: HttpClient, options: BilibiliDanmakuProviderOptions = {}) {
    this.now = options.now ?? Date.now
    this.minRequestIntervalMs = options.minRequestIntervalMs ?? 350
    this.searchCache = new BoundedDanmakuCache(CACHE_LIMIT, SEARCH_TTL_MS, this.now)
    this.seasonCache = new BoundedDanmakuCache(CACHE_LIMIT, SEASON_TTL_MS, this.now)
    this.commentsCache = new BoundedDanmakuCache(CACHE_LIMIT, COMMENTS_TTL_MS, this.now)
  }

  private async throttle(signal?: AbortSignal): Promise<void> {
    const run = this.requestQueue.then(async () => {
      if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
      const wait = Math.max(0, this.minRequestIntervalMs - (this.now() - this.lastRequestAt))
      if (wait > 0) {
        await new Promise<void>((resolve, reject) => {
          let settled = false
          const finish = (callback: () => void) => {
            if (settled) return
            settled = true
            signal?.removeEventListener('abort', abort)
            callback()
          }
          const timer = setTimeout(() => finish(resolve), wait)
          const abort = () => { clearTimeout(timer); finish(() => reject(new DOMException('请求已取消', 'AbortError'))) }
          if (signal?.aborted) abort()
          else signal?.addEventListener('abort', abort, { once: true })
        })
      }
      this.lastRequestAt = this.now()
    })
    this.requestQueue = run.catch(() => undefined)
    await run
  }

  /**
   * Bilibili's risk control rejects an unidentified client every few requests
   * with HTTP 412, which used to fail roughly half of all searches. Sending the
   * anonymous guest cookie removed that in testing (see docs/danmaku.md). The
   * cookie is held in memory only and is never written to disk or logged.
   */
  private async guestCookie(signal?: AbortSignal, refresh = false): Promise<string | undefined> {
    if (!refresh && this.guestCookieValue && this.guestCookieValue.expiresAt > this.now()) return this.guestCookieValue.value
    await this.throttle(signal)
    try {
      const response = await this.httpClient.send({
        url: BILIBILI_FINGERPRINT_URL,
        timeoutMs: 12_000,
        signal,
        accept: 'application/json',
        userAgent: PUBLIC_WEB_USER_AGENT,
        headers: { Referer: BILIBILI_PAGE }
      })
      if (response.status < 200 || response.status >= 300 || response.body.length > 64 * 1024) return undefined
      const data = asRecord(asRecord(JSON.parse(new TextDecoder('utf-8').decode(response.body)))?.data)
      // The value is an anonymous device identifier made of plain characters.
      // Anything else is not something we should send back.
      const buvid = typeof data?.b_3 === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(data.b_3) ? data.b_3 : undefined
      if (!buvid) return undefined
      const value = `buvid3=${buvid}; b_nut=${Math.floor(this.now() / 1000)}`
      this.guestCookieValue = { value, expiresAt: this.now() + GUEST_COOKIE_TTL_MS }
      return value
    } catch {
      // Without the guest cookie requests still work, only less reliably.
      return undefined
    }
  }

  /** Sends one Bilibili request; a rate-limited one is retried once with a fresh guest cookie. */
  private async send(request: HttpRequestInit, signal?: AbortSignal, refreshCookie = false): Promise<HttpResponse> {
    const cookie = await this.guestCookie(signal, refreshCookie)
    const response = await this.httpClient.send({
      ...request,
      signal,
      headers: { Referer: BILIBILI_PAGE, ...(cookie ? { Cookie: cookie } : {}) }
    })
    const rateLimited = response.status === 412 || response.status === 429
    // The refreshed cookie is what makes the retry different, so it must not be skipped.
    if (!rateLimited || refreshCookie || signal?.aborted) return response
    return this.send(request, signal, true)
  }

  private async getJSON(url: string, maxBytes: number, signal?: AbortSignal): Promise<unknown> {
    await this.throttle(signal)
    const request: HttpRequestInit = { url, timeoutMs: 12_000, accept: 'application/json', userAgent: PUBLIC_WEB_USER_AGENT }
    const response = await this.send(request, signal)
    if (response.status < 200 || response.status >= 300) {
      if (response.status === 412 || response.status === 429) throw new Error(RATE_LIMITED_MESSAGE)
      throw new Error(`Bilibili 公开接口返回 HTTP ${response.status}`)
    }
    if (response.body.length > maxBytes) throw new Error('Bilibili 响应内容过大')
    try {
      return JSON.parse(new TextDecoder('utf-8').decode(response.body))
    } catch {
      throw new Error('Bilibili 公开接口返回了无效 JSON')
    }
  }

  private async search(keyword: string, signal?: AbortSignal): Promise<SearchCandidate[]> {
    const cacheKey = normalizeDanmakuTitle(keyword)
    const cached = this.searchCache.get(cacheKey)
    if (cached) return cached
    const searchType = async (type: 'media_bangumi' | 'media_ft'): Promise<SearchCandidate[]> => {
      const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=${type}&keyword=${encodeURIComponent(keyword)}`
      return parseSearchResponse(await this.getJSON(url, 512 * 1024, signal))
    }
    let candidates = await searchType('media_bangumi')
    const exact = candidates.some((candidate) => normalizeDanmakuTitle(candidate.title) === normalizeDanmakuTitle(keyword))
    if (!exact) {
      try { candidates = candidates.concat(await searchType('media_ft')) } catch (error) {
        if (candidates.length === 0) throw error
      }
    }
    const byId = new Map<number, SearchCandidate>()
    for (const candidate of candidates) if (!byId.has(candidate.seasonId)) byId.set(candidate.seasonId, candidate)
    candidates = [...byId.values()].slice(0, SEARCH_RESULT_LIMIT)
    this.searchCache.set(cacheKey, candidates)
    return candidates
  }

  private async season(seasonId: number, signal?: AbortSignal) {
    const key = String(seasonId)
    const cached = this.seasonCache.get(key)
    if (cached) return cached
    const url = `https://api.bilibili.com/pgc/view/web/season?season_id=${seasonId}`
    const season = parseSeasonResponse(await this.getJSON(url, 3 * 1024 * 1024, signal))
    this.seasonCache.set(key, season)
    return season
  }

  private async comments(cid: number, signal?: AbortSignal): Promise<DanmakuItem[]> {
    const key = String(cid)
    const cached = this.commentsCache.get(key)
    if (cached) return cached
    await this.throttle(signal)
    const response = await this.send({
      url: `https://comment.bilibili.com/${cid}.xml`,
      timeoutMs: 12_000,
      accept: 'text/xml, application/xml',
      userAgent: PUBLIC_WEB_USER_AGENT
    }, signal)
    if (response.status < 200 || response.status >= 300) throw new Error(`Bilibili 弹幕返回 HTTP ${response.status}`)
    if (response.body.length > 4 * 1024 * 1024) throw new Error('Bilibili 弹幕响应过大')
    const items = parseBilibiliDanmakuXML(new TextDecoder('utf-8').decode(response.body))
    this.commentsCache.set(key, items)
    return items
  }

  async load(rawQuery: DanmakuQuery, signal?: AbortSignal): Promise<DanmakuResult> {
    const { keyword, episodeNumber, seasonNumber } = prepareDanmakuQuery(rawQuery)
    const candidates = await this.search(keyword, signal)
    const selected = pickDanmakuCandidate(keyword, candidates, seasonNumber)
    if (!selected) throw new Error(danmakuNotFoundMessage(keyword))
    const season = await this.season(selected.seasonId, signal)
    const episodeIndex = selectDanmakuEpisode(season.episodes, episodeNumber)
    const episode = season.episodes[episodeIndex]
    if (!episode) throw new Error(`公开弹幕中没有第 ${episodeNumber} 集`)
    const comments = await this.comments(episode.cid, signal)
    return {
      source: 'bilibili',
      sourceName: 'Bilibili 公开弹幕',
      matchedTitle: season.title,
      matchedEpisodeTitle: episode.longTitle ? `${episode.title} · ${episode.longTitle}` : episode.title,
      episodeNumber,
      comments
    }
  }
}

/** Binary-search insertion point, used after loading or seeking the video. */
export function danmakuStartIndex(items: DanmakuItem[], time: number): number {
  let low = 0
  let high = items.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (items[middle].time < time) low = middle + 1
    else high = middle
  }
  return low
}

export function isDanmakuTimelineJump(previous: number, current: number): boolean {
  return current < previous - 0.15 || current - previous > 1.25
}
