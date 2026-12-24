import { execFileSync } from 'node:child_process'
import { createCipheriv } from 'node:crypto'
import { existsSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HttpClient, HttpRequestInit, HttpResponse } from '../src/core'
import {
  PythonSpiderService,
  pythonSandboxProfile,
  type PythonHelperCommand,
  type PythonHelperCommandContext,
  type PythonSpiderOperation,
  type PythonSpiderTarget
} from '../src/main/pythonSpider'

const fixturePath = path.resolve(__dirname, 'fixtures/python/spider_fixture.py')
const python = process.env.MACBOX_PY_SPIDER_PYTHON || '/usr/bin/python3'
const pythonAvailable = existsSync(python)
const configDirs: string[] = []
const helperDirs: string[] = []

/** True when `npm run build:py` has installed the third-party bundle for this interpreter. */
function bundleInstalled(): boolean {
  if (!pythonAvailable) return false
  try {
    const tag = execFileSync(python, ['-I', '-S', '-c', 'import sys; print(sys.implementation.cache_tag)'], { encoding: 'utf8' }).trim()
    return tag !== '' && existsSync(path.resolve(__dirname, '../py-helper/vendor', tag))
  } catch {
    return false
  }
}

const bundled = bundleInstalled()

afterEach(async () => {
  await Promise.all(configDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
  helperDirs.length = 0
})

/**
 * Runs the real helper with the fixture. 'audit' keeps the operating system
 * sandbox out of the unit tests; the production path is exercised separately.
 */
function fixtureCommand(context: PythonHelperCommandContext): PythonHelperCommand {
  helperDirs.push(context.tempDir)
  return {
    executable: python,
    args: ['-I', '-S', '-B', '-X', 'utf8', context.helperPath],
    env: { HOME: context.tempDir, TMPDIR: context.tempDir },
    sandboxMode: 'audit'
  }
}

async function fixtureTarget(ext = '', script?: Buffer | string): Promise<PythonSpiderTarget> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-py-test-'))
  configDirs.push(dir)
  await fs.writeFile(path.join(dir, 'spider_fixture.py'), script ?? await fs.readFile(fixturePath))
  return {
    siteId: 'fixture-site',
    name: 'Python fixture',
    api: 'spider_fixture.py',
    ext,
    configPath: path.join(dir, 'config.json')
  }
}

function classMap(raw: string): Record<string, string> {
  const parsed = JSON.parse(raw) as { class: Array<{ type_id: string; type_name: string }> }
  return Object.fromEntries(parsed.class.map((entry) => [entry.type_id, entry.type_name]))
}

function textResponse(body: string, status = 200, headers: Record<string, string> = {}): HttpResponse {
  return { status, headers, body: new TextEncoder().encode(body) }
}

/**
 * Each operation starts a helper process, so a loaded machine needs more than
 * the default five seconds. The service's own deadlines are far shorter.
 */
const helperTimeout = 30_000

