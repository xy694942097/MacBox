import { describe, expect, it } from 'vitest'
import {
  AliyunClient,
  CloudDriveProviderError,
  HttpClient,
  HttpRequestInit,
  HttpResponse,
  QuarkClient,
  UCClient,
  WoggAccessRestrictedError,
  WoggClient,
  WoggEpisodeURL,
  WoggHTMLParser,
  buildStrictQueryURL,
  cloudFileFromWoggEpisode,
  encodeRFC3986,
  redactSensitiveText
} from '../src/core'

function jsonBody(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value))
}

function httpJson(value: unknown, status = 200): HttpResponse {
  return { status, body: jsonBody(value) }
}

function httpText(text: string, status = 200): HttpResponse {
  return { status, body: new TextEncoder().encode(text) }
}

class MockHttpClient implements HttpClient {
  readonly requests: HttpRequestInit[] = []
  private readonly handler: (request: HttpRequestInit) => HttpResponse | Promise<HttpResponse>

  constructor(handler: (request: HttpRequestInit) => HttpResponse | Promise<HttpResponse>) {
    this.handler = handler
  }

  async send(request: HttpRequestInit): Promise<HttpResponse> {
    this.requests.push(request)
    return this.handler(request)
  }
}

function headerOf(request: HttpRequestInit, name: string): string | undefined {
  const lowered = name.toLowerCase()
  return Object.entries(request.headers ?? {}).find(([key]) => key.toLowerCase() === lowered)?.[1]
}

function pathOf(request: HttpRequestInit): string {
  return new URL(request.url).pathname
}

const sampleSearchHTML = `
<html><head><title>搜索结果古乐风华录-玩偶哥哥共享站 维护中...</title></head><body>
<div class="search-stat"><h1>古乐风华录</h1><h2>搜索"古乐风华录" ，找到 <strong class="mac_total"></strong>部影视作品</h2></div>
<div class="module-items">
<div class="module-search-item"><div class="video-cover"><div class="module-item-cover"><div class="module-item-pic"><img class="lazyload" data-src="https://img.example.com/a.jpg?x=1&amp;y=2" src="placeholder.jpg" alt="古乐风华录"></div></div></div><div class="video-info"><div class="video-info-header"><a class="video-serial" href="/voddetail/136397.html" title="古乐风华录">完结</a><h3><a href="/voddetail/136397.html" title="古乐风华录">古乐风华录</a></h3><div class="video-info-aux"><a href="/vodtype/2.html" title="玩偶剧集" class="tag-link">玩偶剧集</a><div class="tag-link"><a href="/vodsearch/-------------2026.html">2026</a></div></div></div></div></div>
<div class="module-search-item"><div class="video-cover"><div class="module-item-cover"><div class="module-item-pic"><img class="lazyload" data-src="https://img.example.com/b.jpg" alt="4K影片"></div></div></div><div class="video-info"><div class="video-info-header"><a class="video-serial" href="/voddetail/84040.html">4K</a><h3><a href="/voddetail/84040.html" title="4K影片">4K影片</a></h3></div></div></div>
</div></body></html>
`

const sampleHomeHTML = `
<html><head><title>玩偶哥哥共享站</title></head><body>
<nav><a class="nav-link" href="/vodtype/1.html">玩偶电影</a><a class="nav-link" href="/vodtype/2.html">玩偶剧集</a></nav>
<div class="module-list"><div class="module-items">
<div class="module-item"><div class="module-item-pic"><a href="/voddetail/136397.html" title="古乐风华录"><img data-src="https://img.example.com/home-a.jpg?x=1&amp;y=2"></a></div><div class="video-name"><a href="/voddetail/136397.html">古乐风华录</a></div><div class="module-item-text">完结</div></div>
<div class="module-item featured"><div class="module-item-pic"><a href="/voddetail/84040.html" title="4K影片"><img data-src="https://img.example.com/home-b.jpg"></a></div><div class="module-item-text">4K</div></div>
</div></div>
</body></html>
`

const sampleCategoryHTML = `
<html><head><title>玩偶剧集</title></head><body>
<div class="search-stat">共 <strong class="mac_total">73</strong> 部</div>
<div class="module-list"><div class="module-items">
<div class="module-item"><div class="module-item-pic"><a href="/voddetail/136397.html" title="古乐风华录"><img data-src="https://img.example.com/home-a.jpg?x=1&amp;y=2"></a></div><div class="video-name"><a href="/voddetail/136397.html">古乐风华录</a></div><div class="module-item-text">完结</div><a href="/vodtype/2.html">玩偶剧集</a></div>
</div></div><div id="page"><a href="/vodshow/2--------3---.html">下一页</a></div>
</body></html>
`

