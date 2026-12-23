import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { HttpClient, HttpRequestInit, HttpResponse } from '../src/core'
import { createFetchHttpClient } from '../src/core'
import { assertSpiderHttpURL, JSSpiderService, type JSSpiderTarget } from '../src/main/jsSpider'

const encoder = new TextEncoder()

function response(body: string | Uint8Array, url = 'https://fixture.test/data'): HttpResponse {
  return {
    status: 200,
    body: typeof body === 'string' ? encoder.encode(body) : body,
    headers: { 'content-type': 'text/plain', 'set-cookie': 'must-not-cross-the-bridge' },
    finalUrl: url
  }
}

function fixtureClient(scripts: Record<string, string>, requests: HttpRequestInit[] = []): HttpClient {
  return {
    async send(request) {
      requests.push(request)
      if (request.signal?.aborted) throw new Error('aborted')
      const body = scripts[request.url] ?? (request.url === 'https://fixture.test/data'
        ? JSON.stringify({ ok: true })
        : undefined)
      if (body === undefined) return { ...response('', request.url), status: 404 }
      return response(body, request.url)
    }
  }
}

function target(code?: string, ext?: string): { target: JSSpiderTarget; scripts: Record<string, string> } {
  const scripts: Record<string, string> = {}
  if (code !== undefined) scripts['https://fixture.test/rule.js'] = code
  return { target: { siteId: 'fixture', name: 'Fixture', api: 'https://fixture.test/rule.js', ext }, scripts }
}

const temporaryDirectories: string[] = []
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, recursiveOptions)))
})
const recursiveOptions = { recursive: true, force: true } as const