describe.skipIf(!pythonAvailable)('PythonSpiderService', () => {
  it('runs the complete Spider model in a separate child process', async () => {
    const target = await fixtureTarget()
    const service = new PythonSpiderService({ command: fixtureCommand })
    expect(await service.categories(target)).toEqual([
      { id: '1', name: '电影' },
      { id: '2', name: '电视剧' },
      { id: '3', name: '电影' }
    ])
    expect((await service.videos(target, undefined, 1)).items[0].name).toBe('独立进程 Fixture')
    expect((await service.videos(target, 'movie', 2)).items[0].id).toBe('fixture-movie-2')
    expect((await service.search(target, '测试', 1)).items[0].name).toBe('搜索:测试')
    const detail = await service.detail(target, 'fixture-1')
    expect(detail.summary.name).toBe('独立进程 Fixture')
    expect(detail.playSources[0].episodes[0].rawURL).toBe('https://media.example.com/index.m3u8')
    const playback = await service.play(target, 'fixture', detail.playSources[0].episodes[0].rawURL)
    expect(playback.url).toBe('https://media.example.com/index.m3u8')
    expect(playback.format.kind).toBe('m3u8')
    expect(playback.headers).toEqual({ 'User-Agent': 'FixtureUA', Referer: 'https://example.com' })
  }, helperTimeout)

  it('treats only a missing or empty recommendation method as an empty home', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand })
    for (const body of ['pass', 'def homeVideoContent(self): return {}']) {
      const target = await fixtureTarget('', `class Spider:\n    ${body}`)
      expect((await service.videos(target, undefined, 1)).items).toEqual([])
    }
    const malformed = await fixtureTarget('', 'class Spider:\n    def homeVideoContent(self): return {"bad": True}')
    await expect(service.videos(malformed, undefined, 1)).rejects.toThrow('缺少 list')
  }, helperTimeout)

  it('fills only a blank name on the exact selected detail', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand })
    const target = await fixtureTarget('', `
class Spider:
    def detailContent(self, ids):
        return {"list": [{"vod_id": "a", "vod_name": "", "vod_play_url": "EP1$opaque"}]}
`)
    const detail = await service.detail(target, 'a', undefined, '列表片名')
    expect(detail.summary).toEqual({ id: 'a', name: '列表片名' })
    expect(detail.playSources[0].episodes[0].rawURL).toBe('opaque')
    await expect(service.detail(target, 'b', undefined, '别的影片')).rejects.toThrow('ID 或名称')
    await expect(service.detail(target, 'a')).rejects.toThrow('ID 或名称')
    expect((await service.detail(await fixtureTarget(), 'fixture-1', undefined, '列表片名')).summary.name)
      .toBe('独立进程 Fixture')
  }, helperTimeout)

  it('selects the first valid quality in source order and retains playback checks', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand })
    const target = await fixtureTarget('', `
class Spider:
    def playerContent(self, flag, id, vip):
        if flag == "oversized":
            return {"url": ["HD", id] * 65}
        return {"parse": 0, "url": [] if flag == "empty" else [
            "bad", "http://127.0.0.1/p.mp4", "bad", "https://cdn.example.com/p.html",
            "HD", "https://cdn.example.com/a.m3u8", "SD", "https://cdn.example.com/b.mp4"],
            "header": {"Cookie": "blocked"} if flag == "unsafe" else {"User-Agent": "Fixture"}}
`)
    expect(await service.play(target, 'safe', 'opaque')).toMatchObject({
      url: 'https://cdn.example.com/a.m3u8', headers: { 'User-Agent': 'Fixture' }
    })
    await expect(service.play(target, 'empty', 'opaque')).rejects.toThrow('清晰度')
    await expect(service.play(target, 'oversized', 'opaque')).rejects.toThrow('64')
    await expect(service.play(target, 'unsafe', 'opaque')).rejects.toThrow('不允许字段 Cookie')
  }, helperTimeout)

  it('sniffs only the selected web quality and never probes other choices', async () => {
    const sniffed: string[] = []
    const service = new PythonSpiderService({
      command: fixtureCommand,
      sniffer: async ({ url }) => {
        sniffed.push(url)
        return { url: 'https://cdn.example.com/index.m3u8', format: { kind: 'm3u8' } }
      }
    })
    const target = await fixtureTarget('', `
class Spider:
    def playerContent(self, flag, id, vip):
        return {"parse": 1, "playUrl": "https://example.com/", "url": ["HD", "one.html", "SD", "two.html"]}
`)
    expect((await service.play(target, 'web', 'opaque')).format.kind).toBe('m3u8')
    expect(sniffed).toEqual(['https://example.com/one.html'])
  }, helperTimeout)

  it('scopes script-set cookies to one session, host, path and secure transport', async () => {
    const requests: HttpRequestInit[] = []
    const service = new PythonSpiderService({ command: fixtureCommand, httpClient: {
      send: async request => {
        requests.push(request)
        if (requests.length === 1) return textResponse('', 302, { Location: 'https://other.example.com/v/1' })
        if (requests.length === 3) return textResponse('', 302, { Location: '/other' })
        return textResponse('ok', 200, { 'Set-Cookie': 'server=ignored' })
      }
    } })
    const target = await fixtureTarget('', `
import requests
class Spider:
    def homeContent(self, filter):
        s = requests.Session()
        s.cookies.clear()
        s.cookies.set("mode", "fixture", domain="example.com", path="/v", secure=True)
        assert s.cookies.get("mode") == "fixture"
        url = "https://example.com/v/1"
        assert "Set-Cookie" not in s.get(url).headers
        s.get(url)
        s.get("https://sub.example.com/v/1")
        s.get("https://example.com/video")
        s.get("http://example.com/v/1")
        requests.Session().get(url)
        assert s.cookies.get_dict() == {"mode": "fixture"}
        s.cookies.clear()
        s.get(url)
        return {"class": []}
`)
    await service.categories(target)
    expect(requests.map(r => r.headers?.Cookie)).toEqual([
      'mode=fixture', undefined, 'mode=fixture', undefined, undefined, undefined, undefined, undefined, undefined
    ])
  }, helperTimeout)

  it('brokers HTTP through the injected bounded host client', async () => {
    const requests: HttpRequestInit[] = []
    const httpClient: HttpClient = {
      send: async (request) => {
        requests.push(request)
        return textResponse('宿主网络分类')
      }
    }
    const service = new PythonSpiderService({ command: fixtureCommand, httpClient })
    expect(await service.categories(await fixtureTarget('network'))).toEqual([{ id: 'movie', name: '宿主网络分类' }])
    expect(requests.map((request) => request.url)).toEqual(['https://example.com/category.txt'])
    expect(requests[0].method).toBe('GET')
    expect(requests[0].headers?.Referer).toBe('https://example.com')
  }, helperTimeout)

  it('rewrites POST to GET and drops the body after a redirect', async () => {
    const requests: Array<{ method: string; url: string; body?: HttpRequestInit['body']; headers: Record<string, string> }> = []
    const httpClient: HttpClient = {
      send: async (request): Promise<HttpResponse> => {
        requests.push({ method: request.method ?? 'GET', url: request.url, body: request.body, headers: request.headers ?? {} })
        if (requests.length === 1) return textResponse('', 303, { Location: '/final' })
        return textResponse('重定向分类')
      }
    }
    const service = new PythonSpiderService({ command: fixtureCommand, httpClient })
    expect(await service.categories(await fixtureTarget('redirect-post'))).toEqual([{ id: 'movie', name: '重定向分类' }])
    expect(requests.map((request) => request.method)).toEqual(['POST', 'GET'])
    expect(requests[0].body).toBe('fixture-body')
    expect(requests[1].body).toBeUndefined()
    expect(requests[1].headers['Content-Type']).toBeUndefined()
  }, helperTimeout)

  it('rejects private-network callbacks in the host bridge', async () => {
    const httpClient: HttpClient = {
      send: async () => { throw new Error('private network must not reach transport') }
    }
    const service = new PythonSpiderService({ command: fixtureCommand, httpClient })
    await expect(service.categories(await fixtureTarget('private-network'))).rejects.toThrow('不得指向本机')
  }, helperTimeout)

  it('drops browser hop-by-hop headers and limits the accepted encodings', async () => {
    const requests: HttpRequestInit[] = []
    const httpClient: HttpClient = {
      send: async (request) => {
        requests.push(request)
        return textResponse('浏览器请求头')
      }
    }
    const service = new PythonSpiderService({ command: fixtureCommand, httpClient })
    expect(await service.categories(await fixtureTarget('browser-headers'))).toEqual([{ id: 'movie', name: '浏览器请求头' }])
    expect(requests[0].headers).toEqual({ 'User-Agent': 'FixtureBrowser', 'Accept-Encoding': 'gzip, deflate' })
  }, helperTimeout)

  it('rejects a bridge request that sets a forbidden header', async () => {
    const httpClient: HttpClient = { send: async () => textResponse('never') }
    const service = new PythonSpiderService({ command: fixtureCommand, httpClient })
    await expect(service.categories(await fixtureTarget('bad-header'))).rejects.toThrow('不允许设置请求头 Host')
  }, helperTimeout)

  it('limits the number of bridge requests per operation', async () => {
    let calls = 0
    const httpClient: HttpClient = {
      send: async () => {
        calls += 1
        return textResponse('ok')
      }
    }
    const service = new PythonSpiderService({ command: fixtureCommand, httpClient, limits: { maxRequests: 4 } })
    await expect(service.categories(await fixtureTarget('requests-loop'))).rejects.toThrow('请求数超过限制')
    expect(calls).toBe(4)
  }, helperTimeout)

  it('terminates a hung helper at the operation deadline', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand, limits: { operationTimeoutMs: 3000 } })
    await expect(service.categories(await fixtureTarget('hang'))).rejects.toThrow('超时')
  }, 20_000)

  it('stops a helper that exceeds the memory limit', async () => {
    const service = new PythonSpiderService({
      command: fixtureCommand,
      limits: { maxMemoryBytes: 96 * 1024 * 1024, operationTimeoutMs: 20_000 }
    })
    await expect(service.categories(await fixtureTarget('memory'))).rejects.toThrow('内存占用超过限制')
  }, 30_000)

  for (const packages of ['auto', 'shim'] as const) {
    it(`denies file, process and network access from the script (${packages})`, async () => {
      const service = new PythonSpiderService({ command: fixtureCommand, packages })
      const probes = classMap(await service.invoke(await fixtureTarget('probes'), 'categories', {}))
      expect(probes).toMatchObject({
        open: 'PermissionError',
        write: 'PermissionError',
        'os-system': 'AttributeError',
        subprocess: 'ImportError',
        socket: 'ImportError',
        connect: 'ImportError',
        pathlib: 'ImportError',
        'sibling-import': 'ImportError',
        eval: 'NameError',
        'proxy-url': 'UnsupportedFeature',
        'local-proxy': 'UnsupportedFeature',
        live: 'UnsupportedFeature',
        'real-system': 'PermissionError',
        'real-listdir': 'PermissionError',
        'real-fork': 'PermissionError'
      })
    }, helperTimeout)

    it(`keeps the sandbox closed when the script tries to tamper with it (${packages})`, async () => {
      const service = new PythonSpiderService({ command: fixtureCommand, packages })
      const results = classMap(await service.invoke(await fixtureTarget('tamper'), 'categories', {}))
      expect(results['hook-reachable']).toBe('no')
      expect(results).toMatchObject({
        'real-open': 'PermissionError',
        'listdir-after': 'PermissionError',
        'subprocess-after': 'ImportError',
        'socket-after': 'ImportError'
      })
    }, helperTimeout)
  }

  it.skipIf(!bundled)('loads the bundled lxml, PyQuery and BeautifulSoup', async () => {
    const target = await fixtureTarget('bundled')
    const auto = classMap(await new PythonSpiderService({ command: fixtureCommand }).invoke(target, 'categories', {}))
    const required = classMap(await new PythonSpiderService({ command: fixtureCommand, packages: 'bundled' }).invoke(target, 'categories', {}))
    expect(auto.serialized).toBe('<html><body><p>x</p></body></html>')
    expect(required.serialized).toBe(auto.serialized)
    const shim = classMap(await new PythonSpiderService({ command: fixtureCommand, packages: 'shim' }).invoke(target, 'categories', {}))
    expect(shim.serialized).toBe('<html><p>x</p></html>')
  }, helperTimeout)

  it.skipIf(!bundled)('routes a PyQuery URL through the host bridge', async () => {
    const requests: string[] = []
    const httpClient: HttpClient = {
      send: async (request) => {
        requests.push(request.url)
        return textResponse('<html><body><h1>页面</h1></body></html>')
      }
    }
    const service = new PythonSpiderService({ command: fixtureCommand, httpClient, packages: 'bundled' })
    const probes = classMap(await service.invoke(await fixtureTarget('lxml'), 'categories', {}))
    expect(probes['pyquery-url']).toBe('allowed')
    expect(requests).toEqual(['https://example.com/page.html'])
  }, helperTimeout)

  for (const packages of ['auto', 'shim'] as const) {
    it(`matches the real PyQuery package on a representative probe (${packages})`, async () => {
      const service = new PythonSpiderService({ command: fixtureCommand, packages })
      const probe = classMap(await service.invoke(await fixtureTarget('pyquery'), 'categories', {}))
      // Produced by the bundled pyquery 2.0.1 with lxml 6.2.1; see py-helper/README.md.
      const expected: Record<string, string> = {
        "add-class": "item marked",
        "append": "<li class=\"item odd\" data-id=\"1\"><a href=\"/movie\">电影</a><span>9.1</span>taillead<b>!</b>tail</li>",
        "attr-keyword": "k",
        "attr-remove": "None",
        "attr-set-all": "1|1|1",
        "children": "电影|9.1",
        "class": "item odd",
        "closest": "电影9.1tail|电视剧8.2|动画7.3",
        "contents": "3",
        "count": "3",
        "each": "[0, 1]",
        "empty-attr": "None",
        "empty-text": "",
        "eq-last": "动画7.3",
        "eq-out": "0",
        "first-href": "/movie",
        "get": "电视剧8.2",
        "has-class": "True",
        "html-set": "<p class=\"raw\"><i>x</i>&amp;</p>",
        "index": "2",
        "is-item": "True",
        "item-html": "<a href=\"/movie\">电影</a><span>9.1</span>tail",
        "item-text": "电影9.1tail",
        "length": "3",
        "map": "1|2|3",
        "map-none": "[0, 2]",
        "missing-attr": "None",
        "next": "/tv",
        "next-all": "电视剧8.2|动画7.3",
        "not-odd": "电视剧8.2|动画7.3",
        "note": "第一行 第二行",
        "note-raw": "  第一行\n 第二行  ",
        "odd": "电影9.1tail",
        "outer-html": "<li class=\"item\" data-id=\"2\"><a href=\"/tv\">电视剧</a><span>8.2</span></li>",
        "parent": "list",
        "prepend": "<li class=\"item odd\" data-id=\"1\"><b>!</b><a href=\"/movie\">电影</a><span>9.1</span>tail</li>",
        "prev": "/tv",
        "prev-all": "电影9.1tail|电视剧8.2",
        "raw-html": "A &amp; B &lt; C",
        "remove-class": "item",
        "remove-expr": "电视剧8.2\n动画7.3",
        "remove-self": "<p class=\"note\">  第一行\n 第二行  </p>",
        "repr": "[<li.item.odd>, <li.item>, <li.item.last>]",
        "select-val": "2",
        "set-attr": "9",
        "siblings": "电影9.1tail|动画7.3",
        "size": "3",
        "slice": "电视剧8.2|动画7.3",
        "text": "电影9.1tail 电视剧8.2 动画7.3",
        "text-set": "<p class=\"raw\">z &amp; &lt;b&gt;</p>",
        "texts": "电影9.1tail|电视剧8.2|动画7.3",
        "toggle-class": "item/item odd",
        "val": "关键词",
        "valueless": "checked",
        "wrap-str": "<ul class=\"list\"><li class=\"item odd\" data-id=\"1\"><a href=\"/movie\">电影</a><span>9.1</span>tail</li><li class=\"item\" data-id=\"2\"><a href=\"/tv\">电视剧</a><span>8.2</span></li><li class=\"item last\" data-id=\"3\"><a href=\"/anime\">动画</a><span>7.3</span></li></ul>",
      }
    expect(probe).toEqual(expected)
    }, helperTimeout)
  }

  it('reports script exceptions and unsupported features distinctly', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand })
    await expect(service.categories(await fixtureTarget('raise'))).rejects.toThrow('首页分类失败')
    await expect(service.categories(await fixtureTarget('raise'))).rejects.toThrow('fixture failure')
    await expect(service.categories(await fixtureTarget('unsupported'))).rejects.toThrow('暂不支持的能力')
  }, helperTimeout)

  it('ignores browser transport headers in playback headers but keeps credentials refused', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand })
    const playback = await service.play(await fixtureTarget('play-browser-headers'), 'fixture', 'https://media.example.com/index.m3u8')
    expect(playback.headers).toEqual({ 'User-Agent': 'FixtureUA', Referer: 'https://example.com' })
    await expect(service.play(await fixtureTarget('play-cookie'), 'fixture', 'https://media.example.com/index.m3u8'))
      .rejects.toThrow('不允许字段 Cookie')
  }, helperTimeout)

  it('rejects playback headers that carry credentials', async () => {
    const target = await fixtureTarget('play-cookie')
    const service = new PythonSpiderService({ command: fixtureCommand })
    await expect(service.play(target, 'fixture', 'https://media.example.com/index.m3u8')).rejects.toThrow('不允许字段 Cookie')
  }, helperTimeout)

  it('decrypts AES-CBC content exactly like Node crypto', async () => {
    const plain = JSON.stringify({
      list: [{
        vod_id: 'fixture-1',
        vod_name: 'AES Fixture',
        vod_pic: 'https://example.com/poster.jpg',
        vod_content: 'decrypted',
        vod_play_from: 'fixture',
        vod_play_url: '第一集$https://media.example.com/index.m3u8'
      }]
    })
    const cipher = createCipheriv('aes-128-cbc', Buffer.from('0123456789abcdef'), Buffer.from('abcdefghijklmnop'))
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    const httpClient: HttpClient = { send: async () => ({ status: 200, headers: {}, body: new Uint8Array(body) }) }
    const service = new PythonSpiderService({ command: fixtureCommand, httpClient })
    const detail = await service.detail(await fixtureTarget('aes'), 'fixture-1')
    expect(detail.summary.name).toBe('AES Fixture')
    expect(detail.content).toBe('decrypted')
  }, helperTimeout)

  it('removes the helper temp directory after success and after failure', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand })
    await service.categories(await fixtureTarget())
    await expect(service.categories(await fixtureTarget('raise'))).rejects.toThrow()
    expect(helperDirs).toHaveLength(2)
    for (const dir of helperDirs) {
      await expect(fs.stat(dir)).rejects.toThrow()
    }
  }, helperTimeout)

  it('refuses unknown operations', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand })
    const target = await fixtureTarget()
    await expect(service.invoke(target, 'proxy' as PythonSpiderOperation, {})).rejects.toThrow('不允许调用未知')
  })

  it('refuses local scripts that leave the configuration directory', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand })
    const outer = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-py-test-'))
    configDirs.push(outer)
    const configDir = path.join(outer, 'config')
    await fs.mkdir(configDir)
    const outside = path.join(outer, 'outside.py')
    await fs.writeFile(outside, 'raise SystemExit("outside")')
    const target: PythonSpiderTarget = {
      siteId: 'fixture-site',
      name: 'Python fixture',
      api: '../outside.py',
      configPath: path.join(configDir, 'config.json')
    }
    await expect(service.categories(target)).rejects.toThrow('越出所属配置目录')
    // A symlink inside the configuration directory resolves outside it.
    await fs.symlink(outside, path.join(configDir, 'linked.py'))
    target.api = 'linked.py'
    await expect(service.categories(target)).rejects.toThrow('越出所属配置目录')
  })

  it('rejects local scripts that are empty, too large or not UTF-8', async () => {
    const service = new PythonSpiderService({ command: fixtureCommand, limits: { maxScriptBytes: 1024 } })
    await expect(service.categories(await fixtureTarget('', ''))).rejects.toThrow('脚本为空')
    await expect(service.categories(await fixtureTarget('', Buffer.from([0xff, 0xfe, 0x00])))).rejects.toThrow('不是有效的 UTF-8')
    await expect(service.categories(await fixtureTarget())).rejects.toThrow('超过大小限制')
    const rootless: PythonSpiderTarget = { siteId: 'x', name: 'x', api: './spider.py' }
    await expect(service.categories(rootless)).rejects.toThrow('缺少可解析的配置根地址')
  })

  it('loads remote scripts relative to the configuration URL through the host client', async () => {
    const script = await fs.readFile(fixturePath)
    const urls: string[] = []
    const scriptHttpClient: HttpClient = {
      send: async (request) => {
        urls.push(request.url)
        if (urls.length === 1) return textResponse('', 302, { Location: 'https://cdn.example.com/spider_fixture.py' })
        return { status: 200, headers: {}, body: new Uint8Array(script) }
      }
    }
    const service = new PythonSpiderService({ command: fixtureCommand, scriptHttpClient })
    const target: PythonSpiderTarget = {
      siteId: 'remote',
      name: 'remote',
      api: './py/spider_fixture.py',
      configURL: 'https://config.example.com/warehouse/config.json'
    }
    expect(await service.categories(target)).toHaveLength(3)
    expect(urls).toEqual([
      'https://config.example.com/warehouse/py/spider_fixture.py',
      'https://cdn.example.com/spider_fixture.py'
    ])
  }, helperTimeout)

  it('rejects remote scripts that are missing or too large', async () => {
    const script = await fs.readFile(fixturePath)
    const target: PythonSpiderTarget = {
      siteId: 'remote',
      name: 'remote',
      api: 'spider_fixture.py',
      configURL: 'https://config.example.com/config.json'
    }
    const missing: HttpClient = { send: async () => textResponse('not found', 404) }
    await expect(new PythonSpiderService({ command: fixtureCommand, scriptHttpClient: missing }).categories(target))
      .rejects.toThrow('脚本下载失败：HTTP 404')
    const large: HttpClient = { send: async () => ({ status: 200, headers: {}, body: new Uint8Array(script) }) }
    const small = new PythonSpiderService({ command: fixtureCommand, scriptHttpClient: large, limits: { maxScriptBytes: 1024 } })
    await expect(small.categories(target)).rejects.toThrow('超过大小限制')
  })
})

