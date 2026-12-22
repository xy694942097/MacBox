import { describe, expect, it } from 'vitest'
import { HuyaClient, huyaEpisodeFormat, parseHuyaEpisodeURL } from '../src/core/huya'
import { parseTVBoxConfigText } from '../src/core/tvbox'

const live = { profileRoom: 518518, introduction: '公开直播', nick: '主播', isWatchTogetherVip: 0 }
const flvTx = 'http://tx.flv.huya.com/src/demo.flv?ratio=0&opaque=flv_tx'
const flvHs = 'http://hs.flv.huya.com/src/demo.flv?ratio=0&opaque=flv_hs'
const hlsTx = 'http://tx.hls.huya.com/src/demo.m3u8?ratio=0&opaque=hls_tx'
const hlsHs = 'http://hs.hls.huya.com/src/demo.m3u8?ratio=0&opaque=hls_hs'

const room = {
  liveStatus: 'ON',
  realLiveStatus: 'ON',
  isRoomPay: false,
  liveData: live,
  stream: {
    flv: {
      multiLine: [
        { cdnType: 'TX', url: flvTx },
        { cdnType: 'HS', url: flvHs }
      ]
    },
    hls: {
      multiLine: [
        { cdnType: 'TX', url: hlsTx },
        { cdnType: 'HS', url: hlsHs }
      ]
    }
  }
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
  it('recognizes Huya drpy2 rules without enabling other scripts or changing Huya CMS', () => {
    const rule = { key: '虎牙直播js', type: 3, api: './libs/js/drpy2.min.js', ext: './libs/js/虎牙直播.js' }
    const remoteRule = {
      key: '虎牙js',
      type: 3,
      api: 'https://example.org/EXT/drpy2.min.js',
      ext: 'https://example.org/EXT/虎牙.js'
    }
    const sites = [
      rule,
      remoteRule,
      { ...rule, ext: './libs/js/其他.js' },
      { ...rule, api: 'csp_Huya' },
      { ...rule, jar: './remote.jar' },
      { type: 1, key: '虎牙', api: 'https://www.huyaapi.com/api.php' }
    ]
    expect(parseTVBoxConfigText(JSON.stringify({ sites })).sites.map((site) => site.compatibility.kind)).toEqual([
      'huyaLive',
      'huyaLive',
      // Another drpy2 rule stays a JS Spider, which is disabled until the source is authorized.
      'jsSpider',
      // CSP/Android Spider remains disabled until its own source is authorized.
      'androidSpider',
      // An explicit JS API stays on QuickJS even when legacy JAR metadata exists.
      'jsSpider',
      'appleCMSJSON'
    ])
  })

  it('uses fixed list endpoints and filters restricted or invalid rooms', async () => {
    const requests: string[] = []
    const client = fixture(
      {
        totalPage: 3,
        datas: [live, { ...live, isRoomPay: '1' }, { ...live, isWatchTogetherVip: 1 }, { profileRoom: 'bad' }]
      },
      requests
    )
    const result = await client.fetchVideos('1', 2)
    expect(result).toMatchObject({ page: 2, pageCount: 3, items: [{ id: '518518', remarks: '主播' }] })
    await expect(client.fetchVideos('1&extra=1', 1)).rejects.toThrow()
    await expect(client.fetchDetail('../')).rejects.toThrow()
    await expect(client.resolvePlayback('https://example.org/')).rejects.toThrow()
    expect(requests).toEqual([
      'https://www.huya.com/cache.php?m=LiveList&do=getLiveListByPage&gameId=1&tagAll=0&page=2'
    ])
  })

  it('exposes multi-CDN FLV and HLS lines without leaking temporary URLs and prioritizes non-TX HLS', async () => {
    const requests: string[] = []
    const client = fixture(room, requests)
    const detail = await client.fetchDetail('518518')
    expect(JSON.stringify(detail)).not.toContain('opaque')

    expect(detail.playSources.map((s) => s.name)).toEqual(['HLS 直播', 'FLV 直播'])
    // Non-TX HLS (HS) prioritized ahead of TX HLS.
    expect(detail.playSources[0].episodes.map((e) => e.rawURL)).toEqual([
      'huya://hls/HS/518518',
      'huya://hls/TX/518518'
    ])
    expect(detail.playSources[1].episodes.map((e) => e.rawURL)).toEqual([
      'huya://flv/TX/518518',
      'huya://flv/HS/518518'
    ])

    expect(parseHuyaEpisodeURL('huya://flv/TX/518518')).toEqual({
      protocol: 'flv',
      cdn: 'TX',
      roomId: '518518'
    })
    expect(huyaEpisodeFormat('huya://flv/TX/518518')).toEqual({ kind: 'flv' })
    expect(huyaEpisodeFormat('huya://hls/HS/518518')).toEqual({ kind: 'm3u8' })

    const resolvedFlv = await client.resolvePlayback('huya://flv/TX/518518')
    expect(resolvedFlv).toMatchObject({
      url: flvTx.replace('http:', 'https:'),
      format: { kind: 'flv' },
      isLive: true
    })

    const resolvedHls = await client.resolvePlayback('huya://hls/HS/518518')
    expect(resolvedHls).toMatchObject({
      url: hlsHs.replace('http:', 'https:'),
      format: { kind: 'm3u8' },
      isLive: true
    })

    expect(requests).toEqual(
      Array(3).fill('https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=518518')
    )
  })

  it('searches live rooms via Huya public search API', async () => {
    const requests: string[] = []
    const client = new HuyaClient({
      async send({ url }) {
        requests.push(url)
        return {
          status: 200,
          body: new TextEncoder().encode(
            JSON.stringify({
              response: {
                '3': {
                  numFound: 2,
                  docs: [
                    {
                      room_id: 333003,
                      game_introduction: '姿态直播间',
                      game_nick: 'Zz1tai',
                      gameName: '英雄联盟',
                      game_screenshot: 'https://live-cover.msstatic.com/demo.jpg'
                    },
                    { room_id: 'invalid' }
                  ]
                }
              }
            })
          )
        }
      }
    })
    const result = await client.search('姿态', 1)
    expect(result.items).toEqual([
      {
        id: '333003',
        name: '姿态直播间',
        typeName: '英雄联盟',
        remarks: 'Zz1tai',
        posterURL: 'https://live-cover.msstatic.com/demo.jpg'
      }
    ])
    expect(requests[0]).toContain('https://search.cdn.huya.com/?m=Search&do=getSearchContent&q=')
  })

  it.each([
    { liveStatus: 'OFF' },
    { realLiveStatus: 'OFF' },
    { isRoomPay: true },
    { liveData: { ...live, isWatchTogetherVip: '1' } }
  ])('rejects unavailable rooms %j', async (flags) => {
    await expect(fixture({ ...room, ...flags }).resolvePlayback('huya://flv/TX/518518')).rejects.toThrow()
  })

  it.each([
    'https://tx.hls.huya.com.evil.test/v.m3u8',
    'https://tx.hls.huya.com@evil.test/v.m3u8',
    'https://tx.hls.huya.com/v.flv',
    'javascript:alert(0)'
  ])('rejects invalid HLS %s and never cross-rewrites FLV to HLS', async (url) => {
    const stream = {
      hls: { multiLine: [{ cdnType: 'TX', url }] },
      flv: { multiLine: [{ cdnType: 'TX', url: flvTx }] }
    }
    const client = fixture({ ...room, stream })
    const detail = await client.fetchDetail('518518')
    expect(detail.playSources.map((s) => s.name)).toEqual(['FLV 直播'])
    await expect(client.resolvePlayback('huya://hls/TX/518518')).rejects.toThrow('HLS')
  })
})