describe('JSSpiderService network destination policy', () => {
  it.each([
    'http://localhost/rule.js',
    'http://sub.localhost/rule.js',
    'http://printer.local/rule.js',
    'http://127.0.0.1/rule.js',
    'http://127.1/rule.js',
    'http://10.0.0.1/rule.js',
    'http://172.16.0.1/rule.js',
    'http://172.31.255.255/rule.js',
    'http://192.168.1.1/rule.js',
    'http://169.254.169.254/latest',
    'http://100.64.0.1/rule.js',
    'http://0.0.0.0/rule.js',
    'http://224.0.0.1/rule.js',
    'http://240.0.0.1/rule.js',
    'http://192.0.2.1/rule.js',
    'http://198.18.0.1/rule.js',
    'http://[::1]/rule.js',
    'http://[::]/rule.js',
    'http://[fc00::1]/rule.js',
    'http://[fd12::1]/rule.js',
    'http://[fe80::1]/rule.js',
    'http://[::ffff:127.0.0.1]/rule.js',
    'http://[::ffff:10.0.0.1]/rule.js',
    'http://[::ffff:a9fe:a9fe]/rule.js'
  ])('rejects a non-public script or request destination: %s', (rawURL) => {
    expect(() => assertSpiderHttpURL(rawURL)).toThrow('本机、私网、链路本地或保留地址')
  })

  it('allows public IPv4, IPv6 and DNS destinations without changing them', () => {
    expect(assertSpiderHttpURL('https://8.8.8.8/rule.js').toString()).toBe('https://8.8.8.8/rule.js')
    expect(assertSpiderHttpURL('https://[2606:4700:4700::1111]/rule.js').toString()).toBe('https://[2606:4700:4700::1111]/rule.js')
    expect(assertSpiderHttpURL('https://fixture.test/rule.js').toString()).toBe('https://fixture.test/rule.js')
    expect(assertSpiderHttpURL('http://172.32.0.1/rule.js').toString()).toBe('http://172.32.0.1/rule.js')
    expect(assertSpiderHttpURL('http://100.128.0.1/rule.js').toString()).toBe('http://100.128.0.1/rule.js')
    expect(assertSpiderHttpURL('https://[::ffff:8.8.8.8]/rule.js').toString()).toBe('https://[::ffff:808:808]/rule.js')
  })

  it('rejects private module and guest HTTP destinations before sending them', async () => {
    const requests: HttpRequestInit[] = []
    const client = fixtureClient({}, requests)
    const privateModule: JSSpiderTarget = {
      siteId: 'private-module', name: 'Private module', api: 'http://127.0.0.1/rule.js'
    }
    await expect(new JSSpiderService({ httpClient: client }).categories(privateModule))
      .rejects.toThrow('本机、私网')
    expect(requests).toHaveLength(0)

    const fixture = target(`globalThis.spider = { home() { return req('http://192.168.1.1/admin') } }`)
    await expect(new JSSpiderService({ httpClient: fixtureClient(fixture.scripts, requests) }).categories(fixture.target))
      .rejects.toThrow('本机、私网')
    expect(requests.map((request) => request.url)).toEqual(['https://fixture.test/rule.js'])
  })

  it('rejects a redirect to a private address before following it', async () => {
    const fixture = target(`globalThis.spider = { home() { return req('https://fixture.test/start') } }`)
    const requests: HttpRequestInit[] = []
    const client: HttpClient = {
      async send(request) {
        requests.push(request)
        if (request.url === 'https://fixture.test/rule.js') return response(fixture.scripts[request.url], request.url)
        if (request.url === 'https://fixture.test/start') {
          return { ...response('', request.url), status: 302, headers: { location: 'http://127.0.0.1/admin' } }
        }
        throw new Error('unexpected request')
      }
    }
    await expect(new JSSpiderService({ httpClient: client }).categories(fixture.target))
      .rejects.toThrow('本机、私网')
    expect(requests.map((request) => request.url)).toEqual([
      'https://fixture.test/rule.js',
      'https://fixture.test/start'
    ])
    expect(requests.every((request) => request.redirect === 'manual')).toBe(true)
  })

  it('rejects more than five redirect hops', async () => {
    const fixture = target(`globalThis.spider = { home() { return req('https://fixture.test/hop/0') } }`)
    const requests: HttpRequestInit[] = []
    const client: HttpClient = {
      async send(request) {
        requests.push(request)
        if (request.url === 'https://fixture.test/rule.js') return response(fixture.scripts[request.url], request.url)
        const match = request.url.match(/^https:\/\/fixture\.test\/hop\/(\d+)$/)
        if (match) {
          const hop = Number(match[1])
          return { ...response('', request.url), status: 302, headers: { location: `/hop/${hop + 1}` } }
        }
        throw new Error('unexpected request')
      }
    }
    await expect(new JSSpiderService({ httpClient: client }).categories(fixture.target))
      .rejects.toThrow('重定向超过 5 跳')
    expect(requests.map((request) => request.url)).toEqual([
      'https://fixture.test/rule.js',
      ...Array.from({ length: 6 }, (_, hop) => `https://fixture.test/hop/${hop}`)
    ])
  })

  it.each([301, 302, 303, 307, 308])('supports HTTP %s redirects with relative Location values', async (status) => {
    const fixture = target(`globalThis.spider = { home() { return req('https://fixture.test/start') } }`)
    const requests: HttpRequestInit[] = []
    const client: HttpClient = {
      async send(request) {
        requests.push(request)
        if (request.url === 'https://fixture.test/rule.js') return response(fixture.scripts[request.url], request.url)
        if (request.url === 'https://fixture.test/start') {
          return { ...response('', request.url), status, headers: { location: '/final' } }
        }
        if (request.url === 'https://fixture.test/final') return response('{"ok":true}', request.url)
        throw new Error('unexpected request')
      }
    }
    const raw = await new JSSpiderService({ httpClient: client }).invoke(fixture.target, 'home', [])
    expect(JSON.parse(raw)).toMatchObject({ status: 200, url: 'https://fixture.test/final', content: '{"ok":true}' })
  })
})


