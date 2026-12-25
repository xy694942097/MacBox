import { describe, expect, it } from 'vitest'
import {
  ConfigDocumentParser,
  DEFAULT_SOURCES_JSON,
  DEFAULT_SOURCES_RAW,
  classifySite,
  compatibilityBadgeText,
  compatibilitySummaryText,
  createFetchHttpClient,
  decodeConfigTextFromBytes,
  decodeConfigTextFromString,
  isSupportedSite,
  parseConfigJSONValue,
  parseDefaultSources,
  parseTVBoxConfigBytes,
  parseTVBoxConfigText,
  relaxConfigJSONText,
  requiresSpiderAuthorization,
  stripJsonComments,
  unwrapBase64Payload
} from '../src/core'
import type { SiteCompatibility } from '../src/core/tvbox'

describe('Spider source authorization', () => {
  it.each([
    { kind: 'jsSpider' },
    { kind: 'androidSpider' },
    { kind: 'pythonSpider' }
  ] as const)('requires per-site authorization for $kind', (compatibility) => {
    expect(requiresSpiderAuthorization(compatibility)).toBe(true)
  })

  it.each([
    { kind: 'appleCMSJSON', baseURL: 'https://example.test' },
    { kind: 'huyaLive', baseURL: 'https://example.test' },
    { kind: 'woggCloud', baseURL: 'https://example.test' },
    {
      kind: 'unsupported',
      reason: { kind: 'unknownType', code: 'unknownType', message: 'Unsupported' }
    }
  ] as const)('does not require Spider authorization for $kind', (compatibility) => {
    expect(requiresSpiderAuthorization(compatibility)).toBe(false)
  })

  it('fails closed for a runtime kind that has not been classified yet', () => {
    const compatibility = { kind: 'futureSpider' } as unknown as SiteCompatibility
    expect(requiresSpiderAuthorization(compatibility)).toBe(true)
  })
})

