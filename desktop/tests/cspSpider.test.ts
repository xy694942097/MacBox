import * as fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HttpClient, HttpRequestInit, HttpResponse } from '../src/core'
import { createPinnedSpiderHttpClient, createPinnedSpiderLookup, resolvePublicSpiderAddresses } from '../src/main/spiderNetwork'
import {
  CspSpiderService,
  CSP_HELPER_MAX_HEAP,
  isExtReference,
  parseCspJarDescriptor,
  validateCspAPI,
  type CspHelperCommandContext,
  type CspSpiderTarget
} from '../src/main/cspSpider'

const tempDirs: string[] = []
const fixtureHelper = path.resolve(__dirname, 'fixtures/csp-helper-fixture.mjs')
const dexFixture = process.env.MACBOX_CSP_FIXTURE_JAR || path.resolve(__dirname, '../csp-helper/target/csp-fixture.jar')

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

async function fixtureTarget(ext = ''): Promise<CspSpiderTarget> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-csp-test-'))
  tempDirs.push(dir)
  await fs.writeFile(path.join(dir, 'fixture.jar'), Buffer.from('owned fixture'))
  return {
    siteId: 'fixture-site',
    name: 'CSP fixture',
    api: 'csp_Fixture',
    jar: './fixture.jar',
    ext,
    configPath: path.join(dir, 'config.json')
  }
}

function fixtureCommand(context: CspHelperCommandContext) {
  return {
    executable: process.execPath,
    args: [fixtureHelper],
    env: { HOME: context.tempDir, TMPDIR: context.tempDir }
  }
}