describe('JSSpiderService model mapping', () => {
  it('maps a plain Spider into existing CMS models and play resolution', async () => {
    const fixture = target(`
      globalThis.spider = {
        init(ext) { globalThis.extValue = ext },
        home(filter) { return { class: [{ type_id: 'movie', type_name: '电影' }] } },
        homeVod() { return { list: [{ vod_id: 'v1', vod_name: '首页影片' }] } },
        category(id, page) { return { list: [{ vod_id: id + page, vod_name: '分类影片' }], pagecount: 2 } },
        search(word, quick, page) { return { list: [{ vod_id: 's1', vod_name: word + page }] } },
        detail(id) { return { list: [{ vod_id: id, vod_name: '详情影片', vod_play_from: '主线路', vod_play_url: '第一集$episode-1#第二集$https://cdn.test/2.mp4' }] } },
        play(flag, id) { return { url: 'https://cdn.test/' + flag + '/' + id + '.mp4', parse: 0 } }
      }
    `, '{"tokenShape":"sanitized"}')
    const requests: HttpRequestInit[] = []
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts, requests) })

    expect(await service.categories(fixture.target)).toEqual([{ id: 'movie', name: '电影' }])
    expect((await service.videos(fixture.target, undefined, 1)).items[0]).toMatchObject({ id: 'v1', name: '首页影片' })
    expect((await service.videos(fixture.target, 'movie', 2)).items[0].id).toBe('movie2')
    expect((await service.search(fixture.target, '关键词', 1)).items[0].name).toBe('关键词1')
    const detail = await service.detail(fixture.target, 'v1')
    expect(detail.playSources[0]).toMatchObject({ name: '主线路' })
    expect(detail.playSources[0].episodes).toHaveLength(2)
    expect((await service.play(fixture.target, '主线路', 'episode-1')).url).toBe(new URL('https://cdn.test/主线路/episode-1.mp4').toString())
    expect(requests).toHaveLength(6) // One fresh script load per public operation; no guest HTTP was needed.
  })

  it('awaits all six Promise-returning Spider methods', async () => {
    const fixture = target(`
      globalThis.spider = {
        async home() { return { class: [{ type_id: 'movie', type_name: '异步电影' }] } },
        homeVod() { return Promise.resolve({ list: [{ vod_id: 'v1', vod_name: '异步首页' }] }) },
        async category(id, page) { return { list: [{ vod_id: id + page, vod_name: '异步分类' }] } },
        search(word, quick, page) { return Promise.resolve({ list: [{ vod_id: 's1', vod_name: word + page }] }) },
        async detail(id) {
          return { list: [{ vod_id: id, vod_name: '异步详情', vod_play_from: '主线路', vod_play_url: '第一集$episode-1' }] }
        },
        play(flag, id) { return Promise.resolve({ url: 'https://cdn.test/' + flag + '/' + id + '.mp4', parse: 0 }) }
      }
    `)
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts) })
    expect(await service.categories(fixture.target)).toEqual([{ id: 'movie', name: '异步电影' }])
    expect((await service.videos(fixture.target, undefined, 1)).items[0]).toMatchObject({ id: 'v1', name: '异步首页' })
    expect((await service.videos(fixture.target, 'movie', 2)).items[0].id).toBe('movie2')
    expect((await service.search(fixture.target, '关键词', 1)).items[0].name).toBe('关键词1')
    expect((await service.detail(fixture.target, 'v1')).playSources[0].episodes).toHaveLength(1)
    expect((await service.play(fixture.target, '主线路', 'episode-1')).url)
      .toBe(new URL('https://cdn.test/主线路/episode-1.mp4').toString())
  })

  it('propagates Promise rejections and enforces result limits after awaiting', async () => {
    const rejected = target(`globalThis.spider = { home() {
      return Promise.reject(new Error('sanitized async failure'))
    } }`)
    await expect(new JSSpiderService({ httpClient: fixtureClient(rejected.scripts) }).categories(rejected.target))
      .rejects.toThrow('sanitized async failure')

    const oversized = target(`globalThis.spider = { home() {
      return Promise.resolve('x'.repeat(128))
    } }`)
    await expect(new JSSpiderService({
      httpClient: fixtureClient(oversized.scripts), limits: { maxResultBytes: 32 }
    }).invoke(oversized.target, 'home', [])).rejects.toThrow('返回值超过大小限制')
  })

  it('loads ES modules with dependencies and drpy2-style init extension text', async () => {
    const fixture = target(`
      import { label } from './dependency.js'
      const api = {
        init(ext) { globalThis.initialized = ext },
        home() {
          const result = req('https://fixture.test/data', { headers: { Accept: 'application/json' } })
          return { class: [{ type_id: result.status, type_name: label + globalThis.initialized }] }
        }
      }
      export default api
    `, 'var rule = { host: "https://fixture.test" }')
    fixture.scripts['https://fixture.test/dependency.js'] = 'export const label = "module:"'
    const requests: HttpRequestInit[] = []
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts, requests) })
    await expect(service.categories(fixture.target)).resolves.toEqual([
      { id: '200', name: 'module:var rule = { host: "https://fixture.test" }' }
    ])
    expect(requests.map((item) => item.url)).toEqual([
      'https://fixture.test/rule.js',
      'https://fixture.test/dependency.js',
      'https://fixture.test/data'
    ])
  })

  it('provides the TVBox joinUrl host helper used by drpy2', async () => {
    const fixture = target(`
      globalThis.spider = { home() {
        return { class: [
          { type_id: joinUrl('https://fixture.test/movies/index.html', '../detail'), type_name: 'relative' },
          { type_id: joinUrl('https://fixture.test/movies/', '/search'), type_name: 'root' },
          { type_id: joinUrl('https://fixture.test', 'https://other.test/video'), type_name: 'absolute' }
        ] } }
      }
    `)
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts) })
    await expect(service.categories(fixture.target)).resolves.toEqual([
      { id: 'https://fixture.test/detail', name: 'relative' },
      { id: 'https://fixture.test/search', name: 'root' },
      { id: 'https://other.test/video', name: 'absolute' }
    ])
  })

  it('provides only ephemeral per-operation TVBox local storage', async () => {
    const fixture = target(`
      globalThis.spider = { home() {
        const before = local.get('rule', 'key') || 'empty';
        local.set('rule', 'key', 'temporary');
        const during = local.get('rule', 'key');
        local.delete('rule', 'key');
        return { class: [{ type_id: before, type_name: during + ':' + (local.get('rule', 'key') || 'empty') }] }
      } }
    `)
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts) })
    await expect(service.categories(fixture.target)).resolves.toEqual([
      { id: 'empty', name: 'temporary:empty' }
    ])
    await expect(service.categories(fixture.target)).resolves.toEqual([
      { id: 'empty', name: 'temporary:empty' }
    ])
  })

  it('bridges common HTTP wrappers, string helpers and bounded timers', async () => {
    const fixture = target(`
      globalThis.spider = { home() {
        let callbackRan = false;
        setTimeout(() => { callbackRan = true }, 0);
        const result = http.post('https://fixture.test/data', { data: { query: 'safe' } }).json();
        return { class: [{ type_id: '/movies/'.rstrip('/'), type_name: String(result.ok && callbackRan) }] };
      } }
    `)
    const requests: HttpRequestInit[] = []
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts, requests) })
    await expect(service.categories(fixture.target)).resolves.toEqual([{ id: '/movies', name: 'true' }])
    expect(requests[1]).toMatchObject({ method: 'POST', body: '{"query":"safe"}' })
    expect(requests[1].headers).toMatchObject({ 'Content-Type': 'application/json' })
  })

  it('provides drpy2 CSS helpers through its declared Cheerio dependency', async () => {
    const fixture = target(`
      const defaultParser = {};
      function pdfh2() {}
      export default { search() {
        const html = '<ul><li><a href="/one">One</a></li><li><a href="/two">Two</a></li></ul>';
        const rows = pdfa(html, 'li');
        return { list: rows.map((row) => ({
          vod_id: pd(row, 'a&&href', 'https://fixture.test/root/'),
          vod_name: pdfh(row, 'a&&Text')
        })) };
      } }
    `)
    fixture.target.configURL = 'https://fixture.test/config.json'
    const requests: HttpRequestInit[] = []
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts, requests) })
    const page = await service.search(fixture.target, 'ignored', 1)
    expect(page.items).toEqual([
      { id: 'https://fixture.test/one', name: 'One' },
      { id: 'https://fixture.test/two', name: 'Two' }
    ])
    expect(requests.map((request) => request.url)).toEqual(['https://fixture.test/rule.js'])
  })

  it('provides pinned local CryptoJS with its canonical global compatibility', async () => {
    const fixture = target(`
      import CryptoJS from 'assets://js/lib/crypto-js.js'
      export default { home() {
        const encrypted = CryptoJS.AES.encrypt('hello', 'passphrase')
        const clear = CryptoJS.AES.decrypt(encrypted, 'passphrase').toString(CryptoJS.enc.Utf8)
        return { class: [{
          type_id: CryptoJS.MD5('abc').toString(),
          type_name: String(globalThis.CryptoJS === CryptoJS) + ':' + clear
        }] }
      } }
    `)
    const requests: HttpRequestInit[] = []
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts, requests) })
    await expect(service.categories(fixture.target)).resolves.toEqual([
      { id: '900150983cd24fb0d6963f7d28e17f72', name: 'true:hello' }
    ])
    expect(requests.map((request) => request.url)).toEqual(['https://fixture.test/rule.js'])
  })

  it('provides the drpy2 helpers of the builtin cheerio module: default import, jp and jinja2', async () => {
    // drpy2.min.js does `import cheerio from ...`, then calls cheerio.jp for JSON APIs
    // and cheerio.jinja2 for filter URLs. It runs jinja2 on every rule during init.
    const fixture = target(`
      import cheerio from 'assets://js/lib/cheerio.min.js'
      export default { home() {
        cheerio.jp = (selector, value) => (selector === '$.name' ? value.name : undefined)
        const $ = cheerio.load('<p>first</p>')
        return { class: [{
          type_id: $('p').text(),
          type_name: String(cheerio.jp('$.name', { name: 'extended' }) === 'extended')
        }] }
      } }
    `)
    const helpers = target(`
      import cheerio from 'assets://js/lib/cheerio.min.js'
      export default { home() {
        const names = cheerio.jp('$.list[*].name', { list: [{ name: 'a' }, { name: 'b' }] })
        const url = cheerio.jinja2('/show/{{fl.cateId}}-{{fl.by or "time"}}', { fl: { cateId: 7 } })
        const plain = cheerio.jinja2('/vodtype/1.html', { rule: {} })
        const $ = cheerio.load('<p class="t">first</p>')
        return { class: [{
          type_id: $('.t').text(),
          type_name: [names.join(','), url, plain].join(' ')
        }] }
      } }
    `)
    const requests: HttpRequestInit[] = []
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts, requests) })
    await expect(service.categories(fixture.target)).resolves.toEqual([{ id: 'first', name: 'true' }])
    const helperRequests: HttpRequestInit[] = []
    const helperService = new JSSpiderService({ httpClient: fixtureClient(helpers.scripts, helperRequests) })
    await expect(helperService.categories(helpers.target)).resolves.toEqual([{ id: 'first', name: 'a,b /show/7-time /vodtype/1.html' }])
    expect(requests.map((request) => request.url)).toEqual(['https://fixture.test/rule.js'])
    expect(helperRequests.map((request) => request.url)).toEqual(['https://fixture.test/rule.js'])
  })

  it('rejects unknown builtin assets without resolving them against the configuration host', async () => {
    const fixture = target("import 'assets://js/lib/unknown.js'; export default { home() { return {} } }")
    fixture.target.configURL = 'https://fixture.test/config.json'
    const requests: HttpRequestInit[] = []
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts, requests) })
    await expect(service.categories(fixture.target)).rejects.toThrow('Spider 内置资产不存在')
    expect(requests.map((request) => request.url)).toEqual(['https://fixture.test/rule.js'])
  })

  it('does not replace an ordinary missing remote dependency with a builtin asset', async () => {
    const fixture = target("import 'https://fixture.test/missing.js'; export default { home() { return {} } }")
    const requests: HttpRequestInit[] = []
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts, requests) })
    await expect(service.categories(fixture.target)).rejects.toThrow('HTTP 404')
    expect(requests.map((request) => request.url)).toEqual([
      'https://fixture.test/rule.js',
      'https://fixture.test/missing.js'
    ])
  })

  it('uses the Box/FongMi parse flow for web playback and playUrl prefixes', async () => {
    const sniffing = target(`globalThis.spider = { play() {
      return { url: 'https://media.test/watch', playUrl: 'https://parser.test/?url=', parse: 1,
        header: { Referer: 'https://media.test/', 'User-Agent': 'Fixture UA' } }
    } }`)
    const sniffer = vi.fn(async () => ({
      url: 'https://cdn.test/video/tos/fixture',
      format: { kind: 'mp4' as const },
      headers: { Referer: 'https://media.test/', 'User-Agent': 'Fixture UA' }
    }))
    const service = new JSSpiderService({ httpClient: fixtureClient(sniffing.scripts), sniffer })
    await expect(service.play(sniffing.target, 'f', 'e')).resolves.toEqual({
      url: 'https://cdn.test/video/tos/fixture',
      format: { kind: 'mp4' },
      headers: { Referer: 'https://media.test/', 'User-Agent': 'Fixture UA' }
    })
    expect(sniffer).toHaveBeenCalledWith({
      url: 'https://parser.test/?url=https://media.test/watch',
      headers: { Referer: 'https://media.test/', 'User-Agent': 'Fixture UA' }
    })
  })

  it('uses playUrl as a direct playback prefix when parse and jx are zero', async () => {
    const direct = target(`globalThis.spider = { play() {
      return { url: 'video.mp4', playUrl: 'https://cdn.test/media/', parse: 0, jx: 0 }
    } }`)
    const sniffer = vi.fn()
    const service = new JSSpiderService({ httpClient: fixtureClient(direct.scripts), sniffer })
    await expect(service.play(direct.target, 'f', 'e')).resolves.toEqual({
      url: 'https://cdn.test/media/video.mp4',
      format: { kind: 'mp4' },
      headers: {}
    })
    expect(sniffer).not.toHaveBeenCalled()
  })

  it('rejects web playback without an isolated sniffer and malformed results', async () => {
    const sniffing = target('globalThis.spider = { play() { return { url: "https://cdn.test/a.mp4", parse: 1 } } }')
    await expect(new JSSpiderService({ httpClient: fixtureClient(sniffing.scripts) }).play(sniffing.target, 'f', 'e'))
      .rejects.toThrow('隔离网页解析器')
    const malformed = target('globalThis.spider = { detail() { return {} } }')
    await expect(new JSSpiderService({ httpClient: fixtureClient(malformed.scripts) }).detail(malformed.target, 'missing'))
      .rejects.toThrow()
  })
})

