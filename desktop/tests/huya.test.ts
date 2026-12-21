import { describe, expect, it } from 'vitest'
import { HuyaClient } from '../src/core/huya'
import { parseTVBoxConfigText } from '../src/core/tvbox'

const live = { profileRoom: 518518, introduction: '公开直播', nick: '主播', isWatchTogetherVip: 0 }
const hls = 'http://tx.hls.huya.com/src/demo.m3u8?ratio=0&opaque=a%2Fb+1'
const room = {
  liveStatus: 'ON', realLiveStatus: 'ON', isRoomPay: false, liveData: live,
  stream: { hls: { multiLine: [{ url: hls }] } }
}

function fixture(data: unknown, requests: string[] = []) {
  return new HuyaClient({
    async send({ url }) {
      requests.push(url)
      return { status: 200, body: new TextEncoder().encode(JSON.stringify({ status: 200, data })) }
    }
  })
}

describe('native Huya', () => {
  it('recognizes the configured rule without enabling other scripts or changing Huya CMS', () => {
    const rule = { key: '虎牙直播js', type: 3, api: './libs/js/drpy2.min.js', ext: './libs/js/虎牙直播.js' }
    const sites = [rule, { ...rule, ext: './libs/js/其他.js' }, { ...rule, api: 'csp_Huya' },
      { ...rule, jar: './remote.jar' }, { type: 1, key: '虎牙', api: 'https://www.huyaapi.com/api.php' }]
    expect(parseTVBoxConfigText(JSON.stringify({ sites })).sites.map((site) => site.compatibility.kind))
      .toEqual(['huyaLive', 'unsupported', 'unsupported', 'unsupported', 'appleCMSJSON'])
  })

  it('uses fixed list endpoints and filters restricted or invalid rooms', async () => {
    const requests: string[] = []
    const client = fixture({ totalPage: 3, datas: [live, { ...live, isRoomPay: '1' },
      { ...live, isWatchTogetherVip: 1 }, { profileRoom: 'bad' }] }, requests)
    const result = await client.fetchVideos('1', 2)
    expect(result).toMatchObject({ page: 2, pageCount: 3, items: [{ id: '518518', remarks: '主播' }] })
    await expect(client.fetchVideos('1&extra=1', 1)).rejects.toThrow()
    await expect(client.fetchDetail('../')).rejects.toThrow()
    await expect(client.resolvePlayback('https://example.org/')).rejects.toThrow()
    expect(requests).toEqual(['https://www.huya.com/cache.php?m=LiveList&do=getLiveListByPage&gameId=1&tagAll=0&page=2'])
  })

  it('keeps temporary addresses out of details and fetches fresh HLS on play', async () => {
    const requests: string[] = []
    const client = fixture(room, requests)
    const detail = await client.fetchDetail('518518')
    expect(JSON.stringify(detail)).not.toContain('opaque')
    const rawURL = detail.playSources[0].episodes[0].rawURL
    expect(rawURL).toBe('huya://518518')
    expect(await client.resolvePlayback(rawURL)).toBe(hls.replace('http:', 'https:'))
    expect(requests).toEqual(Array(2).fill('https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=518518'))
  })

  it.each([{ liveStatus: 'OFF' }, { realLiveStatus: 'OFF' }, { isRoomPay: true },
    { liveData: { ...live, isWatchTogetherVip: '1' } }])('rejects unavailable rooms %j', async (flags) => {
    await expect(fixture({ ...room, ...flags }).resolvePlayback('huya://518518')).rejects.toThrow()
  })

  it.each(['https://tx.hls.huya.com.evil.test/v.m3u8', 'https://tx.hls.huya.com@evil.test/v.m3u8',
    'https://tx.hls.huya.com/v.flv', 'javascript:alert(0)'])('rejects %s and never rewrites FLV', async (url) => {
    const stream = { hls: { multiLine: [{ url }] }, flv: { multiLine: [{ url: 'https://tx.flv.huya.com/v.flv' }] } }
    const client = fixture({ ...room, stream })
    expect((await client.fetchDetail('518518')).playSources).toEqual([])
    await expect(client.resolvePlayback('huya://518518')).rejects.toThrow('HLS')
  })
})
