import { describe, expect, it } from 'vitest'
import {
  CMSClient,
  CMSError,
  CMSRequestBuilder,
  HttpClient,
  HttpRequestInit,
  HttpResponse,
  RemoteConfigService,
  parseCMSCategories,
  parseCMSDetail,
  parseCMSList,
  parsePlaySources
} from '../src/core'

const encoder = new TextEncoder()

function mockHttp(
  handler: (request: HttpRequestInit) => { status?: number; body: string }
): { client: HttpClient; requests: HttpRequestInit[] } {
  const requests: HttpRequestInit[] = []
  const client: HttpClient = {
    async send(request: HttpRequestInit): Promise<HttpResponse> {
      requests.push(request)
      const result = handler(request)
      return {
        status: result.status ?? 200,
        body: encoder.encode(result.body)
      }
    }
  }
  return { client, requests }
}

const base = 'https://cms.example.com/api.php/provide/vod/'

describe('CMSRequestBuilder', () => {
  it('builds URLs and preserves extra provider parameters while replacing managed keys', () => {
    expect(CMSRequestBuilder.categoriesURL(base)).toBe(`${base}?ac=list`)
    expect(CMSRequestBuilder.videosURL(base, '2', 2)).toBe(`${base}?ac=videolist&t=2&pg=2`)
    expect(CMSRequestBuilder.videosURL(base, undefined, 1)).toBe(`${base}?ac=videolist&pg=1`)
    expect(CMSRequestBuilder.searchURL(base, ' 星海 ', 1)).toBe(
      `${base}?ac=videolist&wd=${encodeURIComponent('星海')}&pg=1`
    )
    expect(CMSRequestBuilder.detailURL(base, '101')).toBe(`${base}?ac=detail&ids=101`)
    expect(CMSRequestBuilder.legacyDetailURL(base, '101')).toBe(`${base}?ac=videolist&ids=101`)

    const withParams = 'http://cms2.example.com/api.php/provide/vod/?ac=list&at=json&from=abc'
    expect(CMSRequestBuilder.videosURL(withParams, '1', 1)).toBe(
      'http://cms2.example.com/api.php/provide/vod/?at=json&from=abc&ac=videolist&t=1&pg=1'
    )
  })

  it('rejects empty keyword and video id', () => {
    expect(() => CMSRequestBuilder.searchURL(base, '   ', 1)).toThrowError('请输入搜索关键词')
    expect(() => CMSRequestBuilder.detailURL(base, '  ')).toThrowError('影片 ID 不能为空')
  })
})