describe('JSSpiderService sandbox boundaries', () => {
  it('does not expose Node, process, filesystem or shell globals', async () => {
    const fixture = target(`
      globalThis.spider = { home() { return {
        process: typeof process, require: typeof require, module: typeof module,
        buffer: typeof Buffer, deno: typeof Deno, ipc: typeof ipcRenderer
      } } }
    `)
    const raw = await new JSSpiderService({ httpClient: fixtureClient(fixture.scripts) }).invoke(fixture.target, 'home', [])
    expect(JSON.parse(raw)).toEqual({ process: 'undefined', require: 'undefined', module: 'undefined', buffer: 'undefined', deno: 'undefined', ipc: 'undefined' })
  })

  it('stops an infinite loop at the operation deadline', async () => {
    const fixture = target('globalThis.spider = { home() { while (true) {} } }')
    const service = new JSSpiderService({
      httpClient: fixtureClient(fixture.scripts),
      limits: { operationTimeoutMs: 80 }
    })
    await expect(service.invoke(fixture.target, 'home', [])).rejects.toThrow()
  }, 5_000)

  it('stops an indefinitely pending Promise at the operation deadline', async () => {
    const fixture = target('globalThis.spider = { home() { return new Promise(() => {}) } }')
    const service = new JSSpiderService({
      httpClient: fixtureClient(fixture.scripts),
      limits: { operationTimeoutMs: 80 }
    })
    await expect(service.invoke(fixture.target, 'home', [])).rejects.toThrow('执行超时')
  }, 5_000)

  it('cancels an indefinitely pending Promise without waiting for the deadline', async () => {
    const fixture = target('globalThis.spider = { home() { return new Promise(() => {}) } }')
    const controller = new AbortController()
    const service = new JSSpiderService({
      httpClient: fixtureClient(fixture.scripts),
      limits: { operationTimeoutMs: 5_000 }
    })
    const pending = service.invoke(fixture.target, 'home', [], controller.signal)
    setTimeout(() => controller.abort(), 40)
    await expect(pending).rejects.toThrow('操作已取消')
  }, 5_000)

  it('enforces the QuickJS memory limit', async () => {
    const fixture = target(`globalThis.spider = { home() {
      let value = 'x'
      for (let index = 0; index < 30; index += 1) value = (value + value).split('').join('')
      return value.length
    } }`)
    const service = new JSSpiderService({
      httpClient: fixtureClient(fixture.scripts),
      limits: { memoryBytes: 8 * 1024 * 1024, operationTimeoutMs: 2_000 }
    })
    await expect(service.invoke(fixture.target, 'home', [])).rejects.toThrow()

    const buffers = target(`globalThis.spider = { home() {
      const chunks = []
      for (let index = 0; index < 1024; index += 1) chunks.push(new ArrayBuffer(1024 * 1024))
      return chunks.length
    } }`)
    const bufferService = new JSSpiderService({
      httpClient: fixtureClient(buffers.scripts),
      limits: { memoryBytes: 8 * 1024 * 1024, operationTimeoutMs: 2_000 }
    })
    await expect(bufferService.invoke(buffers.target, 'home', [])).rejects.toThrow()
  }, 5_000)

  it('enforces guest request count and aggregate response caps', async () => {
    const countFixture = target(`globalThis.spider = { home() {
      req('https://fixture.test/data'); req('https://fixture.test/data'); req('https://fixture.test/data'); return {}
    } }`)
    await expect(new JSSpiderService({
      httpClient: fixtureClient(countFixture.scripts), limits: { maxRequests: 2 }
    }).invoke(countFixture.target, 'home', [])).rejects.toThrow('网络请求数超过限制')

    const sizeFixture = target(`globalThis.spider = { home() {
      req('https://fixture.test/data'); req('https://fixture.test/data'); return {}
    } }`)
    const largeResponse: HttpClient = {
      async send(request) {
        if (sizeFixture.scripts[request.url]) return response(sizeFixture.scripts[request.url], request.url)
        return response('x'.repeat(80), request.url)
      }
    }
    await expect(new JSSpiderService({
      httpClient: largeResponse, limits: { maxResponseBytes: 100, maxTotalResponseBytes: 120 }
    }).invoke(sizeFixture.target, 'home', [])).rejects.toThrow('网络响应超过大小限制')
  })

  it('allows only GET/POST and strips Set-Cookie from the guest response', async () => {
    const fixture = target(`globalThis.spider = { home() {
      const result = req('https://fixture.test/data')
      return { cookie: result.headers['set-cookie'], method: req('https://fixture.test/data', { method: 'DELETE' }) }
    } }`)
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture.scripts) })
    await expect(service.invoke(fixture.target, 'home', [])).rejects.toThrow('仅允许 GET/POST')

    const headersFixture = target(`globalThis.spider = { home() {
      const result = req('https://fixture.test/data'); return result.headers
    } }`)
    const raw = await new JSSpiderService({ httpClient: fixtureClient(headersFixture.scripts) }).invoke(headersFixture.target, 'home', [])
    expect(JSON.parse(raw)['set-cookie']).toBeUndefined()
  })

  it('rejects local scripts outside the imported configuration directory', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'macbox-spider-root-'))
    temporaryDirectories.push(root)
    const configDirectory = path.join(root, 'config')
    const outsideDirectory = path.join(root, 'outside')
    await mkdir(configDirectory)
    await mkdir(outsideDirectory)
    const configPath = path.join(configDirectory, 'config.json')
    const outsideScript = path.join(outsideDirectory, 'rule.js')
    await writeFile(configPath, '{}')
    await writeFile(outsideScript, 'globalThis.spider = { home() { return {} } }')
    const service = new JSSpiderService({ httpClient: fixtureClient({}) })
    await expect(service.invoke({
      siteId: 'local', name: 'Local', api: pathToFileURL(outsideScript).toString(), configPath
    }, 'home', [])).rejects.toThrow('越出所属配置目录')
  })
})

describe('HTTP streaming limit', () => {
  it('stops a chunked response before arrayBuffer can allocate beyond the cap', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(8))
      },
      cancel() { cancelled = true }
    })
    const fetchImpl = async () => new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' }
    })
    const client = createFetchHttpClient({ maxBytes: 16, fetchImpl: fetchImpl as typeof fetch })
    await expect(client.send({ url: 'https://fixture.test/large' })).rejects.toThrow('响应内容过大')
    expect(cancelled).toBe(true)
  })
})