describe.skipIf(process.platform !== 'darwin' || !pythonAvailable)('PythonSpiderService in the production sandbox', () => {
  it('runs the protocol chain under sandbox-exec', async () => {
    const service = new PythonSpiderService({ pythonExecutable: python })
    const target = await fixtureTarget()
    expect(await service.categories(target)).toHaveLength(3)
    const detail = await service.detail(target, 'fixture-1')
    const playback = await service.play(target, 'fixture', detail.playSources[0].episodes[0].rawURL)
    expect(playback.url).toBe('https://media.example.com/index.m3u8')
  }, 60_000)

  it('lets the operating system deny what the audit hook cannot', async () => {
    const service = new PythonSpiderService({ pythonExecutable: python })
    const probes = classMap(await service.invoke(await fixtureTarget('probes'), 'categories', {}))
    expect(probes['real-stat']).toBe('PermissionError')
    expect(probes).toMatchObject({
      open: 'PermissionError',
      subprocess: 'ImportError',
      socket: 'ImportError',
      'real-system': 'PermissionError',
      'real-listdir': 'PermissionError',
      'real-fork': 'PermissionError'
    })
  }, 60_000)

  it.skipIf(!bundled)('lets the operating system deny lxml entity reads and routes PyQuery through the bridge', async () => {
    const requests: string[] = []
    const httpClient: HttpClient = {
      send: async (request) => {
        requests.push(request.url)
        return textResponse('<html><body><h1>页面</h1></body></html>')
      }
    }
    const service = new PythonSpiderService({ pythonExecutable: python, packages: 'bundled', httpClient })
    const probes = classMap(await service.invoke(await fixtureTarget('lxml'), 'categories', {}))
    // lxml opens files and resolves entities from libxml2's own C code: no
    // audit event fires, the OS profile is what refuses both.
    expect(probes['parse-file']).toBe('OSError')
    expect(probes['entity-file']).not.toMatch(/^allowed/)
    expect(probes['pyquery-url']).toBe('allowed')
    expect(requests).toEqual(['https://example.com/page.html'])
  }, 60_000)

  it('builds a deny-by-default profile without network or write access', () => {
    const profile = pythonSandboxProfile({
      executable: '/opt/python/bin/python3',
      prefix: '/opt/python',
      basePrefix: '/opt/python',
      stdlib: '/opt/python/lib/python3.11',
      platstdlib: '/opt/python/lib/python3.11'
    }, '/app/py-helper')
    expect(profile.startsWith('(version 1)(deny default)')).toBe(true)
    expect(profile).toContain('(allow file-read* (subpath "/app/py-helper"))')
    expect(profile).toContain('(allow process-exec (subpath "/opt/python/bin"))')
    expect(profile).not.toContain('(allow process-exec (subpath "/app/py-helper"))')
    expect(profile).not.toContain('network')
    expect(profile).not.toContain('file-write')
  })
})