describe('CspSpiderService', () => {
  it('validates the class entry and legacy jar descriptor', () => {
    expect(validateCspAPI('csp_Fixture')).toBe('Fixture')
    expect(() => validateCspAPI('./fixture.js')).toThrow('csp_ClassName')
    expect(() => validateCspAPI('csp_../Bad')).toThrow('csp_ClassName')
    expect(parseCspJarDescriptor('./fixture.jar;md5;0123456789abcdef0123456789ABCDEF')).toEqual({
      reference: './fixture.jar',
      md5: '0123456789abcdef0123456789abcdef'
    })
    expect(() => parseCspJarDescriptor('./fixture.jar;md5;bad')).toThrow('MD5')
  })

  it('treats ext as a config reference only when it names a path or URL', () => {
    expect(isExtReference('./libs/c/热播之家.json')).toBe(true)
    expect(isExtReference('../config.txt')).toBe(true)
    expect(isExtReference('https://example.com/site.json')).toBe(true)
    expect(isExtReference('assets://libs/site.json')).toBe(true)
    expect(isExtReference('movie.yaml')).toBe(true)
    expect(isExtReference('cid=1&type_name=电影')).toBe(false)
    expect(isExtReference('')).toBe(false)
    expect(isExtReference('/tmp/must-survive.txt')).toBe(false)
  })

  it('runs the complete Spider model in a separate child process', async () => {
    const target = await fixtureTarget()
    const service = new CspSpiderService({ command: fixtureCommand })
    expect(await service.categories(target)).toEqual([{ id: 'movie', name: '电影' }])
    expect((await service.videos(target, undefined, 1)).items[0].name).toBe('独立进程 Fixture')
    expect((await service.videos(target, 'movie', 2)).items[0].id).toBe('fixture-1')
    expect((await service.search(target, '测试', 1)).items[0].name).toBe('搜索:测试')
    const detail = await service.detail(target, 'fixture-1')
    expect(detail.summary.name).toBe('独立进程 Fixture')
    expect(detail.playSources[0].episodes[0].rawURL).toBe('https://media.example.com/index.m3u8')
    const playback = await service.play(target, 'fixture', detail.playSources[0].episodes[0].rawURL)
    expect(playback.url).toBe('https://media.example.com/index.m3u8')
    expect(playback.format.kind).toBe('m3u8')
  })

  it('brokers HTTP through the injected bounded host client', async () => {
    const requests: string[] = []
    const httpClient: HttpClient = {
      send: async (request) => {
        requests.push(request.url)
        return { status: 200, headers: {}, body: new TextEncoder().encode('宿主网络分类') }
      }
    }
    const service = new CspSpiderService({ command: fixtureCommand, httpClient })
    expect(await service.categories(await fixtureTarget('network'))).toEqual([{ id: 'movie', name: '宿主网络分类' }])
    expect(requests).toEqual(['https://example.com/category.txt'])
  })

  it('rewrites POST to GET and drops the body after a redirect', async () => {
    const requests: Array<{ method: string; url: string; body?: HttpRequestInit['body']; headers: Record<string, string> }> = []
    const httpClient: HttpClient = {
      send: async (request): Promise<HttpResponse> => {
        requests.push({ method: request.method ?? 'GET', url: request.url, body: request.body, headers: request.headers ?? {} })
        if (requests.length === 1) return { status: 303, headers: { Location: '/final' }, body: new Uint8Array() }
        return { status: 200, headers: {}, body: new TextEncoder().encode('重定向分类') }
      }
    }
    const service = new CspSpiderService({ command: fixtureCommand, httpClient })
    expect(await service.categories(await fixtureTarget('redirect-post'))).toEqual([{ id: 'movie', name: '重定向分类' }])
    expect(requests.map((request) => request.method)).toEqual(['POST', 'GET'])
    expect(requests[0].body).toBe('fixture-body')
    expect(requests[1].body).toBeUndefined()
    expect(requests[1].headers['Content-Type']).toBeUndefined()
  })

  it('rejects private-network callbacks in the host bridge', async () => {
    const httpClient: HttpClient = {
      send: async () => { throw new Error('private network must not reach transport') }
    }
    const service = new CspSpiderService({ command: fixtureCommand, httpClient })
    await expect(service.categories(await fixtureTarget('private-network'))).rejects.toThrow('不得指向本机')
  })

  it('terminates a hung helper at the operation deadline', async () => {
    const service = new CspSpiderService({ command: fixtureCommand, limits: { operationTimeoutMs: 150 } })
    await expect(service.categories(await fixtureTarget('hang'))).rejects.toThrow('执行超时')
  })

  it('checks a declared jar MD5 before starting the helper', async () => {
    const target = await fixtureTarget()
    target.jar = './fixture.jar;md5;00000000000000000000000000000000'
    const service = new CspSpiderService({ command: fixtureCommand })
    await expect(service.categories(target)).rejects.toThrow('MD5 不一致')
  })

  it('keeps the helper heap cap high enough for DEX conversion', () => {
    // Regression: -Xmx128m overflowed on common CatVod jars (OOM during dex2jar
    // plus ASM stack-map recomputation). The cap is a resource bound, not a
    // security boundary, and must not be silently lowered back.
    expect(CSP_HELPER_MAX_HEAP).toBe('256m')
  })

  it('allows episode pagination beyond the old 16-request bridge cap', async () => {
    // Regression: a single 800-episode show pages 50 episodes per request across
    // every play source and needs far more than 16 bridge requests; the old cap
    // made detailContent return empty. Default limits must permit this.
    const requests: string[] = []
    const httpClient: HttpClient = {
      send: async (request) => {
        requests.push(request.url)
        return { status: 200, headers: {}, body: new TextEncoder().encode('page') }
      }
    }
    const service = new CspSpiderService({ command: fixtureCommand, httpClient })
    expect(await service.categories(await fixtureTarget('many-requests'))).toEqual([{ id: 'movie', name: 'many-requests-complete' }])
    expect(requests.length).toBe(20)
  })

  it('rejects DNS results containing private addresses before opening a socket', async () => {
    const lookup = async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]
    await expect(resolvePublicSpiderAddresses('rebind.test', lookup)).rejects.toThrow('私网')
    const client = createPinnedSpiderHttpClient({ maxBytes: 1024, lookup })
    await expect(client.send({ url: 'http://rebind.test/private', redirect: 'manual' })).rejects.toThrow('私网')
  })

  it('pins socket DNS callbacks to the validated answer without another resolver call', async () => {
    let resolverCalls = 0
    const addresses = await resolvePublicSpiderAddresses('public.test', async () => {
      resolverCalls += 1
      return [{ address: '8.8.8.8', family: 4 }]
    })
    expect(resolverCalls).toBe(1)
    expect(addresses).toEqual([{ address: '8.8.8.8', family: 4 }])

    const pinned = createPinnedSpiderLookup(addresses)
    const socketAddresses = await new Promise<unknown>((resolve, reject) => {
      pinned('rebound.test', { all: true }, (error, result) => {
        if (error) reject(error)
        else resolve(result)
      })
    })
    expect(socketAddresses).toEqual(addresses)
    expect(resolverCalls).toBe(1)
  })
})

