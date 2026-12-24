import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HttpRequestInit } from '../src/core'

interface FakeRequest {
  options: { url: string; method: string; headers: Record<string, string>; session: unknown; redirect: string }
  ended: boolean
  body: unknown
  aborted: boolean
  emit: (event: string, ...args: unknown[]) => boolean
}

const state = vi.hoisted(() => ({
  requests: [] as any[],
  sessions: [] as any[],
  responseStarted: [] as Array<(details: { url: string; ip?: string }, callback: (response: unknown) => void) => void>,
  proxyRules: 'DIRECT'
}))

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class FakeClientRequest extends Emitter {
    ended = false
    body: unknown
    aborted = false
    constructor(readonly options: any) {
      super()
    }

    end(body?: unknown): void {
      this.ended = true
      this.body = body
    }

    abort(): void {
      this.aborted = true
      this.emit('abort')
    }
  }
  return {
    net: {
      request: (options: unknown) => {
        const request = new FakeClientRequest(options)
        state.requests.push(request)
        return request
      }
    },
    session: {
      fromPartition: (partition: string, options: unknown) => {
        const ses = {
          partition,
          options,
          proxy: undefined as unknown,
          setProxy: async (config: unknown) => { ses.proxy = config },
          closeAllConnections: vi.fn(async () => {}),
          resolveProxy: async () => state.proxyRules,
          webRequest: {
            onHeadersReceived: (_filter: unknown, listener: any) => { state.responseStarted.push(listener) }
          }
        }
        state.sessions.push(ses)
        return ses
      }
    }
  }
})

const publicLookup = async () => [{ address: '8.8.8.8', family: 4 }]

class FakeIncoming extends EventEmitter {
  statusMessage = 'OK'
  constructor(readonly statusCode: number, readonly headers: Record<string, string | string[]>) {
    super()
  }
}

async function client(maxBytes = 1024, lookup = publicLookup) {
  const { createSpiderNetHttpClient } = await import('../src/main/spiderNetClient')
  return createSpiderNetHttpClient({ maxBytes, lookup })
}

async function started(request: HttpRequestInit, maxBytes?: number, lookup?: typeof publicLookup) {
  const pending = (await client(maxBytes, lookup)).send(request)
  // A rejection before any request (for example a refused address) must not hide here.
  pending.catch(() => undefined)
  await vi.waitFor(() => expect(state.requests).toHaveLength(1))
  return { pending, request: state.requests[0] as FakeRequest }
}

function respond(request: FakeRequest, options: { status?: number; headers?: Record<string, string | string[]>; body?: string } = {}): void {
  const incoming = new FakeIncoming(options.status ?? 200, options.headers ?? {})
  request.emit('response', incoming)
  incoming.emit('data', Buffer.from(options.body ?? 'ok'))
  incoming.emit('end')
}

const PROXY_VARIABLES = ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'no_proxy', 'NO_PROXY']