describe('TVBoxConfigParser', () => {
  it('parses common TVBox config with variants and conservative compatibility', () => {
    const json = JSON.stringify({
      name: '测试配置',
      author: 'MacBox Tests',
      parses: [{ name: 'parse', type: 1, url: 'https://example.com/jar' }],
      sites: [
        {
          key: 'cms_a',
          name: '标准 JSON 站',
          type: 1,
          api: 'https://cms.example.com/api.php/provide/vod/',
          searchable: 1,
          quickSearch: 1,
          filterable: 1
        },
        {
          key: 'cms_b',
          name: '字符串类型 JSON 站',
          type: '1',
          api: 'http://cms2.example.com/api.php/provide/vod/?ac=list&at=json',
          searchable: '0'
        },
        { key: 'csp_1', name: 'CSP 爬虫', type: 3, api: 'csp_Demo' },
        { key: 'jar_site', name: 'JAR 站', type: 3, api: 'https://example.com/spider.jar' },
        { key: 'py_site', name: 'Python 站', type: 3, api: 'https://example.com/spider.py' },
        {
          key: 'xml_site',
          name: 'XML 站',
          type: 0,
          api: 'https://example.com/api.php/provide/vod/at/xml/'
        },
        { key: 'remote_site', name: '远程爬虫', type: 4, api: 'https://example.com/spider' },
        { key: 'no_type', name: '未声明类型', api: 'https://example.com/api.php/provide/vod/' },
        { key: 'no_api', name: '缺少 API', type: 1 },
        { key: 'bad_api', name: '非 HTTP', type: 1, api: 'ftp://example.com/api.php' }
      ]
    })
    const config = parseTVBoxConfigText(json)
    expect(config.name).toBe('测试配置')
    expect(config.author).toBe('MacBox Tests')
    expect(config.parseCount).toBe(1)
    expect(config.sites).toHaveLength(10)
    expect(config.warnings).toEqual([])

    const cmsA = config.sites[0]
    expect(cmsA.name).toBe('标准 JSON 站')
    expect(cmsA.type).toBe('1')
    expect(cmsA.searchable).toBe(true)
    expect(cmsA.quickSearch).toBe(true)
    expect(cmsA.filterable).toBe(true)
    expect(cmsA.compatibility).toEqual({
      kind: 'appleCMSJSON',
      baseURL: 'https://cms.example.com/api.php/provide/vod/'
    })

    const cmsB = config.sites[1]
    expect(cmsB.type).toBe('1')
    expect(cmsB.searchable).toBe(false)
    expect(cmsB.compatibility).toEqual({
      kind: 'appleCMSJSON',
      baseURL: 'http://cms2.example.com/api.php/provide/vod/?ac=list&at=json'
    })

    const expectedKinds = [
      'cspSpider',
      'jarDexSpider',
      'pythonSpider',
      'xmlCMS',
      'remoteSpider',
      'unknownType',
      'missingAPI',
      'invalidAPI'
    ]
    config.sites.slice(2).forEach((site, index) => {
      if (index === 0) {
        expect(site.compatibility).toEqual({ kind: 'androidSpider' })
        return
      }
      if (index === 2) {
        expect(site.compatibility).toEqual({ kind: 'pythonSpider' })
        return
      }
      expect(site.compatibility.kind).toBe('unsupported')
      if (site.compatibility.kind === 'unsupported') {
        expect(site.compatibility.reason.kind).toBe(expectedKinds[index])
      }
    })
    expect(config.sites.filter(isSupportedSite)).toHaveLength(4)
    expect(compatibilityBadgeText(cmsA.compatibility)).toBe('CMS JSON')
    expect(compatibilityBadgeText(config.sites[2].compatibility)).toBe('Android Spider')
    expect(compatibilityBadgeText(config.sites[4].compatibility)).toBe('Python Spider')
    expect(compatibilitySummaryText(cmsA.compatibility)).toContain('cms.example.com')
  })

  it('classifies spiders and JAR fields even when type is misleading', () => {
    const json = JSON.stringify({
      sites: [
        { key: 'csp_misleading', name: '伪装类型', type: 1, api: 'csp_Real' },
        {
          key: 'plain',
          name: '带 Jar 的站点',
          type: 1,
          api: 'https://example.com/api.php/provide/vod/',
          jar: 'https://example.com/a.jar'
        },
        { key: 'dex', name: 'DEX', type: 3, api: 'https://example.com/a.dex?x=1' },
        { key: 'py_key', name: 'py 前缀', type: 3, api: 'http://example.com/x' },
        { key: 'pytype', name: 'python 类型', type: 'python', api: 'http://example.com/x' },
        { key: 'type2', name: 'type 2', type: 2, api: 'https://example.com/x' },
        { key: 'weird', name: '未知类型', type: 9, api: 'https://example.com/x' },
        { key: 'alias', name: 'JSON 别名', type: 'JSON', api: 'https://example.com/api.php/provide/vod/' },
        { key: 'nonzero', name: '但 key 是 csp', type: 3, api: 'https://example.com/api.php/provide/vod/' }
      ]
    })
    const config = parseTVBoxConfigText(json)
    const kinds = config.sites.map((site) =>
      site.compatibility.kind === 'unsupported' ? site.compatibility.reason.kind : 'supported'
    )
    expect(kinds).toEqual([
      'cspSpider',
      'jarDexSpider',
      'jarDexSpider',
      'pythonSpider',
      'pythonSpider',
      'remoteSpider',
      'unknownType',
      'supported',
      'cspSpider'
    ])
  })

  it('recognizes JavaScript type=3 sources without confusing csp_ keys or inherited JARs', () => {
    const config = parseTVBoxConfigText(JSON.stringify({
      spider: 'https://example.com/shared.jar',
      sites: [
        {
          key: 'csp_looks_android',
          name: '真实 JS',
          type: 3,
          api: './libs/js/drpy2.min.js',
          ext: './libs/js/公开站点.js'
        },
        { key: 'inherited', name: '继承 JAR', type: 3, api: 'csp_Demo' },
        { key: 'explicit', name: '显式 JS 携带共享 JAR 元数据', type: 3, api: './libs/js/drpy2.min.js', jar: 'https://example.com/custom.jar' },
        { key: 'python', name: 'Python', type: 3, api: './spider.py' },
        { key: 'huya', name: '虎牙', type: 3, api: './libs/js/drpy2.min.js', ext: './libs/js/虎牙直播.js' }
      ]
    }))
    expect(config.sites[0].compatibility).toEqual({ kind: 'jsSpider' })
    expect(config.sites[0].spider).toBe('https://example.com/shared.jar')
    expect(compatibilityBadgeText(config.sites[0].compatibility)).toBe('JS Spider')
    expect(config.sites[1].compatibility).toEqual({ kind: 'androidSpider' })
    expect(compatibilityBadgeText(config.sites[1].compatibility)).toBe('Android Spider')
    expect(config.sites[2].compatibility).toEqual({ kind: 'jsSpider' })
    expect(config.sites[3].compatibility).toEqual({ kind: 'pythonSpider' })
    expect(config.sites[4].compatibility.kind).toBe('huyaLive')
  })

  it('recognizes only a per-site .py entry point as a Python Spider', () => {
    const config = parseTVBoxConfigText(JSON.stringify({
      spider: 'https://example.com/shared.py',
      sites: [
        { key: 'py_type3', name: 'type 3', type: 3, api: './spider/电影.py', ext: { host: 'https://example.com' } },
        { key: 'py_query', name: '带查询串', type: 3, api: 'https://example.com/a/b.py?v=2', ext: './ext.json' },
        { key: 'py_word', name: 'python 类型', type: 'python', api: 'https://example.com/a.py' },
        { key: 'py_short', name: 'py 类型', type: 'py', api: 'https://example.com/a.PY' },
        { key: 'py_wrong_type', name: 'type 1', type: 1, api: 'https://example.com/a.py' },
        { key: 'py_not_script', name: 'py 前缀', type: 3, api: 'https://example.com/python' },
        { key: 'py_inherited', name: '继承根脚本', type: 3, api: 'https://example.com/api.php/provide/vod/' },
        { key: 'py_in_path', name: '路径里有 py', type: 3, api: 'https://example.com/py/index.html' }
      ]
    }))
    const kinds = config.sites.map((site) => site.compatibility)
    expect(kinds[0]).toEqual({ kind: 'pythonSpider' })
    expect(kinds[1]).toEqual({ kind: 'pythonSpider' })
    expect(kinds[2]).toEqual({ kind: 'pythonSpider' })
    expect(kinds[3]).toEqual({ kind: 'pythonSpider' })
    expect(kinds[4].kind).toBe('unsupported')
    expect(kinds[5].kind).toBe('unsupported')
    expect(kinds[6].kind).toBe('unsupported')
    expect(kinds[7].kind).toBe('unsupported')
    if (kinds[6].kind === 'unsupported') {
      expect(kinds[6].reason.kind).toBe('pythonSpider')
      expect(kinds[6].reason.message).toContain('没有独立的 .py 入口')
    }
    // An object ext reaches the script as the same JSON the config declared.
    expect(config.sites[0].ext).toBe('{"host":"https://example.com"}')
    expect(config.sites[1].ext).toBe('./ext.json')
    expect(classifySite('py_type3', '3', './spider/电影.py', undefined, undefined, undefined)).toEqual({ kind: 'pythonSpider' })
    expect(classifySite('py_word', 'Python', 'https://example.com/a.py', undefined, undefined, undefined)).toEqual({ kind: 'pythonSpider' })
  })

  it('accepts UTF-8 BOM and skips non-object entries with warnings', () => {
    const json =
      '\uFEFF{"sites":[{"key":"a","name":"A","type":1,"api":"https://example.com/api"}, "oops", 42]}'
    const config = parseTVBoxConfigText(json)
    expect(config.sites).toHaveLength(1)
    expect(config.warnings).toHaveLength(2)
    expect(isSupportedSite(config.sites[0])).toBe(true)
  })

  it('parses UTF-8 and UTF-16 bytes and empty sites array', () => {
    const json = '{"sites":[{"key":"a","name":"A","type":1,"api":"https://example.com/api"}]}'
    expect(parseTVBoxConfigBytes(new TextEncoder().encode(json)).sites).toHaveLength(1)

    const utf16 = new Uint8Array(2 + json.length * 2)
    utf16[0] = 0xff
    utf16[1] = 0xfe
    for (let i = 0; i < json.length; i += 1) {
      const code = json.charCodeAt(i)
      utf16[2 + i * 2] = code & 0xff
      utf16[3 + i * 2] = code >> 8
    }
    expect(parseTVBoxConfigBytes(utf16).sites).toHaveLength(1)

    const empty = parseTVBoxConfigText('{"sites":[]}')
    expect(empty.sites).toEqual([])
    expect(empty.name).toBeUndefined()
  })

  it('reports error inputs clearly', () => {
    expect(() => parseTVBoxConfigText('')).toThrowError('配置内容为空')
    expect(() => parseTVBoxConfigText('   \n')).toThrowError('配置内容为空')
    expect(() => parseTVBoxConfigText('{not json')).toThrowError(/不是有效的 JSON/)
    expect(() => parseTVBoxConfigText('[]')).toThrowError('配置根节点必须是 JSON 对象')
    expect(() => parseTVBoxConfigText('{"sites":{}}')).toThrowError('配置中的 sites 字段必须是数组')
    expect(() => parseTVBoxConfigText('{"name":"x"}')).toThrowError(/缺少 sites 数组/)
  })
})