describe('CMSResponseParser', () => {
  it('parses categories from class and nested wrappers with dedupe', () => {
    const categories = parseCMSCategories(
      '{"code":1,"class":[{"type_id":1,"type_name":"电影"},{"type_id":2,"type_name":"剧集"},{"type_id":1,"type_name":"重复"}],"list":[],"page":1,"pagecount":1}'
    )
    expect(categories).toEqual([
      { id: '1', name: '电影' },
      { id: '2', name: '剧集' }
    ])
    const wrapped = parseCMSCategories(
      '{"data":{"class":[{"typeId":"3","typeName":"<b>动漫</b>"}]}}'
    )
    expect(wrapped).toEqual([{ id: '3', name: '动漫' }])
  })

  it('parses lists with pageindex/recordcount aliases and normalized posters', () => {
    const page = parseCMSList(
      JSON.stringify({
        pageindex: 2,
        pagecount: 5,
        pagesize: 30,
        recordcount: 120,
        list: [
          {
            vod_id: 101,
            vod_name: '<em>星海</em>航线',
            vod_pic: '//img.example.com/a.jpg',
            vod_remarks: 'HD',
            vod_year: '2024',
            type_name: '科幻'
          }
        ]
      }),
      base
    )
    expect(page.page).toBe(2)
    expect(page.pageCount).toBe(5)
    expect(page.total).toBe(120)
    expect(page.limit).toBe(30)
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      id: '101',
      name: '星海航线',
      posterURL: 'https://img.example.com/a.jpg',
      remarks: 'HD',
      year: '2024',
      typeName: '科幻'
    })
  })

  it('supports data array/data.list/videos/result wrappers and pageCount calculation', () => {
    const dataArray = parseCMSList('{"data":[{"vod_id":1,"vod_name":"A"}]}')
    expect(dataArray.items).toHaveLength(1)

    const dataList = parseCMSList(
      '{"data":{"list":[{"vod_id":2,"vod_name":"B"}],"page":1,"pagecount":2}}'
    )
    expect(dataList.pageCount).toBe(2)

    const videos = parseCMSList('{"data":{"videos":[{"vod_id":3,"vod_name":"C"}]}}')
    expect(videos.items[0].name).toBe('C')

    const result = parseCMSList(
      '{"result":{"list":[{"vod_id":4,"vod_name":"D"}],"total":95,"limit":20}}'
    )
    expect(result.pageCount).toBe(5)

    const empty = parseCMSList('{"class":[{"type_id":1,"type_name":"电影"}]}')
    expect(empty.items).toEqual([])
  })

  it('surfaces API errors, HTML and short plain-text responses', () => {
    expect(() => parseCMSList('{"code":0,"msg":"ac=detail not supported"}')).toThrowError(
      '接口返回错误：ac=detail not supported'
    )
    expect(() => parseCMSList('<html><body>anti-bot</body></html>')).toThrowError(
      /接口返回了 HTML 页面/
    )
    expect(() => parseCMSList('暂不支持搜索')).toThrowError('接口返回错误：接口返回：暂不支持搜索')
    expect(() => parseCMSList('{"code":1}')).toThrowError('接口响应无法识别：响应缺少 list 数组')
    expect(() => parseCMSList('')).toThrowError('接口返回格式错误：响应内容为空')
    const jsonp = parseCMSList('cb({"list":[{"vod_id":9,"vod_name":"JSONP"}]});')
    expect(jsonp.items[0].name).toBe('JSONP')
  })

  it('parses details with HTML content and multiple play sources', () => {
    const detail = parseCMSDetail(
      JSON.stringify({
        list: [
          {
            vod_id: 101,
            vod_name: '星海航线',
            vod_content: '<p>第一段</p><p>第二段</p>',
            vod_director: '导演A',
            vod_actor: '演员B',
            vod_area: '中国大陆',
            vod_lang: '国语',
            vod_score: '8.5',
            vod_time: '2026-12-21',
            vod_play_from: 'm3u8$$$mp4',
            vod_play_url:
              '第1集$https://cdn.example.com/1.m3u8#第2集$https://cdn.example.com/2.m3u8$$$正片$https://cdn.example.com/full.mp4'
          }
        ]
      }),
      base
    )
    expect(detail.summary.name).toBe('星海航线')
    expect(detail.content).toBe('第一段\n第二段')
    expect(detail.director).toBe('导演A')
    expect(detail.actors).toBe('演员B')
    expect(detail.score).toBe('8.5')
    expect(detail.playSources).toHaveLength(2)
    expect(detail.playSources[0].name).toBe('m3u8')
    expect(detail.playSources[0].episodes.map((episode) => episode.title)).toEqual(['第1集', '第2集'])
    expect(detail.playSources[0].episodes[0].rawURL).toBe('https://cdn.example.com/1.m3u8')
    expect(detail.playSources[1].episodes[0].title).toBe('正片')
  })

  it('parses play URLs with HTML entities, missing titles, duplicates and line breaks', () => {
    expect(parsePlaySources('m3u8', '')).toEqual([])

    const sources = parsePlaySources(
      '线路A$$$线路B',
      '第1集$https://cdn.example.com/1.m3u8#第1集$https://cdn.example.com/1.m3u8#https://cdn.example.com/2.m3u8$$$网页$https://example.com/player.html?a=1$b=2#第2集$https://cdn.example.com/x$y'
    )
    expect(sources).toHaveLength(2)
    expect(sources[0].name).toBe('线路A')
    expect(sources[0].episodes).toHaveLength(2)
    expect(sources[0].episodes[1].title).toBe('02')
    expect(sources[0].episodes[1].rawURL).toBe('https://cdn.example.com/2.m3u8')
    expect(sources[1].episodes[0].rawURL).toBe('https://example.com/player.html?a=1$b=2')

    const htmlEntities = parsePlaySources('HD', '第1集 &amp; 预告$https://cdn.example.com/a.m3u8')
    expect(htmlEntities[0].episodes[0].title).toBe('第1集 & 预告')

    const untitled = parsePlaySources('', 'https://cdn.example.com/bare.m3u8')
    expect(untitled[0].name).toBe('线路 1')
    expect(untitled[0].episodes[0].title).toBe('01')
  })

  it('rejects empty detail lists', () => {
    expect(() => parseCMSDetail('{"code":1,"list":[]}')).toThrowError('接口未返回该影片详情')
    expect(() => parseCMSDetail('{"code":1,"data":{}}')).toThrowError('响应缺少影片详情')
  })
})