const sampleDetailHTML = `
<html><head><title>古乐风华录剧情介绍--玩偶哥哥共享站 维护中...</title></head><body>
<div class="video-cover"><div class="module-item-cover"><div class="module-item-pic"><img class="lazyload" alt="古乐风华录" data-src="https://img.example.com/detail.jpg?a=1&amp;b=2" src="placeholder.jpg"></div></div></div>
<div class="video-info"><div class="video-info-header"><h1 class="page-title">古乐风华录</h1><div class="video-info-aux"><a href="/vodtype/2.html" title="玩偶剧集" class="tag-link">玩偶剧集</a><a class="tag-link" href="/vodshow/2-----------2026.html">2026</a><a class="tag-link" href="/vodshow/2-中国大陆----------.html">中国大陆</a></div></div>
<div class="video-info-main"><div class="video-info-items"><span class="video-info-itemtitle">导演：</span><div class="video-info-item video-info-actor"><a href="#">赵一龙</a></div></div><div class="video-info-items"><span class="video-info-itemtitle">主演：</span><div class="video-info-item video-info-actor"><a href="#">李一桐</a><a href="#">陈鑫海</a></div></div><div class="video-info-items"><span class="video-info-itemtitle">年代：</span><div class="video-info-item"><a href="/vodsearch/-------------2026.html">2026</a></div></div><div class="video-info-items"><span class="video-info-itemtitle">集数：</span><div class="video-info-item">完结</div></div><div class="video-info-items"><span class="video-info-itemtitle">剧情：</span><div class="video-info-item video-info-content"><p class="sqjj_a">一段关于古乐器的故事。<span class="sq_jj red">[收起部分]</span></p></div></div></div></div>
<div class="module-list module-player-list sort-list module-downlist selected">
<a class="module-row-text copy" data-clipboard-text="https://pan.quark.cn/s/shareAAA" title="复制"><h4>古乐风华录 - 玩偶哥哥</h4></a>
<a class="module-row-text copy" data-clipboard-text="https://www.alipan.com/s/shareAli?pwd=abcd" title="复制"><h4>阿里云盘</h4></a>
<a class="module-row-text copy" data-clipboard-text="https://drive.uc.cn/s/ucShare123?pwd=abcd" title="复制"><h4>UC网盘</h4></a>
<a class="module-row-text copy" data-clipboard-text="https://pan.baidu.com/s/1baidu?pwd=wogg" title="复制"><h4>百度网盘</h4></a>
<a class="module-row-text copy" data-clipboard-text="https://pan.quark.cn/s/shareAAA" title="duplicate"><h4>duplicate</h4></a>
</div></body></html>
`

describe('Wogg HTML parser', () => {
  it('parses source categories and homepage cards without inventing pagination', () => {
    expect(WoggHTMLParser.parseCategories(sampleHomeHTML)).toEqual([
      { id: '1', name: '玩偶电影' },
      { id: '2', name: '玩偶剧集' }
    ])
    expect(WoggHTMLParser.parseVideos(sampleHomeHTML, 1, false)).toEqual({
      items: [
        {
          id: '136397',
          name: '古乐风华录',
          posterURL: 'https://img.example.com/home-a.jpg?x=1&y=2',
          remarks: '完结'
        },
        {
          id: '84040',
          name: '4K影片',
          posterURL: 'https://img.example.com/home-b.jpg',
          remarks: '4K'
        }
      ],
      page: 1,
      pageCount: 1
    })
  })

  it('keeps category metadata and pagination on category pages', () => {
    expect(WoggHTMLParser.parseVideos(sampleCategoryHTML, 2)).toEqual({
      items: [{
        id: '136397',
        name: '古乐风华录',
        posterURL: 'https://img.example.com/home-a.jpg?x=1&y=2',
        remarks: '完结',
        typeName: '玩偶剧集',
        categoryId: '2'
      }],
      page: 2,
      pageCount: 2,
      total: 73,
      limit: 72
    })
  })

  it('parses search results', () => {
    const items = WoggHTMLParser.parseSearch(sampleSearchHTML, 'https://www.wogg.net')
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: '136397',
      name: '古乐风华录',
      posterURL: 'https://img.example.com/a.jpg?x=1&y=2',
      remarks: '完结',
      year: '2026',
      typeName: '玩偶剧集'
    })
    expect(items[1].id).toBe('84040')
  })

  it('parses detail metadata and deduplicated cloud links for all providers', () => {
    const detail = WoggHTMLParser.parseDetail(
      sampleDetailHTML,
      'https://www.wogg.net',
      '136397'
    )
    expect(detail.summary.name).toBe('古乐风华录')
    expect(detail.summary.posterURL).toBe('https://img.example.com/detail.jpg?a=1&b=2')
    expect(detail.area).toBe('中国大陆')
    expect(detail.director).toBe('赵一龙')
    expect(detail.actors).toBe('李一桐 / 陈鑫海')
    expect(detail.content).toBe('一段关于古乐器的故事。')
    expect(detail.cloudLinks.map((link) => link.provider)).toEqual([
      '夸克网盘',
      '阿里云盘',
      'UC网盘',
      '百度网盘'
    ])
    expect(detail.cloudLinks[0]).toMatchObject({ shareID: 'shareAAA' })
    expect(detail.cloudLinks[1]).toMatchObject({ shareID: 'shareAli', passcode: 'abcd' })
    expect(detail.cloudLinks[2]).toMatchObject({ shareID: 'ucShare123', passcode: 'abcd' })
    expect(detail.cloudLinks[3]).toMatchObject({ shareID: '1baidu', passcode: 'wogg' })
  })
})