/** Run with exactly these proxy variables, whatever the developer's shell exports. */
async function withProxyEnv(variables: Record<string, string>, run: () => Promise<void>): Promise<void> {
  const previous = PROXY_VARIABLES.map((name) => [name, process.env[name]] as const)
  for (const name of PROXY_VARIABLES) delete process.env[name]
  Object.assign(process.env, variables)
  try {
    await run()
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

beforeEach(() => {
  vi.resetModules()
  state.requests.length = 0
  state.sessions.length = 0
  state.responseStarted.length = 0
  state.proxyRules = 'DIRECT'
})

describe('Spider HTTP client on the Chromium network stack', () => {
  it('sends the request through Chromium and returns its response', async () => {
    const { pending, request } = await started({
      url: 'https://public.test/a?b=1',
      method: 'POST',
      body: 'x=1',
      headers: { 'X-Test': 'one', Connection: 'keep-alive' },
      redirect: 'manual'
    })
    expect(request.options).toMatchObject({
      url: 'https://public.test/a?b=1',
      method: 'POST',
      redirect: 'manual',
      credentials: 'omit',
      useSessionCookies: false
    })
    expect(request.options.headers).toEqual({ 'X-Test': 'one', 'User-Agent': 'MacBox/0.3 (Spider restricted network)', Accept: '*/*' })
    expect(request.body).toBe('x=1')
    respond(request, { headers: { 'Content-Type': 'text/html', 'Set-Cookie': ['a=1', 'b=2'] } })
    const response = await pending
    expect(response.status).toBe(200)
    expect(response.headers).toEqual({ 'content-type': 'text/html', 'set-cookie': 'a=1\nb=2' })
    expect(Buffer.from(response.body).toString('utf8')).toBe('ok')
    expect(response.finalUrl).toBe('https://public.test/a?b=1')
    expect(state.sessions[0].partition).toBe('macbox-spider')
  })

  it('drops the encoding headers of a body Chromium already decoded', async () => {
    const decoded = await started({ url: 'https://public.test/page', redirect: 'manual' })
    respond(decoded.request, { headers: { 'Content-Encoding': 'br', 'Content-Length': '4096', 'Content-Type': 'text/html' } })
    expect((await decoded.pending).headers).toEqual({ 'content-type': 'text/html' })

    state.requests.length = 0
    const partial = await started({ url: 'https://public.test/part', redirect: 'manual' })
    respond(partial.request, { status: 206, headers: { 'Content-Encoding': 'gzip', 'Content-Range': 'bytes 0-9/100' } })
    expect((await partial.pending).headers).toEqual({ 'content-encoding': 'gzip', 'content-range': 'bytes 0-9/100' })
  })

  it('refuses redirects it would have to validate itself', async () => {
    await expect((await client()).send({ url: 'https://public.test/', redirect: 'follow' })).rejects.toThrow('逐跳校验')
    expect(state.requests).toHaveLength(0)
  })

  it('refuses a forbidden target before it opens a session', async () => {
    const lookup = async () => [{ address: '127.0.0.1', family: 4 }]
    await expect((await client(1024, lookup)).send({ url: 'https://rebind.test/', redirect: 'manual' })).rejects.toThrow('私网')
    expect(state.sessions).toHaveLength(0)
    expect(state.requests).toHaveLength(0)
  })

  it('stops a response larger than the limit', async () => {
    const declared = await started({ url: 'https://public.test/big', redirect: 'manual' }, 16)
    declared.request.emit('response', new FakeIncoming(200, { 'content-length': '4096' }))
    await expect(declared.pending).rejects.toThrow('响应内容过大')
    expect(declared.request.aborted).toBe(true)

    state.requests.length = 0
    const streamed = await started({ url: 'https://public.test/big', redirect: 'manual' }, 16)
    const incoming = new FakeIncoming(200, {})
    streamed.request.emit('response', incoming)
    incoming.emit('data', Buffer.alloc(32))
    await expect(streamed.pending).rejects.toThrow('响应内容过大')
  })

  it('aborts on the timeout and on the caller signal', async () => {
    const timedOut = await started({ url: 'https://public.test/slow', redirect: 'manual', timeoutMs: 20 })
    await expect(timedOut.pending).rejects.toThrow('已取消或超时')
    expect(timedOut.request.aborted).toBe(true)

    state.requests.length = 0
    const controller = new AbortController()
    const cancelled = await started({ url: 'https://public.test/slow', redirect: 'manual', signal: controller.signal })
    controller.abort()
    await expect(cancelled.pending).rejects.toThrow('已取消或超时')
  })

  it('reports a Chromium network error and an interrupted response', async () => {
    const failed = await started({ url: 'https://public.test/', redirect: 'manual' })
    failed.request.emit('error', new Error('net::ERR_CONNECTION_RESET'))
    await expect(failed.pending).rejects.toThrow('net::ERR_CONNECTION_RESET')

    state.requests.length = 0
    const interrupted = await started({ url: 'https://public.test/', redirect: 'manual' })
    const incoming = new FakeIncoming(200, {})
    interrupted.request.emit('response', incoming)
    incoming.emit('aborted')
    await expect(interrupted.pending).rejects.toThrow('连接已中断')
  })

  it('applies the process proxy variables to its session', async () => {
    await withProxyEnv({ https_proxy: 'http://127.0.0.1:7897', no_proxy: 'localhost,.sankuai.com' }, async () => {
      const proxied = await started({ url: 'https://public.test/', redirect: 'manual' })
      expect(state.sessions[0].proxy).toEqual({
        mode: 'fixed_servers',
        proxyRules: 'https=127.0.0.1:7897',
        proxyBypassRules: 'localhost,.sankuai.com'
      })
      respond(proxied.request)
      await proxied.pending
    })
  })

  it('leaves the session on the system proxy when no variables are set', async () => {
    await withProxyEnv({}, async () => {
      const direct = await started({ url: 'https://public.test/', redirect: 'manual' })
      expect(state.sessions[0].proxy).toBeUndefined()
      respond(direct.request)
      await direct.pending
    })
  })

  it('cancels a direct connection that lands on a forbidden address', async () => {
    const { pending, request } = await started({ url: 'https://public.test/', redirect: 'manual' })
    const decision = await new Promise<unknown>((resolve) => {
      state.responseStarted[0]({ url: 'https://public.test/', ip: '127.0.0.1' }, resolve)
    })
    expect(decision).toEqual({ cancel: true })
    request.emit('error', new Error('net::ERR_BLOCKED_BY_CLIENT'))
    await expect(pending).rejects.toThrow('不得指向本机')
  })

  it('keeps a direct connection on a public address and any proxied connection', async () => {
    const direct = await started({ url: 'https://public.test/', redirect: 'manual' })
    const allowed = await new Promise<unknown>((resolve) => {
      state.responseStarted[0]({ url: 'https://public.test/', ip: '104.26.9.214' }, resolve)
    })
    expect(allowed).toEqual({})
    respond(direct.request)
    await direct.pending

    state.requests.length = 0
    state.proxyRules = 'PROXY 127.0.0.1:7897'
    const proxied = await started({ url: 'https://public.test/', redirect: 'manual' })
    const untouched = await new Promise<unknown>((resolve) => {
      state.responseStarted[0]({ url: 'https://public.test/', ip: '127.0.0.1' }, resolve)
    })
    expect(untouched).toEqual({})
    respond(proxied.request)
    await proxied.pending
  })
})

describe('Spider manual proxy switching', () => {
  it('changes the next request on a live client and resets pooled connections, without changing the environment', async () => {
    await withProxyEnv({ HTTPS_PROXY: 'http://env.test:80', NO_PROXY: '*' }, async () => {
      const { setSpiderProxy } = await import('../src/main/proxyConfig')
      const http = await client()
      async function send() {
        const index = state.requests.length
        const promise = http.send({ url: 'https://public.test/', redirect: 'manual' })
        await vi.waitFor(() => expect(state.requests.length).toBe(index + 1))
        respond(state.requests[index])
        await promise
        return state.requests[index].options.session
      }
      state.proxyRules = 'PROXY 127.0.0.1:7897'
      setSpiderProxy({ mode: 'manual', url: 'http://127.0.0.1:7897' })
      const manual = await send()
      expect(manual.proxy).toEqual({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:7897' })
      expect(await send()).toBe(manual)
      state.proxyRules = 'DIRECT'
      setSpiderProxy({ mode: 'direct' })
      const direct = await send()
      expect(direct.proxy).toEqual({ mode: 'direct' })
      expect(direct.closeAllConnections).toHaveBeenCalledOnce()
      setSpiderProxy({ mode: 'auto' })
      expect((await send()).proxy).toEqual({ mode: 'fixed_servers', proxyRules: 'https=env.test', proxyBypassRules: '*' })
      expect(process.env.HTTPS_PROXY).toBe('http://env.test:80')
    })
  })

  it('refuses direct fallback in manual mode and still validates the target before using the proxy', async () => {
    const { setSpiderProxy } = await import('../src/main/proxyConfig')
    setSpiderProxy({ mode: 'manual', url: 'http://127.0.0.1:7897' })
    const http = await client()
    await expect(http.send({ url: 'http://public.test', redirect: 'manual' })).rejects.toThrow('手动代理未生效')
    state.proxyRules = 'PROXY 127.0.0.1:7897'
    await expect(http.send({ url: 'http://127.0.0.1:1234', redirect: 'manual' })).rejects.toThrow('私网')
    expect(state.requests).toHaveLength(0)
  })

  it('hands redirects back for validation even though Electron subsequently reports cancellation', async () => {
    const result = await started({ url: 'https://public.test/start', redirect: 'manual', headers: { 'Proxy-Authorization': 'blocked' } })
    expect(result.request.options.headers).not.toHaveProperty('Proxy-Authorization')
    result.request.emit('redirect', 302, 'GET', 'https://public.test/end', { location: ['/end'] })
    result.request.emit('error', new Error('Redirect was cancelled'))
    expect(await result.pending).toMatchObject({ status: 302, headers: { location: 'https://public.test/end' } })
    expect(state.requests).toHaveLength(1)
  })

  it('streams range responses and cancels the upstream request on playback revocation', async () => {
    const { setSpiderProxy } = await import('../src/main/proxyConfig')
    const { openProxiedSpiderStream } = await import('../src/main/spiderNetClient')
    setSpiderProxy({ mode: 'manual', url: 'socks5://localhost:1080' })
    state.proxyRules = 'SOCKS5 localhost:1080'
    const controller = new AbortController()
    const pending = openProxiedSpiderStream({
      url: 'https://8.8.8.8/segment.ts', redirect: 'manual', headers: { Range: 'bytes=0-9' }, signal: controller.signal
    })
    await vi.waitFor(() => expect(state.requests).toHaveLength(1))
    const request = state.requests[0]
    expect(request.options.headers.Range).toBe('bytes=0-9')
    expect(request.options.session.proxy).toEqual({ mode: 'fixed_servers', proxyRules: 'socks5://localhost:1080' })
    const incoming = Object.assign(new PassThrough(), { statusCode: 206, headers: { 'content-range': 'bytes 0-9/20' } })
    request.emit('response', incoming)
    const stream = await pending
    expect(stream.headers['content-range']).toBe('bytes 0-9/20')
    const data = new Promise<Buffer>((resolve) => stream.once('data', resolve))
    incoming.write(Buffer.from('first'))
    expect((await data).toString()).toBe('first')
    const failed = new Promise<Error>((resolve) => stream.once('error', resolve))
    controller.abort()
    expect((await failed).message).toMatch(/已取消/)
    expect(request.aborted).toBe(true)
    incoming.destroy()
  })
})