describe('CMSClient', () => {
  it('fetches categories, list, search and detail with expected requests', async () => {
    const { client, requests } = mockHttp((request) => {
      const url = new URL(request.url)
      const params = Object.fromEntries(url.searchParams)
      switch (params.ac) {
        case 'list':
          return {
            body: '{"code":1,"class":[{"type_id":1,"type_name":"电影"},{"type_id":2,"type_name":"剧集"}],"list":[],"page":1,"pagecount":1}'
          }
        case 'videolist':
          if (params.wd !== undefined) {
            return {
              body: '{"code":1,"page":1,"pagecount":1,"list":[{"vod_id":101,"vod_name":"星海航线"}]}'
            }
          }
          return {
            body: '{"code":1,"page":2,"pagecount":3,"list":[{"vod_id":101,"vod_name":"星海航线"}]}'
          }
        case 'detail':
          return {
            body: '{"code":1,"list":[{"vod_id":101,"vod_name":"星海航线","vod_play_from":"m3u8","vod_play_url":"第1集$https://cdn.example.com/1.m3u8"}]}'
          }
        default:
          throw new Error(`unexpected ${request.url}`)
      }
    })
    const cms = new CMSClient(client)

    const categories = await cms.fetchCategories(base)
    expect(categories.map((item) => item.name)).toEqual(['电影', '剧集'])

    const page = await cms.fetchVideos(base, '2', 2)
    expect(page.page).toBe(2)
    expect(page.pageCount).toBe(3)
    expect(requests[1].url).toBe(`${base}?ac=videolist&t=2&pg=2`)

    const search = await cms.search(base, ' 星海 ', 1)
    expect(search.items[0].name).toBe('星海航线')
    expect(requests[2].url).toBe(`${base}?ac=videolist&wd=${encodeURIComponent('星海')}&pg=1`)

    const detail = await cms.fetchDetail(base, '101')
    expect(detail.playSources[0].episodes[0].rawURL).toBe('https://cdn.example.com/1.m3u8')
    expect(requests).toHaveLength(4)
    expect(requests[0].userAgent).toBe('MacBox/0.2 (desktop; Electron)')
  })

  it('rejects empty keyword without sending a request', async () => {
    const { client, requests } = mockHttp(() => {
      throw new Error('no request expected')
    })
    const cms = new CMSClient(client)
    await expect(cms.search(base, '   ', 1)).rejects.toMatchObject({ code: 'invalidKeyword' })
    expect(requests).toHaveLength(0)
  })

  it('falls back to legacy detail endpoint on API error, empty list, or HTML primary', async () => {
    const { client, requests } = mockHttp((request) => {
      const params = new URL(request.url).searchParams
      const ac = params.get('ac')
      if (ac === 'detail') {
        return { body: '{"code":0,"msg":"ac=detail not supported"}' }
      }
      return {
        body: '{"code":1,"list":[{"vod_id":101,"vod_name":"回退影片","vod_play_from":"mp4","vod_play_url":"正片$https://cdn.example.com/101.mp4"}]}'
      }
    })
    const detail = await new CMSClient(client).fetchDetail(base, '101')
    expect(detail.summary.name).toBe('回退影片')
    expect(detail.playSources[0].episodes[0].rawURL).toBe('https://cdn.example.com/101.mp4')
    expect(requests).toHaveLength(2)

    const htmlMock = mockHttp((request) => {
      const params = new URL(request.url).searchParams
      if (params.get('ac') === 'detail') return { body: '<html>error</html>' }
      return {
        body: '{"code":1,"list":[{"vod_id":8,"vod_name":"回退","vod_play_url":"https://cdn.example.com/8.mp4"}]}'
      }
    })
    const fallback = await new CMSClient(htmlMock.client).fetchDetail(base, '8')
    expect(fallback.summary.name).toBe('回退')

    const emptyPrimary = mockHttp((request) => {
      const params = new URL(request.url).searchParams
      if (params.get('ac') === 'detail') {
        return { body: '{"code":1,"list":[{"vod_id":7,"vod_name":"无源"}]}' }
      }
      return {
        body: '{"code":1,"list":[{"vod_id":7,"vod_name":"无源","vod_play_url":"https://cdn.example.com/7.mp4"}]}'
      }
    })
    const legacy = await new CMSClient(emptyPrimary.client).fetchDetail(base, '7')
    expect(legacy.playSources).toHaveLength(1)
  })

  it('surfaces HTTP, JSON/HTML and network failures', async () => {
    const failing = mockHttp(() => ({ status: 500, body: 'server error' }))
    await expect(new CMSClient(failing.client).fetchCategories(base)).rejects.toMatchObject({
      code: 'httpStatus',
      detail: 500
    })

    const html = mockHttp(() => ({ body: '<html><body>anti-bot</body></html>' }))
    await expect(new CMSClient(html.client).fetchVideos(base, '1', 1)).rejects.toMatchObject({
      code: 'invalidJSON'
    })

    const networkClient: HttpClient = {
      async send() {
        throw new Error('无法连接到服务器')
      }
    }
    await expect(new CMSClient(networkClient).fetchCategories(base)).rejects.toEqual(
      expect.objectContaining({ code: 'network', message: '网络请求失败：无法连接到服务器' })
    )
    expect(new CMSError('invalidKeyword').message).toBe('请输入搜索关键词')
  })
})

