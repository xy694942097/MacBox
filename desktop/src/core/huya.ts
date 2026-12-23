import type { CMSCategory, CMSPage, CMSVideoSummary } from './cmsModels'
import type { ResourceDetail, ResourcePlaySource } from './resourceDetail'
import { buildHttpRequest, type HttpClient } from './http'
import {
  asArray, asObject, decodeUtf8, getBool, getInt, getNonEmptyString, looseString, type JsonObject
} from './jsonValue'

export const huyaCategories: CMSCategory[] = [
  { id: '1', name: '英雄联盟' },
  { id: '2336', name: '王者荣耀' },
  { id: '862', name: 'CS2' },
  { id: '5937', name: '无畏契约' },
  { id: '4', name: '穿越火线' },
  { id: '7', name: 'DOTA2' },
  { id: '100032', name: '主机游戏' },
  { id: '1663', name: '星秀' },
  { id: '2165', name: '户外' },
  { id: '2135', name: '一起看' },
  { id: '3793', name: '音乐' }
]

const roomPattern = /^[1-9]\d{0,14}$/
const cdnPattern = /^[A-Z0-9]{1,16}$/

export type HuyaStreamProtocol = 'flv' | 'hls'

export interface HuyaEpisodeRef {
  roomId: string
  protocol: HuyaStreamProtocol
  cdn?: string
}

export interface HuyaStreamLine {
  protocol: HuyaStreamProtocol
  cdn: string
  url: string
}

export interface HuyaResolvedPlayback {
  url: string
  format: { kind: 'flv' } | { kind: 'm3u8' }
  qualityLabel: string
  isLive: true
}

const CDN_LABELS: Record<string, string> = {
  TX: '腾讯线路',
  HS: '火山线路',
  AL: '阿里线路',
  HW: '华为线路',
  WS: '网宿线路',
  HY: '虎牙线路'
}

export function huyaCdnLabel(cdn: string): string {
  const upper = cdn.toUpperCase()
  const base = CDN_LABELS[upper]
  return base ? `${base} (${upper})` : `${upper} 线路`
}

export function parseHuyaEpisodeURL(rawURL: string): HuyaEpisodeRef | undefined {
  const typed = /^huya:\/\/(flv|hls)\/([A-Z0-9]{1,16})\/([1-9]\d{0,14})$/.exec(rawURL)
  if (typed) {
    return {
      protocol: typed[1] as HuyaStreamProtocol,
      cdn: typed[2],
      roomId: typed[3]
    }
  }
  const simple = /^huya:\/\/([1-9]\d{0,14})$/.exec(rawURL)
  if (simple) {
    return {
      protocol: 'hls',
      roomId: simple[1]
    }
  }
  return undefined
}

export function huyaEpisodeRoom(rawURL: string): string | undefined {
  return parseHuyaEpisodeURL(rawURL)?.roomId
}

export function huyaEpisodeFormat(rawURL: string): { kind: 'flv' } | { kind: 'm3u8' } | undefined {
  const parsed = parseHuyaEpisodeURL(rawURL)
  if (!parsed) return undefined
  return parsed.protocol === 'flv' ? { kind: 'flv' } : { kind: 'm3u8' }
}

function restricted(item: JsonObject): boolean {
  return ['isRoomPay', 'isWatchTogetherVip'].some(
    (key) => key in item && getBool(item, key) !== false
  )
}

function sanitizePoster(poster: string | undefined): string | undefined {
  if (!poster) return undefined
  const https = poster.replace(/^http:/i, 'https:')
  return /^https:\/\/[a-z0-9.-]+\.msstatic\.com\//i.test(https) ? https : undefined
}

function summary(item: JsonObject, id: string): CMSVideoSummary {
  const poster = getNonEmptyString(item, 'screenshot')
  return {
    id,
    name: getNonEmptyString(item, 'introduction') ?? getNonEmptyString(item, 'roomName') ?? `直播间 ${id}`,
    typeName: getNonEmptyString(item, 'gameFullName'),
    remarks: getNonEmptyString(item, 'nick'),
    posterURL: sanitizePoster(poster)
  }
}

