import { describe, expect, it } from 'vitest'
import {
  CREDENTIAL_KEYS,
  HttpClient,
  HttpRequestInit,
  HttpResponse,
  InMemoryCredentialStore,
  QuarkAuthError,
  QuarkAuthService,
  quarkCredentialCookieNames
} from '../src/core'

function jsonBody(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value))
}

function httpJson(value: unknown, status = 200, headers?: Record<string, string>): HttpResponse {
  const response: HttpResponse = { status, body: jsonBody(value) }
  if (headers) response.headers = headers
  return response
}

function httpText(text: string, status = 200, headers?: Record<string, string>): HttpResponse {
  const response: HttpResponse = { status, body: new TextEncoder().encode(text) }
  if (headers) response.headers = headers
  return response
}

function httpEmpty(status: number, headers?: Record<string, string>): HttpResponse {
  const response: HttpResponse = { status, body: new Uint8Array() }
  if (headers) response.headers = headers
  return response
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

function bodyOf(request: HttpRequestInit): Record<string, unknown> {
  if (typeof request.body !== 'string') return {}
  return JSON.parse(request.body) as Record<string, unknown>
}

describe('Quark official QR login (ported from verified Swift service)', () => {
  const fixedNow = 1_800_000_000_000

  function makeService(
    handler: (request: HttpRequestInit) => HttpResponse | Promise<HttpResponse>,
    store = new InMemoryCredentialStore()
  ) {
    const httpClient = new MockHttpClient(handler)
    const service = new QuarkAuthService({
      httpClient,
      credentialStore: store,
      now: () => fixedNow,
      requestId: () => 'request-1'
    })
    return { httpClient, store, service }
  }

  it('primes quark.cn, creates the real login URL, and parses poll states', async () => {
    let pollCalls = 0
    const { httpClient, service } = makeService((request) => {
      const host = new URL(request.url).host
      if (pathOf(request) === '/' && host === 'pan.quark.cn') {
        return httpText('<html></html>', 200, {
          'set-cookie': 'ctoken=csrf-1; Path=/; Domain=.quark.cn\n_UP_A=up-1; Path=/; Domain=.quark.cn'
        })
      }
      if (pathOf(request) === '/cas/ajax/getTokenForQrcodeLogin') {
        expect(request.url).toContain('client_id=532')
        expect(request.url).toContain('request_id=request-1')
        expect(headerOf(request, 'cookie')).toContain('ctoken=csrf-1')
        expect(request.redirect).toBe('manual')
        return httpJson({ status: 2_000_000, data: { members: { token: 'qr-token-1' } } })
      }
      if (pathOf(request) === '/cas/ajax/getServiceTicketByQrcodeToken') {
        pollCalls += 1
        if (pollCalls === 1) return httpJson({ status: 5_004_001, message: 'waiting' })
        if (pollCalls === 2) {
          return httpJson({ status: 2_000_000, data: { members: { service_ticket: 'ticket-1' } } })
        }
        return httpJson({ status: 5_004_002, message: '二维码已过期' })
      }
      return httpJson({})
    })
    const qr = await service.createQRCode()
    expect(qr.token).toBe('qr-token-1')
    expect(qr.createdAt).toBe(fixedNow)
    expect(qr.loginURL).toBe(
      'https://su.quark.cn/4_eMHBJ?token=qr-token-1&client_id=532&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400'
    )
    await expect(service.pollQRCode(qr.token)).resolves.toEqual({ state: 'waiting' })
    await expect(service.pollQRCode(qr.token)).resolves.toEqual({
      state: 'authorized',
      serviceTicket: 'ticket-1'
    })
    await expect(service.pollQRCode(qr.token)).resolves.toEqual({
      state: 'expired',
      message: '夸克扫码登录失败：二维码已过期'
    })
    expect(httpClient.requests).toHaveLength(5)
  })

  it('captures Set-Cookie across manual redirects and stores only whitelisted auth cookies', async () => {
    const { httpClient, store, service } = makeService((request) => {
      const path = pathOf(request)
      if (path === '/') {
        return httpText('<html></html>', 200, {
          'set-cookie': 'ctoken=csrf-1; Path=/; Domain=.quark.cn'
        })
      }
      if (path === '/cas/ajax/getTokenForQrcodeLogin') {
        return httpJson({ status: 2_000_000, data: { members: { token: 'qr-token-2' } } })
      }
      if (path === '/login/redirect') {
        return httpEmpty(302, {
          location: 'https://pan.quark.cn/account/info?st=ticket-2&lw=scan',
          'set-cookie': '__puus=puus-1; Path=/; Domain=.quark.cn'
        })
      }
      if (path === '/account/info' && request.url.includes('redirected=1')) {
        return httpJson({ success: true }, 200, {
          'set-cookie': '__pus=pus-1; Path=/; Domain=.quark.cn'
        })
      }
      if (path === '/1/clouddrive/file/sort') {
        expect(headerOf(request, 'cookie')).toContain('__puus=puus-1')
        expect(headerOf(request, 'cookie')).toContain('__pus=pus-1')
        return httpJson({ status: 200, code: 0, data: { list: [] } })
      }
      return httpJson({})
    })
    // Re-point account/info exchange at a redirect endpoint by intercepting the
    // first account/info call and returning a redirect to its final URL.
    let firstAccountInfo = true
    const originalSend = httpClient.send.bind(httpClient)
    httpClient.send = async (request: HttpRequestInit): Promise<HttpResponse> => {
      if (
        pathOf(request) === '/account/info' &&
        firstAccountInfo &&
        request.url.startsWith('https://pan.quark.cn/account/info')
      ) {
        firstAccountInfo = false
        httpClient.requests.push(request)
        return httpEmpty(302, {
          location: 'https://pan.quark.cn/account/info?st=ticket-2&lw=scan&redirected=1',
          'set-cookie': '__puus=puus-1; Path=/; Domain=.quark.cn'
        })
      }
      return originalSend(request)
    }
    await service.createQRCode()
    const credentials = await service.exchange('ticket-2')
    expect(quarkCredentialCookieNames(credentials.cookie)).toEqual(['__pus', '__puus'])
    expect(credentials.cookie).toBe('__pus=pus-1; __puus=puus-1')
    expect(credentials.savedAt).toBe(Math.floor(fixedNow / 1000))
    const stored = await store.load(CREDENTIAL_KEYS.quarkSession)
    expect(stored).toBeTruthy()
    expect(JSON.parse(stored ?? '{}')).toMatchObject({
      cookie: '__pus=pus-1; __puus=puus-1',
      savedAt: Math.floor(fixedNow / 1000)
    })
    expect(await service.loadStoredCredentials()).toEqual(credentials)
  })

  it('completes a __pus-only session via the official drive config endpoint', async () => {
    const { store, service } = makeService((request) => {
      const path = pathOf(request)
      if (path === '/') return httpText('ok')
      if (path === '/cas/ajax/getTokenForQrcodeLogin') {
        return httpJson({ status: 2_000_000, data: { members: { token: 'qr-token-3' } } })
      }
      if (path === '/account/info') {
        return httpJson({ success: true }, 200, {
          'set-cookie': '__pus=pus-2; Path=/; Domain=.quark.cn'
        })
      }
      if (path === '/1/clouddrive/config') {
        expect(headerOf(request, 'cookie')).toBe('__pus=pus-2')
        return httpJson({ status: 200, code: 0 }, 200, {
          'set-cookie': '__puus=puus-2; Path=/; Domain=.quark.cn'
        })
      }
      if (path === '/1/clouddrive/file/sort') {
        expect(headerOf(request, 'cookie')).toBe('__pus=pus-2; __puus=puus-2')
        return httpJson({ status: 200, code: 0, data: { list: [] } })
      }
      return httpJson({})
    })
    await service.createQRCode()
    const credentials = await service.exchange('ticket-3')
    expect(credentials.cookie).toBe('__pus=pus-2; __puus=puus-2')
    expect(await store.load(CREDENTIAL_KEYS.quarkSession)).toBeTruthy()
  })

  it('rejects non-quark redirects, validation failures, and redacts secrets from errors', async () => {
    const redirectService = makeService((request) => {
      if (pathOf(request) === '/') return httpText('ok')
      if (pathOf(request) === '/cas/ajax/getTokenForQrcodeLogin') {
        return httpJson({ status: 2_000_000, data: { members: { token: 'secret-token-9' } } })
      }
      if (pathOf(request) === '/account/info') {
        return httpEmpty(302, { location: 'https://evil.example/steal' })
      }
      return httpJson({})
    })
    const qr = await redirectService.service.createQRCode()
    await expect(redirectService.service.exchange('ticket-x')).rejects.toMatchObject({
      kind: 'invalidResponse',
      message: expect.stringContaining('非官方域名')
    })

    const failing = makeService((request) => {
      if (pathOf(request) === '/') return httpText('ok')
      if (pathOf(request) === '/cas/ajax/getTokenForQrcodeLogin') {
        return httpJson({ status: 2_000_000, data: { members: { token: 'secret-token-7' } } })
      }
      if (pathOf(request) === '/cas/ajax/getServiceTicketByQrcodeToken') {
        throw new Error(`network failure token=secret-token-7 cookie=__pus=secret-cookie-value`)
      }
      return httpJson({})
    })
    const login = await failing.service.createQRCode()
    await expect(failing.service.pollQRCode(login.token)).rejects.toBeInstanceOf(QuarkAuthError)
    try {
      await failing.service.pollQRCode(login.token)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      expect(message).not.toContain('secret-token-7')
      expect(message).not.toContain('secret-cookie-value')
      expect(message).toContain('[已隐藏]')
    }

    const invalid = makeService((request) => {
      if (pathOf(request) === '/') return httpText('ok')
      if (pathOf(request) === '/cas/ajax/getTokenForQrcodeLogin') {
        return httpJson({ status: 2_000_000, data: { members: { token: 'qr-token-4' } } })
      }
      if (pathOf(request) === '/account/info') {
        return httpJson({ success: true }, 200, {
          'set-cookie': '__pus=pus-4; Path=/; Domain=.quark.cn\n__puus=puus-4; Path=/; Domain=.quark.cn'
        })
      }
      if (pathOf(request) === '/1/clouddrive/file/sort') {
        return httpJson({ status: 401, code: 31001, message: 'not login' })
      }
      return httpJson({})
    })
    await invalid.service.createQRCode()
    await expect(invalid.service.exchange('ticket-4')).rejects.toMatchObject({
      kind: 'notAuthenticated'
    })
    expect(await invalid.store.load(CREDENTIAL_KEYS.quarkSession)).toBeUndefined()
  })
})