describe('RemoteConfigService', () => {
  it('fetches, decodes and parses remote config', async () => {
    const raw =
      '{"name":"远程配置","sites":[{"key":"a","name":"A","type":1,"api":"https://example.com/api.php/provide/vod/"}]}'
    const { client, requests } = mockHttp(() => ({ body: raw }))
    const result = await new RemoteConfigService(client).fetchConfig(
      'https://config.example.com/tvbox.json'
    )
    expect(requests[0].url).toBe('https://config.example.com/tvbox.json')
    expect(result.rawContent).toBe(raw)
    expect(result.config.sites).toHaveLength(1)
    expect(result.config.name).toBe('远程配置')
  })

  it('uses the canonical document model for repository directories', async () => {
    const directory = mockHttp(() => ({
      body: '{"name":"目录","urls":[{"name":"子配置","url":"./child"}]}'
    }))
    const service = new RemoteConfigService(directory.client)
    const result = await service.fetchDocument('https://config.example.com/root')
    expect(result.document.kind).toBe('directory')
    if (result.document.kind === 'directory') {
      expect(result.document.directory.entries[0].resolvedURL).toBe('https://config.example.com/child')
    }
    await expect(service.fetchConfig('https://config.example.com/root')).rejects.toMatchObject({
      code: 'unsupportedContent',
      message: expect.stringContaining('多仓目录')
    })
  })

  it('rejects non-JSON, HTTP errors and invalid URLs', async () => {
    const html = mockHttp(() => ({ body: '<html>nope</html>' }))
    await expect(
      new RemoteConfigService(html.client).fetchConfig('https://config.example.com/tvbox.json')
    ).rejects.toMatchObject({ code: 'unsupportedContent' })

    const notFound = mockHttp(() => ({ status: 404, body: 'missing' }))
    await expect(
      new RemoteConfigService(notFound.client).fetchConfig('https://config.example.com/tvbox.json')
    ).rejects.toMatchObject({ code: 'httpStatus', detail: 404 })

    const invalid = mockHttp(() => ({ body: '{}' }))
    await expect(
      new RemoteConfigService(invalid.client).fetchConfig('ftp://config.example.com/tvbox.json')
    ).rejects.toMatchObject({ code: 'invalidURL' })
  })
})