function searchSummary(item: JsonObject, id: string): CMSVideoSummary {
  const poster = getNonEmptyString(item, 'game_screenshot') ?? getNonEmptyString(item, 'game_imgUrl')
  const title =
    getNonEmptyString(item, 'game_introduction') ??
    getNonEmptyString(item, 'game_roomName') ??
    getNonEmptyString(item, 'game_nick') ??
    `直播间 ${id}`
  return {
    id,
    name: title,
    typeName: getNonEmptyString(item, 'gameName'),
    remarks: getNonEmptyString(item, 'game_nick'),
    posterURL: sanitizePoster(poster)
  }
}

function extractCdnCode(line: JsonObject, index: number): string {
  const raw = getNonEmptyString(line, 'cdnType')?.toUpperCase()
  if (raw && cdnPattern.test(raw)) return raw
  return `CDN${index + 1}`
}

// Preserve the CDN's query verbatim. Never fabricate credentials or cross-rewrite FLV/HLS URLs.
function extractLines(
  stream: JsonObject | undefined,
  protocol: HuyaStreamProtocol
): HuyaStreamLine[] {
  const urlPattern =
    protocol === 'flv'
      ? /^https?:\/\/[a-z0-9-]+\.flv\.huya\.com\/[^?#\s\\]+\.flv(?:\?[^#\s]*)?$/i
      : /^https?:\/\/[a-z0-9-]+\.hls\.huya\.com\/[^?#\s\\]+\.m3u8(?:\?[^#\s]*)?$/i
  const rawLines = asArray(asObject(stream?.[protocol])?.multiLine) ?? []
  const seen = new Set<string>()
  const lines: HuyaStreamLine[] = []
  for (let i = 0; i < rawLines.length; i += 1) {
    const obj = asObject(rawLines[i])
    const url = obj?.url
    if (!obj || typeof url !== 'string' || !urlPattern.test(url)) continue
    const cdn = extractCdnCode(obj, i)
    if (seen.has(cdn)) continue
    seen.add(cdn)
    lines.push({ protocol, cdn, url: url.replace(/^http:/i, 'https:') })
  }
  if (protocol === 'hls' && lines.length > 1) {
    // Prefer non-TX HLS CDNs (e.g. HS) first, as TX HLS frequently returns 403 while HS returns 200.
    lines.sort((a, b) => Number(a.cdn === 'TX') - Number(b.cdn === 'TX'))
  }
  return lines
}

export class HuyaClient {
  constructor(private readonly http: HttpClient) {}

  private async requestJson(url: string): Promise<JsonObject> {
    const response = await this.http.send(buildHttpRequest(url, 10000))
    if (response.status !== 200) throw new Error(`虎牙请求失败（HTTP ${response.status}）`)
    let root: JsonObject | undefined
    try {
      root = asObject(JSON.parse(decodeUtf8(response.body)))
    } catch {
      throw new Error('虎牙未返回 JSON，请稍后重试')
    }
    if (!root) throw new Error('虎牙接口暂不可用')
    return root
  }

  private async request(url: string): Promise<JsonObject> {
    const root = await this.requestJson(url)
    const data = asObject(root.data)
    if (getInt(root, 'status') !== 200 || !data) throw new Error('虎牙接口暂不可用')
    return data
  }

  async fetchVideos(category: string | undefined, page: number): Promise<CMSPage> {
    if (category && !huyaCategories.some((entry) => entry.id === category)) throw new Error('虎牙分类无效')
    if (!Number.isSafeInteger(page) || page < 1) throw new Error('虎牙页码无效')
    const game = category ? `&gameId=${category}` : ''
    const data = await this.request(
      `https://www.huya.com/cache.php?m=LiveList&do=getLiveListByPage${game}&tagAll=0&page=${page}`
    )
    const rooms = asArray(data.datas)
    if (!rooms) throw new Error('虎牙未返回房间列表')
    const items: CMSVideoSummary[] = []
    for (const room of rooms) {
      const item = asObject(room)
      const id = item && getNonEmptyString(item, 'profileRoom')
      if (item && id && roomPattern.test(id) && !restricted(item)) items.push(summary(item, id))
    }
    return { items, page, pageCount: Math.max(page, getInt(data, 'totalPage') ?? page) }
  }

  async search(keyword: string, page = 1): Promise<CMSPage> {
    const trimmed = keyword.trim()
    if (!trimmed) throw new Error('搜索关键词不能为空')
    if (!Number.isSafeInteger(page) || page < 1) throw new Error('虎牙页码无效')
    const rows = 40
    const start = (page - 1) * rows
    const url =
      `https://search.cdn.huya.com/?m=Search&do=getSearchContent&q=${encodeURIComponent(trimmed)}` +
      `&uid=0&v=4&typ=-5&livestate=0&rows=${rows}&start=${start}`
    const root = await this.requestJson(url)
    const liveGroup = asObject(asObject(root.response)?.['3'])
    const docs = asArray(liveGroup?.docs) ?? []
    const items: CMSVideoSummary[] = []
    const seen = new Set<string>()
    for (const doc of docs) {
      const item = asObject(doc)
      const id = item ? looseString(item.room_id)?.trim() : undefined
      if (!item || !id || !roomPattern.test(id) || seen.has(id) || restricted(item)) continue
      seen.add(id)
      items.push(searchSummary(item, id))
    }
    const total = liveGroup ? getInt(liveGroup, 'numFound') : undefined
    const pageCount = total !== undefined ? Math.max(1, Math.ceil(total / rows)) : page
    return { items, page, pageCount, total }
  }

  private async room(id: string) {
    if (!roomPattern.test(id)) throw new Error('虎牙房间号无效')
    const data = await this.request(`https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=${id}`)
    const live = asObject(data.liveData)
    if (data.liveStatus !== 'ON' || (data.realLiveStatus ?? 'ON') !== 'ON' || !live) {
      throw new Error('该直播间当前未开播')
    }
    if (getBool(data, 'isRoomPay') !== false || restricted(data) || restricted(live)) {
      throw new Error('仅支持虎牙免费公开直播间')
    }
    const stream = asObject(data.stream)
    return {
      info: summary(live, id),
      flv: extractLines(stream, 'flv'),
      hls: extractLines(stream, 'hls')
    }
  }

  async fetchDetail(id: string): Promise<ResourceDetail> {
    const { info, flv, hls } = await this.room(id)
    const playSources: ResourcePlaySource[] = []
    // HLS first: measured public FLV URLs end their chunked response after roughly
    // half a second, so only HLS sustains a live session without re-resolving.
    if (hls.length > 0) {
      playSources.push({
        id: playSources.length,
        name: 'HLS 直播',
        episodes: hls.map((line, index) => ({
          id: index,
          title: huyaCdnLabel(line.cdn),
          rawURL: `huya://hls/${line.cdn}/${id}`
        }))
      })
    }
    if (flv.length > 0) {
      playSources.push({
        id: playSources.length,
        name: 'FLV 直播',
        episodes: flv.map((line, index) => ({
          id: index,
          title: huyaCdnLabel(line.cdn),
          rawURL: `huya://flv/${line.cdn}/${id}`
        }))
      })
    }
    return { summary: info, playSources }
  }

  async resolvePlayback(rawURL: string): Promise<HuyaResolvedPlayback> {
    const parsed = parseHuyaEpisodeURL(rawURL)
    if (!parsed) throw new Error('虎牙播放请求无效')
    const { flv, hls } = await this.room(parsed.roomId)
    const pool = parsed.protocol === 'flv' ? flv : hls
    const chosen =
      (parsed.cdn ? pool.find((line) => line.cdn === parsed.cdn) : undefined) ?? pool[0]
    if (!chosen) {
      throw new Error(
        parsed.protocol === 'flv'
          ? '该房间当前没有公开 FLV 线路，请切换 HLS 线路'
          : '该房间当前没有公开 HLS 线路，请切换 FLV 线路'
      )
    }
    return {
      url: chosen.url,
      format: chosen.protocol === 'flv' ? { kind: 'flv' } : { kind: 'm3u8' },
      qualityLabel: `${chosen.protocol.toUpperCase()} · ${huyaCdnLabel(chosen.cdn)}`,
      isLive: true
    }
  }
}