describe('TVBoxConfigJSONCompatibility', () => {
  // Shapes seen in shared configs, reduced to a minimum. None of these strings comes
  // from a real configuration.
  const api = 'https://cms.example.com/api.php/provide/vod/'

  it('parses a raw line break inside a string after strict parsing fails', () => {
    const text = '{"sites":[{"key":"a","name":"A","type":0,"api":"' + api + '\r\n"}]}'
    expect(() => JSON.parse(text)).toThrowError(/Bad control character/)
    const config = parseTVBoxConfigText(text)
    expect(config.sites).toHaveLength(1)
    expect(config.sites[0].key).toBe('a')
    expect(parseConfigJSONValue(text)).toEqual({
      sites: [{ key: 'a', name: 'A', type: 0, api: api + '\r\n' }]
    })
    expect(config.warnings).toEqual([])
  })

  it('keeps escaped and literal backslashes when escaping a raw control character', () => {
    const text = '{"sites":[{"key":"a","name":"quote \\" and \\\\ then\ttab","type":1,"api":"x"}]}'
    expect(JSON.parse(relaxConfigJSONText(text))).toEqual({
      sites: [{ key: 'a', name: 'quote " and \\ then\ttab', type: 1, api: 'x' }]
    })
  })

  it('drops a comma directly before a closing bracket, also across line breaks', () => {
    const text =
      '{\n  "sites": [\n' +
      '    {"key":"a","name":"A","type":1,"api":"x"},\n' +
      '  ],\n' +
      '  "parses": [],\n' +
      '  "flags": ["a", "b",]\n' +
      '}'
    expect(() => JSON.parse(text)).toThrowError()
    expect(parseTVBoxConfigText(text).sites.map((site) => site.key)).toEqual(['a'])
  })

  it('leaves a comma that is followed by a value alone', () => {
    const text = '{"sites":[{"key":"a","api":"x"} , {"key":"b","api":"y"},[]],"flags":[","]}'
    expect(relaxConfigJSONText(text)).toBe(text)
    expect(parseTVBoxConfigText(text).sites.map((site) => site.key)).toEqual(['a', 'b'])
  })

  it("reads an escaped apostrophe as a literal apostrophe", () => {
    const text = '{"sites":[{"key":"a","name":"it\\\'s","type":1,"api":"x"}]}'
    expect(() => JSON.parse(text)).toThrowError(/Bad escaped character/)
    expect(parseConfigJSONValue(text)).toEqual({ sites: [{ key: 'a', name: "it's", type: 1, api: 'x' }] })
    // Only the apostrophe: every other unknown escape stays an error.
    expect(() => parseTVBoxConfigText('{"sites":[{"key":"a","ext":"a\\vb"}]}')).toThrowError(/不是有效的 JSON/)
  })

  it('does not change strict JSON at all', () => {
    const text = JSON.stringify({
      sites: [
        {
          key: 'a',
          name: '逗号, 括号] 和引号"留在字符串里',
          type: 1,
          api,
          ext: 'a,b\tc\\d\u0001"e"]'
        }
      ],
      flags: []
    })
    expect(relaxConfigJSONText(text)).toBe(text)
    expect(JSON.parse(relaxConfigJSONText(text))).toEqual(JSON.parse(text))
  })

  it('still reports the original error when the retry does not make the text valid', () => {
    // The text keeps a genuine defect after the line break is escaped: an unquoted value.
    const text = '{"sites":[{"key":"a","api":"x\n"},{"key":b}]}'
    let message = ''
    try {
      parseTVBoxConfigText(text)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toMatch(/^配置不是有效的 JSON：.*position/)
  })

  it('keeps other defects as real errors', () => {
    expect(() => parseTVBoxConfigText('{"sites":[]} ]')).toThrowError(/不是有效的 JSON/)
    expect(() => parseTVBoxConfigText('{sites:[]}')).toThrowError(/不是有效的 JSON/)
    expect(() => parseTVBoxConfigText('{"sites":[{"key":"a","ext":"\\x41"}]}')).toThrowError(
      /不是有效的 JSON/
    )
    // A control character right after a backslash would not be the same text once escaped.
    expect(() => parseTVBoxConfigText('{"sites":[{"key":"a","ext":"x\\\ny"}]}')).toThrowError(
      /不是有效的 JSON/
    )
    // A comma before a closing brace is not accepted by the reference clients either.
    expect(() => parseTVBoxConfigText('{"sites":[{"key":"a",}]}')).toThrowError(/不是有效的 JSON/)
    expect(() => parseTVBoxConfigText('{"a":1}{"sites":[]}')).toThrowError(/不是有效的 JSON/)
    expect(() => parseTVBoxConfigText('')).toThrowError('配置内容为空')
  })

  it('gives the same result for directory documents', () => {
    const text = '{"urls":[{"url":"https://example.com/a.json","name":"A"},]}'
    expect(ConfigDocumentParser.parseString(text).kind).toBe('directory')
  })
})

describe('TVBoxConfigDecoder', () => {
  it('decodes FongMi-style image + base64 wrapped config with comments', () => {
    const jsonc = `{
      // comment line inside config
      "spider": "https://example.com/a.jpg;md5;abc",
      "sites": [
        {"key": "玩偶", "name": "玩偶哥哥4K", "type": 3, "api": "csp_WoGGGuard"},
        //{"key": "removed", "name": "commented", "type": 1, "api": "https://x"}
        {"key": "ok", "name": "CMS", "type": 1, "api": "https://example.com/api.php/provide/vod/"}
      ]
    }`
    const payload = Buffer.from(jsonc, 'utf8').toString('base64')
    const marker = 'alFoySJl**'
    const prefix = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
    const bytes = new Uint8Array([...prefix, ...Buffer.from(marker + payload, 'utf8')])
    const text = decodeConfigTextFromBytes(bytes)
    expect(text).not.toContain('// comment')
    const config = parseTVBoxConfigText(text)
    expect(config.sites).toHaveLength(2)
    expect(config.sites[0].compatibility).toEqual({
      kind: 'woggCloud',
      baseURL: 'https://www.wogg.net/'
    })
    expect(config.sites[1].compatibility).toEqual({
      kind: 'appleCMSJSON',
      baseURL: 'https://example.com/api.php/provide/vod/'
    })
  })

  it('strips CRLF comments and keeps URLs, emoji variation selectors and comment markers', () => {
    const jsonc =
      '{\r\n  "sites": [\r\n' +
      '    {"key":"xb","name":"\uFE0F短视频(XB)","type":3,"api":"csp_X","ext":"分类url:http://www.sharenice.net/{cateId},嗅探词:play/?#?item"},\r\n' +
      '    //{"key":"commented","name":"removed","type":3,"api":"csp_X"},\r\n' +
      '    /* block comment */\r\n' +
      '    {"key":"cms","name":"CMS","type":1,"api":"https://example.com/api.php/provide/vod/"}\r\n' +
      '  ]\r\n}'
    const decoded = decodeConfigTextFromString(jsonc)
    expect(decoded).toContain('http://www.sharenice.net/{cateId}')
    expect(decoded).not.toContain('commented')
    const config = parseTVBoxConfigText(decoded)
    expect(config.sites).toHaveLength(2)
    expect(config.sites[0].name).toBe('\uFE0F短视频(XB)')
    expect(config.sites[0].ext).toBe(
      '分类url:http://www.sharenice.net/{cateId},嗅探词:play/?#?item'
    )
    expect(isSupportedSite(config.sites[1])).toBe(true)
  })

  it('keeps comment markers inside string literals', () => {
    const json = JSON.stringify({
      sites: [{ key: 'a', name: 'A', type: 1, api: 'https://example.com/api.php/provide/vod/' }]
    })
    expect(stripJsonComments(json)).toBe(json)
    expect(unwrapBase64Payload(json)).toBeUndefined()
  })
})

describe('preset default sources', () => {
  it('ships representative public runtimes without credentials or automatic Spider authorization', () => {
    expect(DEFAULT_SOURCES_JSON.sites).toHaveLength(8)
    expect(DEFAULT_SOURCES_JSON.sites.map((site) => site.name)).toEqual([
      '淘片采集',
      '虎牙采集',
      '360采集',
      '玩偶哥哥',
      '虎牙直播',
      '兔小贝（JS Spider）',
      '电影蜜蜂（Android Spider）',
      '番茄动漫（Python Spider）'
    ])
    const config = parseDefaultSources()
    expect(config.sites.map((site) => site.compatibility.kind)).toEqual([
      'appleCMSJSON',
      'appleCMSJSON',
      'appleCMSJSON',
      'woggCloud',
      'huyaLive',
      'jsSpider',
      'androidSpider',
      'pythonSpider'
    ])
    expect(config.sites.filter((site) => site.compatibility.kind === 'appleCMSJSON')).toHaveLength(3)
    expect(config.sites.find((site) => site.key === 'dianyingmifeng-android')).toMatchObject({
      api: 'csp_XBPQ',
      jar: 'https://gh-proxy.com/raw.githubusercontent.com/yw88075/tvbox/main/HeChengChaXiu.jar'
    })
    expect(config.sites.find((site) => site.key === 'tuxiaobei-js')?.ext).toContain('73bac3cf36a3fd3411fdad94d0d8fa736a8fac08')
    expect(DEFAULT_SOURCES_RAW).toContain('taopianapi.com')
    expect(DEFAULT_SOURCES_RAW.toLowerCase()).not.toContain('cookie')
    expect(DEFAULT_SOURCES_RAW.toLowerCase()).not.toContain('token')
    expect(classifySite('wogg', '3', 'csp_WoGGGuard', undefined).kind).toBe('woggCloud')
  })

  it('exposes a fetch-based HttpClient contract', () => {
    const client = createFetchHttpClient()
    expect(typeof client.send).toBe('function')
  })
})