describe('Wogg client', () => {
  it('loads the real homepage for discovery and category URLs for browsing', async () => {
    const mock = new MockHttpClient((request) => {
      const path = pathOf(request)
      if (path === '/') return httpText(sampleHomeHTML)
      if (path === '/vodshow/2--------2---.html') return httpText(sampleCategoryHTML)
      throw new Error(`Unexpected request: ${request.url}`)
    })
    const client = new WoggClient(mock, 'https://wogg.example.test')

    await expect(client.categories()).resolves.toEqual([
      { id: '1', name: '玩偶电影' },
      { id: '2', name: '玩偶剧集' }
    ])
    const home = await client.videos(undefined, 1)
    const category = await client.videos('2', 2)

    expect(home.items.map((item) => item.name)).toEqual(['古乐风华录', '4K影片'])
    expect(home.pageCount).toBe(1)
    expect(category).toMatchObject({ page: 2, pageCount: 2, total: 73 })
    expect(mock.requests.map((request) => request.url)).toEqual([
      'https://wogg.example.test/',
      'https://wogg.example.test/',
      'https://wogg.example.test/vodshow/2--------2---.html'
    ])
    expect(mock.requests.every((request) => headerOf(request, 'cookie') === undefined)).toBe(true)
  })

  it('does not turn an unrecognized homepage into an empty catalog', async () => {
    const client = new WoggClient(new MockHttpClient(() => httpText('<html>access denied</html>')))
    await expect(client.videos(undefined, 1)).rejects.toThrow('未返回可识别的列表结构')
  })

  it('reports Cloudflare/access checks without bypass and never sends cookies', async () => {
    const mock = new MockHttpClient(() =>
      httpText('<html lang="en"><head><title>Just a moment...</title></head><body>cloudflare cf-chl</body></html>', 403)
    )
    const client = new WoggClient(mock)
    let caught: unknown
    try {
      await client.search('古乐风华录')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(WoggAccessRestrictedError)
    expect((caught as Error).message).toContain('Cloudflare')
    expect((caught as Error).message).toContain('不会绕过')
    expect(mock.requests).toHaveLength(1)
    expect(mock.requests[0].url).toContain('/vodsearch/-------------.html?wd=')
    expect(headerOf(mock.requests[0], 'cookie')).toBeUndefined()
    expect(headerOf(mock.requests[0], 'user-agent')).toContain('Macintosh')
    expect(headerOf(mock.requests[0], 'referer')).toBe('https://www.wogg.net/')
  })

  it('builds cloud sources and wogg:// episodes from detail links', async () => {
    const mock = new MockHttpClient((request) => {
      const path = pathOf(request)
      if (request.url.startsWith('https://www.wogg.net/voddetail/136397.html')) {
        return httpText(sampleDetailHTML)
      }
      if (request.url.startsWith('https://drive.quark.cn/')) {
        if (path.endsWith('/share/sharepage/token')) {
          return httpJson({ status: 200, code: 0, data: { stoken: 'stq', title: '古乐' } })
        }
        if (path.endsWith('/share/sharepage/detail')) {
          const pdir = new URL(request.url).searchParams.get('pdir_fid')
          if (pdir === '0') {
            return httpJson({
              status: 200,
              code: 0,
              data: { list: [{ fid: 'dirQ', file_name: 'S1', dir: true, share_fid_token: 'dt' }] },
              metadata: { _total: 1 }
            })
          }
          return httpJson({
            status: 200,
            code: 0,
            data: {
              list: [
                {
                  fid: 'q1',
                  file_name: 'E01.mp4',
                  dir: false,
                  size: 100,
                  format_type: 'video/mp4',
                  category: 1,
                  share_fid_token: 'ftQ'
                }
              ]
            },
            metadata: { _total: 1 }
          })
        }
      }
      if (request.url.startsWith('https://api.alipan.com/')) {
        if (path.endsWith('/v2/share_link/get_share_token')) {
          return httpJson({ share_token: 'aliTok', expires_in: 7200 })
        }
        if (path.endsWith('/adrive/v3/file/list')) {
          const body = JSON.parse(String(request.body)) as Record<string, unknown>
          if (body.parent_file_id === 'root') {
            return httpJson({
              items: [{ file_id: 'aDir', drive_id: 'drive1', name: 'S1', type: 'folder' }]
            })
          }
          return httpJson({
            items: [
              {
                file_id: 'a1',
                drive_id: 'drive1',
                name: 'movie.mkv',
                type: 'file',
                size: 123,
                parent_file_id: 'aDir'
              }
            ]
          })
        }
      }
      if (request.url.startsWith('https://pc-api.uc.cn/')) {
        if (path.endsWith('/share/sharepage/token')) {
          return httpJson({ status: 200, code: 0, data: { stoken: 'stuc', title: 'UC剧集' } })
        }
        if (path.endsWith('/share/sharepage/detail')) {
          return httpJson({
            status: 200,
            code: 0,
            data: {
              list: [
                {
                  fid: 'u1',
                  file_name: '01.mkv',
                  dir: false,
                  size: 200,
                  format_type: 'video/x-matroska',
                  share_fid_token: 'ftU'
                }
              ]
            },
            metadata: { _total: 1 }
          })
        }
      }
      throw new Error(`unexpected request ${request.method ?? 'GET'} ${request.url}`)
    })
    const client = new WoggClient(mock)
    const detail = await client.fetchDetail('136397')
    expect(detail.summary.name).toBe('古乐风华录')
    expect(detail.playSources).toHaveLength(3)
    expect(detail.playSources.map((source) => source.name)).toEqual([
      '夸克网盘 · 古乐',
      '阿里云盘 · shareAli',
      'UC网盘 · UC剧集'
    ])
    const quarkEpisode = detail.playSources[0].episodes[0]
    expect(WoggEpisodeURL.parse(quarkEpisode.rawURL)).toMatchObject({
      provider: 'quark',
      shareID: 'shareAAA',
      fid: 'q1',
      fidToken: 'ftQ',
      pdirFID: 'dirQ',
      fileName: 'E01.mp4'
    })
    const aliyunEpisode = detail.playSources[1].episodes[0]
    expect(WoggEpisodeURL.parse(aliyunEpisode.rawURL)).toMatchObject({
      provider: 'aliyun',
      shareID: 'shareAli',
      fid: 'a1',
      driveID: 'drive1',
      fileName: 'movie.mkv',
      passcode: 'abcd'
    })
    const ucEpisode = detail.playSources[2].episodes[0]
    expect(WoggEpisodeURL.parse(ucEpisode.rawURL)).toMatchObject({
      provider: 'uc',
      shareID: 'ucShare123',
      fid: 'u1',
      fidToken: 'ftU',
      passcode: 'abcd'
    })
    // Read-only public-share requests only; no save/delete/login endpoint.
    for (const request of mock.requests) {
      expect(request.url).not.toMatch(/\/save|\/delete|recycle|file\/sort/)
      expect(headerOf(request, 'cookie')).toBeUndefined()
    }
  })

  it('reports unsupported-only cloud links explicitly', async () => {
    const baiduOnly = sampleDetailHTML
      .replace(/<a class="module-row-text copy" data-clipboard-text="https:\/\/pan\.quark\.cn\/s\/shareAAA"[\s\S]*?<\/a>\n/g, '')
      .replace(/<a class="module-row-text copy" data-clipboard-text="https:\/\/www\.alipan\.com\/s\/shareAli\?pwd=abcd"[\s\S]*?<\/a>\n/g, '')
      .replace(/<a class="module-row-text copy" data-clipboard-text="https:\/\/drive\.uc\.cn\/s\/ucShare123\?pwd=abcd"[\s\S]*?<\/a>\n/g, '')
    const mock = new MockHttpClient(() => httpText(baiduOnly))
    const client = new WoggClient(mock)
    await expect(client.fetchDetail('136397')).rejects.toThrow(
      '该影片仅提供暂不支持的网盘链接：百度网盘'
    )
  })
})

describe('shared protocol encoding and redaction', () => {
  it('strictly percent-encodes query values', () => {
    expect(encodeRFC3986("a+b/c=d e!'()*~")).toBe('a%2Bb%2Fc%3Dd%20e%21%27%28%29%2A~')
    expect(
      buildStrictQueryURL('https://example.com/path', [
        ['stoken', 'a+b/c=d e'],
        ['pwd_id', 'share+1']
      ])
    ).toBe('https://example.com/path?stoken=a%2Bb%2Fc%3Dd%20e&pwd_id=share%2B1')
  })

  it('redacts secrets, cookie headers, query tokens and signed URLs', () => {
    const redacted = redactSensitiveText(
      'failed token=secretToken Cookie: __pus=abc; __puus=def at https://cdn.example.com/a.m3u8?stoken=secretToken',
      ['secretToken']
    )
    expect(redacted).not.toContain('secretToken')
    expect(redacted).not.toContain('__puus=def')
    expect(redacted).not.toContain('https://cdn.example.com/a.m3u8?')
    expect(redacted).toContain('[已隐藏]')
  })
})

describe('Quark public-share provider', () => {
  function quarkMock(options: {
    tokens?: string[]
    freshTokens?: string[]
    previewMessage?: string
    previewStatus?: number
    previewCode?: number
    emptyRoot?: boolean
  } = {}): MockHttpClient {
    let tokenIndex = 0
    let freshIndex = 0
    const tokens = options.tokens ?? ['st+1/2=', 'st+2/3=']
    return new MockHttpClient((request) => {
      const path = pathOf(request)
      if (path.endsWith('/share/sharepage/token')) {
        const stoken = tokens[Math.min(tokenIndex, tokens.length - 1)]
        tokenIndex += 1
        return httpJson({ status: 200, code: 0, data: { stoken, title: '古乐' } })
      }
      if (path.endsWith('/share/sharepage/detail')) {
        const params = new URL(request.url).searchParams
        if (options.emptyRoot) {
          return httpJson({
            status: 200,
            code: 0,
            data: {
              list: [
                {
                  fid: 'note',
                  file_name: 'note.txt',
                  dir: false,
                  format_type: 'text/plain',
                  share_fid_token: 'nt'
                }
              ]
            }
          })
        }
        if (params.get('pdir_fid') === '0') {
          return httpJson({
            status: 200,
            code: 0,
            data: { list: [{ fid: 'dir1', file_name: 'S1', dir: true, share_fid_token: 'dt' }] },
            metadata: { _total: 1 }
          })
        }
        const freshToken = (options.freshTokens ?? ['ft+1', 'ft+2'])[
          Math.min(freshIndex, (options.freshTokens ?? ['ft+1', 'ft+2']).length - 1)
        ]
        freshIndex += 1
        return httpJson({
          status: 200,
          code: 0,
          data: {
            list: [
              {
                fid: 'fid1',
                file_name: 'E01.mp4',
                dir: false,
                size: 1000,
                format_type: 'video/mp4',
                category: 1,
                share_fid_token: freshToken
              }
            ]
          },
          metadata: { _total: 1 }
        })
      }
      if (path.endsWith('/share/sharepage/video_preview')) {
        if (options.previewMessage !== undefined) {
          return httpJson(
            {
              status: options.previewStatus ?? 200,
              code: options.previewCode ?? 41020,
              message: options.previewMessage
            },
            options.previewStatus ?? 200
          )
        }
        return httpJson({
          status: 200,
          code: 0,
          data: {
            accessable: true,
            right: 'preview',
            trans_status: 'ready',
            play_info: {
              url: 'https://cdn.example.com/preview.m3u8',
              format: 'm3u8',
              resoultion: 'Super',
              width: 1440,
              height: 600,
              duration: 2720,
              size: 1234,
              codec: 'H264'
            }
          }
        })
      }
      throw new Error(`unexpected quark path ${path}`)
    })
  }

  it('lists recursive share files and refreshes fid token under the same fresh stoken', async () => {
    const mock = quarkMock()
    const client = new QuarkClient(mock)
    const listing = await client.loadShareListing('shareAAA', 'pwd1')
    expect(listing.title).toBe('古乐')
    expect(listing.files).toHaveLength(1)
    expect(listing.files[0]).toMatchObject({
      provider: 'quark',
      fileID: 'fid1',
      fileName: 'E01.mp4',
      isVideo: true,
      parentID: 'dir1',
      fileToken: 'ft+1'
    })
    const playback = await client.playbackInfo(listing.files[0], 'shareAAA', 'pwd1', {})
    expect(playback.url).toBe('https://cdn.example.com/preview.m3u8')
    expect(playback.qualityLabel).toBe('Super · 1440×600 · H264 · HLS')
    const tokenRequests = mock.requests.filter((item) => pathOf(item).endsWith('/token'))
    expect(tokenRequests).toHaveLength(2) // listing token + playback refresh token
    expect(tokenRequests[0].method).toBe('POST')
    expect(JSON.parse(String(tokenRequests[0].body))).toMatchObject({
      pwd_id: 'shareAAA',
      passcode: 'pwd1',
      support_visit_limit_private_share: true
    })
    expect(headerOf(tokenRequests[0], 'origin')).toBe('https://pan.quark.cn')
    expect(tokenRequests[1].method).toBe('POST')
    expect(tokenRequests[1].url).toContain('__t=')
    expect(tokenRequests[1].url).toContain('pr=ucpro')
    const previewRequest = mock.requests[mock.requests.length - 1]
    expect(previewRequest.url).toContain('stoken=st%2B2%2F3%3D')
    expect(previewRequest.url).toContain('fid_token=ft%2B2')
    expect(previewRequest.url).toContain('pwd_id=shareAAA')
    expect(previewRequest.url).not.toContain('st+2')
    const detailRequests = mock.requests.filter((item) => pathOf(item).endsWith('/detail'))
    expect(detailRequests[detailRequests.length - 1].url).toContain('stoken=st%2B2%2F3%3D')
  })

  it('maps auth, rate-limit and empty-share errors', async () => {
    const forbidden = new QuarkClient(
      new MockHttpClient(() => httpJson({ status: 403, code: 403, message: 'login required' }, 403))
    )
    await expect(forbidden.loadShareListing('s', '')).rejects.toMatchObject({
      provider: 'quark',
      code: 'notAuthenticated'
    })
    const limited = new QuarkClient(
      new MockHttpClient(() => httpJson({ status: 429, code: 429, message: 'too many requests' }, 429))
    )
    await expect(limited.loadShareListing('s', '')).rejects.toMatchObject({
      provider: 'quark',
      code: 'rateLimited'
    })
    const empty = new QuarkClient(quarkMock({ emptyRoot: true }))
    await expect(empty.loadShareListing('s', '')).rejects.toThrow('没有可识别的视频文件')
  })

  it('redacts share tokens, passcodes and cookies from API errors', async () => {
    const secretStoken = 'st+secret-token'
    const secretFidToken = 'fidSecretToken'
    const secretPasscode = 'pwdSecret'
    const secretCookie = 'cookieSecretValue'
    const mock = quarkMock({
      tokens: [secretStoken],
      freshTokens: [secretFidToken],
      previewCode: 41020,
      previewMessage: `failed ${secretStoken} ${secretFidToken} ${secretPasscode} ${secretCookie}`
    })
    const client = new QuarkClient(mock)
    let caught: unknown
    try {
      await client.playbackInfo(
        {
          provider: 'quark',
          fileID: 'fid1',
          fileName: 'E01.mp4',
          isDirectory: false,
          isVideo: true,
          relativePath: 'E01.mp4',
          parentID: 'dir1',
          fileToken: secretFidToken
        },
        'shareAAA',
        secretPasscode,
        { cookie: secretCookie }
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(CloudDriveProviderError)
    const message = (caught as Error).message
    expect(message).not.toContain(secretStoken)
    expect(message).not.toContain(secretFidToken)
    expect(message).not.toContain(secretPasscode)
    expect(message).not.toContain(secretCookie)
    expect(message).toContain('[已隐藏]')
  })
})

describe('UC public-share provider', () => {
  function ucMock(options: {
    tokenResponse?: HttpResponse
    detailResponse?: HttpResponse
    previewResponse?: HttpResponse
  } = {}): MockHttpClient {
    let detailRootCalls = 0
    return new MockHttpClient((request) => {
      const path = pathOf(request)
      if (path.endsWith('/share/sharepage/token')) {
        return (
          options.tokenResponse ??
          httpJson({ status: 200, code: 0, data: { stoken: 'ucSt+1/', title: 'UC剧集' } })
        )
      }
      if (path.endsWith('/share/sharepage/detail')) {
        if (options.detailResponse) return options.detailResponse
        const params = new URL(request.url).searchParams
        if (params.get('pdir_fid') === '0' && detailRootCalls === 0) {
          detailRootCalls += 1
          return httpJson({
            status: 200,
            code: 0,
            data: {
              list: [
                {
                  fid: 'u1',
                  file_name: '01.mkv',
                  dir: false,
                  size: 300,
                  format_type: 'video/x-matroska',
                  share_fid_token: 'ftU'
                }
              ]
            },
            metadata: { _total: 1 }
          })
        }
        return httpJson({
          status: 200,
          code: 0,
          data: {
            list: [
              {
                fid: 'u1',
                file_name: '01.mkv',
                dir: false,
                size: 300,
                format_type: 'video/x-matroska',
                share_fid_token: 'ftU-fresh'
              }
            ]
          },
          metadata: { _total: 1 }
        })
      }
      if (path.endsWith('/share/sharepage/video_preview')) {
        return (
          options.previewResponse ??
          httpJson({
            status: 200,
            code: 0,
            data: {
              accessable: true,
              right: 'preview',
              trans_status: 'ready',
              duration: 1420,
              preview_url: 'https://cdn.uc.example.com/poster.webp',
              play_info: {
                url: 'https://cdn.uc.example.com/uc-preview.mp4',
                format: 'mp4',
                resoultion: 'Super',
                width: 1440,
                height: 810,
                duration: 120,
                size: 19000000,
                codec: 'H264'
              }
            }
          })
        )
      }
      throw new Error(`unexpected UC path ${path}`)
    })
  }

  it('uses UC endpoint/query, resolves preview and reports play_info duration', async () => {
    const mock = ucMock()
    const client = new UCClient(mock)
    const listing = await client.loadShareListing('ucShare123', '')
    expect(listing.title).toBe('UC剧集')
    expect(listing.files).toHaveLength(1)
    expect(listing.files[0]).toMatchObject({
      provider: 'uc',
      fileID: 'u1',
      fileName: '01.mkv',
      fileToken: 'ftU'
    })
    const tokenRequest = mock.requests[0]
    expect(tokenRequest.url).toContain('pr=UCBrowser')
    expect(tokenRequest.url).toContain('fr=pc')
    expect(headerOf(tokenRequest, 'origin')).toBe('https://drive.uc.cn')
    expect(JSON.parse(String(tokenRequest.body))).not.toHaveProperty(
      'support_visit_limit_private_share'
    )
    const playback = await client.playbackInfo(listing.files[0], 'ucShare123', '', {})
    expect(playback.url).toBe('https://cdn.uc.example.com/uc-preview.mp4')
    expect(playback.duration).toBe(120)
    expect(playback.qualityLabel).toBe('Super · 1440×810 · H264 · MP4')
    const previewRequest = mock.requests[mock.requests.length - 1]
    expect(previewRequest.url).toContain('stoken=ucSt%2B1%2F')
    expect(previewRequest.url).toContain('fid_token=ftU-fresh')
  })

  it('maps documented UC gateway error codes including non-2xx JSON bodies', async () => {
    const notFound = new UCClient(
      ucMock({
        tokenResponse: httpJson(
          { status: 404, code: 41006, message: 'share not exists' },
          404
        )
      })
    )
    await expect(notFound.loadShareListing('missing', '')).rejects.toMatchObject({
      provider: 'uc',
      code: 'shareUnavailable',
      message: 'UC网盘分享不存在或已失效'
    })
    const needPasscode = new UCClient(
      ucMock({
        tokenResponse: httpJson({ status: 200, code: 41008, message: 'need passcode' })
      })
    )
    await expect(needPasscode.loadShareListing('locked', '')).rejects.toMatchObject({
      provider: 'uc',
      code: 'apiError',
      message: '该 UC 网盘分享需要提取码'
    })
    const limited = new UCClient(
      ucMock({ tokenResponse: httpJson({ status: 200, code: 429, message: 'too many requests' }) })
    )
    await expect(limited.loadShareListing('s', '')).rejects.toMatchObject({
      provider: 'uc',
      code: 'rateLimited'
    })
  })

  it('redacts stoken/fid token/passcode in UC API errors', async () => {
    const secretStoken = 'ucSecretStoken'
    const secretPasscode = 'ucPwd123'
    const mock = ucMock({
      tokenResponse: httpJson({
        status: 200,
        code: 0,
        data: { stoken: secretStoken, title: 'UC剧集' }
      }),
      previewResponse: httpJson({
        status: 200,
        code: 41020,
        message: `bad token ${secretStoken} ftU-fresh ${secretPasscode} https://cdn.uc.example.com/video?token=leakToken`
      })
    })
    const client = new UCClient(mock)
    let caught: unknown
    try {
      await client.playbackInfo(
        {
          provider: 'uc',
          fileID: 'u1',
          fileName: '01.mkv',
          isDirectory: false,
          isVideo: true,
          relativePath: '01.mkv',
          parentID: '0',
          fileToken: 'ftU'
        },
        'shareUC',
        secretPasscode,
        {}
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(CloudDriveProviderError)
    const message = (caught as Error).message
    expect(message).not.toContain(secretStoken)
    expect(message).not.toContain(secretPasscode)
    expect(message).not.toContain('leakToken')
    expect(message).toContain('[已隐藏]')
  })
})

describe('Aliyun public-share provider', () => {
  function aliyunMock(options: {
    tokenResponse?: HttpResponse
    listHandler?: (request: HttpRequestInit) => HttpResponse
    previewResponse?: HttpResponse
    originalResponse?: HttpResponse
  } = {}): MockHttpClient {
    return new MockHttpClient((request) => {
      const path = pathOf(request)
      if (path.endsWith('/v2/share_link/get_share_token')) {
        return options.tokenResponse ?? httpJson({ share_token: 'aliToken', expires_in: 7200 })
      }
      if (path.endsWith('/adrive/v3/file/list')) {
        if (options.listHandler) return options.listHandler(request)
        const body = JSON.parse(String(request.body)) as Record<string, unknown>
        if (body.parent_file_id === 'root') {
          return httpJson({
            items: [
              { file_id: 'dirA', drive_id: 'driveA', name: 'S1', type: 'folder', parent_file_id: 'root' },
              { file_id: 'note', drive_id: 'driveA', name: 'readme.txt', type: 'file' }
            ]
          })
        }
        return httpJson({
          items: [
            {
              file_id: 'fidA',
              drive_id: 'driveA',
              name: 'movie.mkv',
              type: 'file',
              size: 555,
              parent_file_id: 'dirA'
            }
          ]
        })
      }
      if (path.endsWith('/v2/file/get_share_link_download_url')) {
        return options.originalResponse ?? httpJson({ download_url: 'https://cdn.ali.example.com/original.mkv?signature=fixture' })
      }
      if (path.endsWith('/adrive/v2/file/get_video_preview_play_info_by_share')) {
        return (
          options.previewResponse ??
          httpJson({
            video_preview_play_info: {
              meta: { duration: 6625.301, width: 1920, height: 1080 },
              quick_video_list: [
                {
                  template_id: 'SD',
                  template_width: 640,
                  template_height: 360,
                  status: 'done',
                  preview_url: 'https://cdn.ali.example.com/sd.m3u8'
                },
                {
                  template_id: 'FHD',
                  template_width: 1920,
                  template_height: 1080,
                  status: 'done',
                  preview_url:
                    'https://cdn.ali.example.com/fhd.m3u8?x-oss-process=if_status_eq_404{hls/ts,seg}'
                },
                {
                  template_id: 'UHD',
                  template_width: 3840,
                  template_height: 2160,
                  status: 'failed',
                  preview_url: 'https://cdn.ali.example.com/bad.m3u8'
                }
              ],
              live_transcoding_task_list: [
                {
                  template_id: 'FHD',
                  template_width: 1920,
                  template_height: 1080,
                  status: 'finished',
                  url: 'https://cdn.ali.example.com/live-fhd.m3u8?x-oss-process=if_status_eq_404{hls/ts,seg}'
                }
              ]
            }
          })
        )
      }
      throw new Error(`unexpected Aliyun path ${path}`)
    })
  }

  it('lists recursive share videos, prefers live transcoding and normalizes braces', async () => {
    const mock = aliyunMock()
    const client = new AliyunClient(mock)
    const listing = await client.loadShareListing('shareAli', 'abcd')
    expect(listing.provider).toBe('aliyun')
    expect(listing.files).toHaveLength(1)
    expect(listing.files[0]).toMatchObject({
      provider: 'aliyun',
      fileID: 'fidA',
      driveID: 'driveA',
      fileName: 'movie.mkv',
      parentID: 'dirA'
    })
    const playback = await client.playbackInfo(listing.files[0], 'shareAli', 'abcd', {})
    expect(playback.url).toBe(
      'https://cdn.ali.example.com/live-fhd.m3u8?x-oss-process=if_status_eq_404%7Bhls/ts,seg%7D'
    )
    expect(playback.format).toBe('m3u8')
    expect(playback.qualityLabel).toBe('1080P · 1920×1080 · HLS')
    expect(playback.duration).toBe(6625.301)
    const tokenRequest = mock.requests[0]
    expect(tokenRequest.method).toBe('POST')
    expect(JSON.parse(String(tokenRequest.body))).toMatchObject({
      share_id: 'shareAli',
      share_pwd: 'abcd'
    })
    expect(headerOf(tokenRequest, 'origin')).toBe('https://www.alipan.com')
    expect(headerOf(tokenRequest, 'x-canary')).toContain('client=web')
    const listRequest = mock.requests[1]
    expect(headerOf(listRequest, 'x-share-token')).toBe('aliToken')
    const previewRequest = mock.requests[mock.requests.length - 1]
    expect(headerOf(previewRequest, 'x-share-token')).toBe('aliToken')
    expect(JSON.parse(String(previewRequest.body))).toMatchObject({
      share_id: 'shareAli',
      drive_id: 'driveA',
      file_id: 'fidA',
      category: 'live_transcoding',
      get_preview_url: true
    })
  })

  it('uses account-authorized share original without transfer and falls back honestly', async () => {
    const mock = aliyunMock()
    const client = new AliyunClient(mock)
    const listing = await client.loadShareListing('shareAli', 'abcd')
    const original = await client.playbackInfo(listing.files[0], 'shareAli', 'abcd', { accessToken: 'fixture-access-token' })
    expect(original.url).toBe('https://cdn.ali.example.com/original.mkv?signature=fixture')
    expect(original.right).toBe('official-account-original')
    expect(original.notice).toContain('未转存')
    const originalRequest = mock.requests[mock.requests.length - 1]
    expect(pathOf(originalRequest)).toBe('/v2/file/get_share_link_download_url')
    expect(headerOf(originalRequest, 'authorization')).toBe('Bearer fixture-access-token')
    expect(JSON.parse(String(originalRequest.body))).toMatchObject({ share_id: 'shareAli', file_id: 'fidA', expire_sec: 600 })
    expect(JSON.parse(String(originalRequest.body))).not.toHaveProperty('parent_file_id')

    const fallbackMock = aliyunMock({ originalResponse: httpJson({}, 410) })
    const fallbackClient = new AliyunClient(fallbackMock)
    const fallbackListing = await fallbackClient.loadShareListing('shareAli', 'abcd')
    const fallback = await fallbackClient.playbackInfo(fallbackListing.files[0], 'shareAli', 'abcd', { accessToken: 'fixture-access-token' })
    expect(fallback.format).toBe('m3u8')
    expect(fallback.notice).toContain('HTTP 410')
    expect(fallback.notice).toContain('回退到公开预览')
  })

  it('retries transient read-only Aliyun rate limits with bounded backoff', async () => {
    let attempts = 0
    const mock = new MockHttpClient((request) => {
      expect(pathOf(request)).toBe('/v2/share_link/get_share_token')
      attempts += 1
      return attempts < 3
        ? httpJson({ code: 'TooManyRequests', message: 'too many requests' }, 429)
        : httpJson({ share_token: 'aliToken', expires_in: 7200 })
    })
    const delays: number[] = []
    const client = new AliyunClient(mock, async (milliseconds) => {
      delays.push(milliseconds)
    })

    await expect(client.getShareToken('shareAli')).resolves.toMatchObject({
      shareToken: 'aliToken'
    })
    expect(attempts).toBe(3)
    expect(delays).toEqual([1500, 3000])
  })

  it('maps Aliyun errors and redacts share tokens', async () => {
    const cancelled = new AliyunClient(
      aliyunMock({
        tokenResponse: httpJson(
          { code: 'ShareLink.Cancelled', message: 'share cancelled' },
          200
        )
      })
    )
    await expect(cancelled.loadShareListing('shareAli', '')).rejects.toMatchObject({
      provider: 'aliyun',
      code: 'shareUnavailable',
      message: '阿里云盘分享已被分享者取消'
    })
    const limitedMock = aliyunMock({
      tokenResponse: httpJson({ code: 'TooManyRequests', message: 'too many requests' }, 429)
    })
    const limitedDelays: number[] = []
    const limited = new AliyunClient(limitedMock, async (milliseconds) => {
      limitedDelays.push(milliseconds)
    })
    await expect(limited.loadShareListing('shareAli', '')).rejects.toMatchObject({
      provider: 'aliyun',
      code: 'rateLimited',
      message: expect.stringContaining('获取阿里云盘分享令牌')
    })
    expect(limitedMock.requests).toHaveLength(3)
    expect(limitedDelays).toEqual([1500, 3000])
    const missingDrive = new AliyunClient(aliyunMock())
    await expect(
      missingDrive.playbackInfo(
        {
          provider: 'aliyun',
          fileID: 'fid1',
          fileName: 'a.mkv',
          isDirectory: false,
          isVideo: true,
          relativePath: 'a.mkv'
        },
        'shareAli',
        '',
        {}
      )
    ).rejects.toThrow('缺少 drive 标识')
    const secretToken = 'aliSecretShareToken'
    const secretPasscode = 'aliPwdSecret'
    const secretError = new AliyunClient(
      aliyunMock({
        tokenResponse: httpJson({ share_token: secretToken, expires_in: 7200 }),
        previewResponse: httpJson({
          code: 'AccessTokenInvalid',
          message: `token ${secretToken} pwd ${secretPasscode} https://cdn.ali.example.com/v?token=leakAli`
        })
      })
    )
    let caught: unknown
    try {
      await secretError.playbackInfo(
        {
          provider: 'aliyun',
          fileID: 'fidA',
          fileName: 'movie.mkv',
          isDirectory: false,
          isVideo: true,
          relativePath: 'movie.mkv',
          driveID: 'driveA'
        },
        'shareAli',
        secretPasscode,
        {}
      )
    } catch (error) {
      caught = error
    }
    const message = (caught as Error).message
    expect(message).not.toContain(secretToken)
    expect(message).not.toContain(secretPasscode)
    expect(message).not.toContain('leakAli')
    expect(message).toContain('[已隐藏]')
  })
})

describe('Wogg cloud playback resolution', () => {
  it('resolves a wogg:// quark episode through public preview only', async () => {
    const mock = new MockHttpClient((request) => {
      const path = pathOf(request)
      if (path.endsWith('/share/sharepage/token')) {
        return httpJson({ status: 200, code: 0, data: { stoken: 'st+1', title: '古乐' } })
      }
      if (path.endsWith('/share/sharepage/detail')) {
        return httpJson({
          status: 200,
          code: 0,
          data: {
            list: [
              {
                fid: 'fid1',
                file_name: 'E01.mp4',
                dir: false,
                format_type: 'video/mp4',
                category: 1,
                share_fid_token: 'ftFresh'
              }
            ]
          }
        })
      }
      if (path.endsWith('/share/sharepage/video_preview')) {
        return httpJson({
          status: 200,
          code: 0,
          data: {
            accessable: true,
            play_info: {
              url: 'https://cdn.example.com/preview.m3u8',
              format: 'm3u8',
              resoultion: 'Super',
              width: 1440,
              height: 600,
              duration: 2720
            }
          }
        })
      }
      throw new Error(`unexpected path ${path}`)
    })
    const client = new WoggClient(mock)
    const raw = WoggEpisodeURL.make('shareAAA', 'fid1', 'ftOld', 'root', 'E01.mp4')
    const file = cloudFileFromWoggEpisode(raw)
    expect(file?.file).toMatchObject({ provider: 'quark', fileID: 'fid1', fileToken: 'ftOld' })
    const info = await client.resolveEpisodePlayback(raw)
    expect(info.provider).toBe('quark')
    expect(info.url).toBe('https://cdn.example.com/preview.m3u8')
    expect(info.qualityLabel).toBe('Super · 1440×600 · HLS')
    expect(mock.requests.every((request) => !request.url.includes('/save'))).toBe(true)
  })
})
