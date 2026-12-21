import type { CMSCategory, CMSPage, CMSVideoDetail, CMSVideoSummary } from './cmsModels'
import { buildHttpRequest, type HttpClient } from './http'
import {
  asArray, asObject, decodeUtf8, getBool, getInt, getNonEmptyString, type JsonObject
} from './jsonValue'

export const huyaCategories: CMSCategory[] = [
  { id: '1', name: '英雄联盟' },
  { id: '2336', name: '王者荣耀' },
  { id: '862', name: 'CS2' },
  { id: '5937', name: '无畏契约' },
  { id: '2165', name: '户外' },
  { id: '3793', name: '音乐' }
]

const roomPattern = /^[1-9]\d{0,14}$/
export function huyaEpisodeRoom(rawURL: string): string | undefined {
  return /^huya:\/\/([1-9]\d{0,14})$/.exec(rawURL)?.[1]
}

function restricted(item: JsonObject): boolean {
  return ['isRoomPay', 'isWatchTogetherVip'].some(
    (key) => key in item && getBool(item, key) !== false
  )
}

function summary(item: JsonObject, id: string): CMSVideoSummary {
  const poster = getNonEmptyString(item, 'screenshot')
  return {
    id,
    name: getNonEmptyString(item, 'introduction') ?? getNonEmptyString(item, 'roomName') ?? `直播间 ${id}`,
    typeName: getNonEmptyString(item, 'gameFullName'),
    remarks: getNonEmptyString(item, 'nick'),
    posterURL: poster && /^https:\/\/[a-z0-9.-]+\.msstatic\.com\//i.test(poster) ? poster : undefined
  }
}

// Preserve the CDN's query verbatim. Never generate credentials or derive HLS from FLV.
function publicHls(stream: JsonObject | undefined): string | undefined {
  for (const line of asArray(asObject(stream?.hls)?.multiLine) ?? []) {
    const url = asObject(line)?.url
    if (typeof url === 'string' && /^https?:\/\/[a-z0-9-]+\.hls\.huya\.com\/[^?#\s\\]+\.m3u8(?:\?[^#\s]*)?$/i.test(url)) {
      return url.replace(/^http:/i, 'https:')
    }
  }
  return undefined
}

export class HuyaClient {
  constructor(private readonly http: HttpClient) {}

  private async request(url: string): Promise<JsonObject> {
    const response = await this.http.send(buildHttpRequest(url, 10000))
    if (response.status !== 200) throw new Error(`虎牙请求失败（HTTP ${response.status}）`)
    let root: JsonObject | undefined
    try {
      root = asObject(JSON.parse(decodeUtf8(response.body)))
    } catch {
      throw new Error('虎牙未返回 JSON，请在官网确认访问状态')
    }
    const data = asObject(root?.data)
    if (!root || getInt(root, 'status') !== 200 || !data) throw new Error('虎牙接口暂不可用')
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
    return { info: summary(live, id), hls: publicHls(asObject(data.stream)) }
  }

  async fetchDetail(id: string): Promise<CMSVideoDetail> {
    const { info, hls } = await this.room(id)
    return {
      summary: info,
      playSources: hls ? [{
        id: 0, name: '虎牙直播', episodes: [{ id: 0, title: '尝试应用内播放', rawURL: `huya://${id}` }]
      }] : []
    }
  }

  async resolvePlayback(rawURL: string): Promise<string> {
    const id = huyaEpisodeRoom(rawURL)
    if (!id) throw new Error('虎牙播放请求无效')
    const { hls } = await this.room(id)
    if (!hls) throw new Error('未提供公开 HLS 线路，请到虎牙官网观看')
    return hls
  }
}