describe.skipIf(!existsSync(dexFixture))('real repository-owned DEX fixture', () => {
  async function realTarget(ext = ''): Promise<CspSpiderTarget> {
    const target = await fixtureTarget(ext)
    await fs.copyFile(dexFixture, path.join(path.dirname(target.configPath!), 'fixture.jar'))
    return target
  }

  it('converts DEX and runs categories, videos, search, detail and playback through Java 17', async () => {
    const service = new CspSpiderService()
    const target = await realTarget()
    expect(await service.categories(target)).toEqual([{ id: 'movie', name: '电影' }])
    expect((await service.videos(target, undefined, 1)).items[0].name).toBe('独立进程 Fixture')
    expect((await service.videos(target, 'movie', 2)).items[0].name).toBe('分类:movie:2')
    expect((await service.search(target, '测试', 1)).items[0].name).toBe('搜索:测试:1')
    const detail = await service.detail(target, 'fixture-1')
    expect(detail.summary.name).toBe('独立进程 Fixture')
    const episode = detail.playSources[0].episodes[0]
    expect(episode.rawURL).toBe('https://media.example.com/index.m3u8')
    const playback = await service.play(target, 'fixture', episode.rawURL)
    expect(playback.url).toBe(episode.rawURL)
    expect(playback.format.kind).toBe('m3u8')
  }, 30_000)

  it('repairs only a single-page zero total left by a Spider model', async () => {
    const service = new CspSpiderService()
    const single = await service.search(await realTarget('single-page-total-zero'), '测试', 1)
    expect(single.total).toBe(1)
    const multiple = await service.search(await realTarget('multi-page-total-zero'), '测试', 1)
    expect(multiple.total).toBe(0)
    expect(multiple.pageCount).toBe(2)
  }, 20_000)

  it('uses only the host network bridge for converted code', async () => {
    const requests: string[] = []
    const httpClient: HttpClient = {
      send: async (request) => {
        requests.push(request.url)
        return { status: 200, headers: {}, body: new TextEncoder().encode('真实 DEX 宿主网络') }
      }
    }
    const service = new CspSpiderService({ httpClient })
    expect(await service.categories(await realTarget('network'))).toEqual([{ id: 'movie', name: '真实 DEX 宿主网络' }])
    expect(requests).toEqual(['https://example.com/category.txt'])
  }, 20_000)

  it('computes common stack-map frames from converted multi-class hierarchies', async () => {
    const service = new CspSpiderService()
    expect(await service.categories(await realTarget('multi-class'))).toEqual([{ id: 'movie', name: '多类栈帧' }])
  }, 20_000)

  it('uses the okhttp3 facade through the same host network bridge', async () => {
    const requests: string[] = []
    const httpClient: HttpClient = {
      send: async (request) => {
        requests.push(request.url)
        return { status: 200, headers: {}, body: new TextEncoder().encode('OkHttp 外观宿主网络') }
      }
    }
    const service = new CspSpiderService({ httpClient })
    expect(await service.categories(await realTarget('okhttp-network'))).toEqual([{ id: 'movie', name: 'OkHttp 外观宿主网络' }])
    expect(requests).toEqual(['https://example.com/category.txt'])
  }, 20_000)

  it('runs okhttp3 interceptors for real before the bridge hop', async () => {
    const seenHeaders: Record<string, string>[] = []
    const httpClient: HttpClient = {
      send: async (request) => {
        seenHeaders.push(request.headers ?? {})
        return { status: 200, headers: {}, body: new TextEncoder().encode('拦截器生效') }
      }
    }
    const service = new CspSpiderService({ httpClient })
    expect(await service.categories(await realTarget('okhttp-interceptor'))).toEqual([{ id: 'movie', name: '拦截器生效' }])
    expect(seenHeaders).toHaveLength(1)
    // OkHttp stores header names case-insensitively (lowercased); the bridge keeps that canonical form.
    expect(seenHeaders[0]['x-fixture']).toBe('intercepted')
  }, 20_000)

  it('encodes a real multipart/form-data body with a boundary', async () => {
    const service = new CspSpiderService()
    const categories = await service.categories(await realTarget('okhttp-multipart'))
    expect(categories[0].name).toMatch(/^multipart:multipart\/form-data; boundary=macbox-/)
  }, 20_000)

  it('links an OkHttp builder proxy call without a real socket', async () => {
    // Regression: a spider calling Builder.proxy() hit NoSuchMethodError; the facade
    // accepts the call but the host bridge (not a socket) does the transport.
    const httpClient: HttpClient = {
      send: async (request) => ({ status: 200, headers: {}, body: new TextEncoder().encode(request.url) })
    }
    const service = new CspSpiderService({ httpClient })
    expect(await service.categories(await realTarget('okhttp-proxy'))).toEqual([
      { id: 'movie', name: 'https://example.com/proxy.txt' }
    ])
  }, 20_000)

  it('links android.os.Environment with no real external storage', async () => {
    const service = new CspSpiderService()
    expect(await service.categories(await realTarget('environment'))).toEqual([{ id: 'movie', name: 'removed:external' }])
  }, 20_000)

  it('links WebViewClient defaults and the helper user agent without rendering', async () => {
    const service = new CspSpiderService()
    expect(await service.categories(await realTarget('webview-client'))).toEqual([{ id: 'movie', name: 'webview-client:false' }])
    expect(await service.categories(await realTarget('webview-settings'))).toEqual([
      { id: 'movie', name: 'ua:MacBox/0.3 (Android Spider isolated helper)' }
    ])
  }, 20_000)

  it('fails loudly instead of faking WebView or Dialog UI', async () => {
    const service = new CspSpiderService()
    await expect(service.detail(await realTarget(), 'attack:webview')).rejects.toThrow('Native Android WebView')
    await expect(service.detail(await realTarget(), 'attack:dialog')).rejects.toThrow('Native Android Dialog')
  }, 20_000)

  it('resolves an ext file reference to its content before Spider.init', async () => {
    // Regression: configs put a JSON path in `ext` (e.g. ./libs/c/x.json) and the
    // app must pass the referenced content, not the raw path; passing the path
    // made XBPQ init() do substring(0, -1) on it.
    const target = await realTarget('./fixture-ext.json')
    await fs.writeFile(path.join(path.dirname(target.configPath!), 'fixture-ext.json'), 'echo-me')
    const service = new CspSpiderService()
    expect(await service.categories(target)).toEqual([{ id: 'movie', name: 'ext-resolved' }])
  }, 20_000)

  it('links a Spider calling context.getPackageManager() early', async () => {
    // Regression: several CatVod spiders call getPackageManager() in init/home and
    // crashed with NoSuchMethodError because the Context shim lacked the method.
    const service = new CspSpiderService()
    expect(await service.categories(await realTarget('package-manager-method'))).toEqual([
      { id: 'movie', name: '0:com.macbox.csp.helper' }
    ])
  }, 20_000)

  it('exposes an empty PackageInfo.signatures so signature checks link without fabrication', async () => {
    // Regression: spiders that read PackageInfo.signatures for an anti-tamper check
    // hit NoSuchFieldError. The sandbox returns an empty array, never a fake identity.
    const service = new CspSpiderService()
    expect(await service.categories(await realTarget('package-manager-signature'))).toEqual([
      { id: 'movie', name: 'signatures:0' }
    ])
  }, 20_000)

  it('keeps Android shared preferences in process memory only', async () => {
    const service = new CspSpiderService()
    expect(await service.categories(await realTarget('preferences'))).toEqual([{ id: 'movie', name: '内存首选项' }])
  }, 20_000)

  it('allows only the safe encoding property and links the minimal PackageManager exception', async () => {
    const service = new CspSpiderService()
    expect(await service.categories(await realTarget('safe-property'))).toEqual([{ id: 'movie', name: 'UTF-8' }])
    expect(await service.categories(await realTarget('safe-regex'))).toEqual([{ id: 'movie', name: '.' }])
    expect(await service.categories(await realTarget('safe-lambda'))).toEqual([{ id: 'movie', name: 'lambda-7' }])
    expect(await service.categories(await realTarget('package-manager'))).toEqual([{ id: 'movie', name: 'fixture:cache:files' }])
    await expect(service.detail(await realTarget(), 'attack:property')).rejects.toThrow('PropertyPermission user.home')
  }, 30_000)

  it('allows only an inert helper-local TLS factory while sockets remain denied', async () => {
    const service = new CspSpiderService()
    expect(await service.categories(await realTarget('inert-tls-factory'))).toEqual([{ id: 'movie', name: 'inert-tls' }])
    await expect(service.detail(await realTarget(), 'attack:socket')).rejects.toThrow('capability denied')
  }, 20_000)

  it('allows Gson reflection only on converted models, never host classes', async () => {
    const service = new CspSpiderService()
    expect(await service.categories(await realTarget('gson-own-model'))).toEqual([
      { id: 'movie', name: '{"filters":{},"headers":{},"models":[{"value":"自有模型"}]}' }
    ])
    await expect(service.detail(await realTarget(), 'attack:gson-host')).rejects.toThrow('capability denied')
    await expect(service.detail(await realTarget(), 'attack:gson-arraylist-direct')).rejects.toThrow('capability denied')
    await expect(service.detail(await realTarget(), 'attack:gson-linkedhashmap-direct')).rejects.toThrow('capability denied')
    await expect(service.detail(await realTarget(), 'attack:gson-hashmap-direct')).rejects.toThrow('capability denied')
    await expect(service.detail(await realTarget(), 'attack:gson-proxy-direct')).rejects.toThrow('capability denied')
  }, 20_000)

  it('blocks a converted private-network request before host transport', async () => {
    const httpClient: HttpClient = {
      send: async () => { throw new Error('private network must not reach transport') }
    }
    const service = new CspSpiderService({ httpClient })
    await expect(service.categories(await realTarget('private-network'))).rejects.toThrow('不得指向本机')
  }, 20_000)

  it.each(['file', 'env', 'process', 'socket', 'native', 'property', 'reflection', 'thread'])('denies converted %s access', async (capability) => {
    const service = new CspSpiderService()
    await expect(service.detail(await realTarget(), `attack:${capability}`)).rejects.toThrow('capability denied')
  }, 20_000)

  it('denies privileged EventHandler capabilities even when converted frames are hidden', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-csp-privileged-'))
    tempDirs.push(dir)
    const protectedFile = path.join(dir, 'must-survive.txt')
    await fs.writeFile(protectedFile, 'protected')
    const service = new CspSpiderService()
    await expect(service.detail(await realTarget(protectedFile), 'attack:privileged')).rejects.toThrow('capability denied')
    await expect(fs.readFile(protectedFile, 'utf8')).resolves.toBe('protected')
  }, 20_000)

  it('discards forged protocol output from converted code', async () => {
    const service = new CspSpiderService()
    await expect(service.categories(await realTarget('protocol-stdout'))).resolves.toEqual([{ id: 'movie', name: '电影' }])
  }, 20_000)
})
