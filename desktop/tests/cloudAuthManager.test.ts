import { describe, expect, it } from 'vitest'
import {
  HttpClient,
  HttpRequestInit,
  HttpResponse,
  InMemoryCredentialStore
} from '../src/core'
import { CloudAuthManager } from '../src/main/cloudAuth'

function jsonResponse(value: unknown, status = 200, headers?: Record<string, string>): HttpResponse {
  const response: HttpResponse = {
    status,
    body: new TextEncoder().encode(JSON.stringify(value))
  }
  if (headers) response.headers = headers
  return response
}

function textResponse(text: string, headers?: Record<string, string>): HttpResponse {
  const response: HttpResponse = { status: 200, body: new TextEncoder().encode(text) }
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

const fixedNow = 1_800_000_000_000

function pathOf(request: HttpRequestInit): string {
  return new URL(request.url).pathname
}

describe('CloudAuthManager IPC-facing views', () => {
  it('reports Quark logged out and only returns a redacted status view', async () => {
    const httpClient = new MockHttpClient(() => {
      throw new Error('should not send network requests')
    })
    const manager = new CloudAuthManager({
      httpClient,
      credentialStore: new InMemoryCredentialStore(),
      now: () => fixedNow
    })
    const status = await manager.getStatus()
    expect(status.quark).toMatchObject({
      provider: 'quark',
      displayName: '夸克网盘',
      configured: true,
      loggedIn: false
    })
    expect(status.writeOperationsEnabled).toBe(false)
    expect(status.transferConfirmationRequired).toBe(true)
    expect(httpClient.requests).toHaveLength(0)
  })

  it('runs the Quark QR session while returning only transient loginURL and redacted status', async () => {
    const store = new InMemoryCredentialStore()
    const httpClient = new MockHttpClient((request) => {
      const path = pathOf(request)
      if (path === '/') {
        return textResponse('<html></html>', {
          'set-cookie': 'ctoken=ct-1; Path=/; Domain=.quark.cn'
        })
      }
      if (path === '/cas/ajax/getTokenForQrcodeLogin') {
        return jsonResponse({
          status: 2_000_000,
          data: { members: { token: 'qr-token-1' } }
        })
      }
      if (path === '/cas/ajax/getServiceTicketByQrcodeToken') {
        return jsonResponse({
          status: 2_000_000,
          data: { members: { service_ticket: 'ticket-1' } }
        })
      }
      if (path === '/account/info') {
        return jsonResponse({ success: true }, 200, {
          'set-cookie': '__pus=pus-1; Path=/; Domain=.quark.cn\n__puus=puus-1; Path=/; Domain=.quark.cn'
        })
      }
      if (path === '/1/clouddrive/file/sort') {
        return jsonResponse({ status: 200, code: 0, data: { list: [] } })
      }
      return jsonResponse({})
    })
    const manager = new CloudAuthManager({
      httpClient,
      credentialStore: store,
      now: () => fixedNow
    })
    const start = await manager.startQuarkQrLogin()
    expect(start.provider).toBe('quark')
    expect(start.loginURL).toContain('https://su.quark.cn/4_eMHBJ?token=')
    expect(start.expiresInSeconds).toBe(300)
    expect('token' in start).toBe(false)

    const poll = await manager.pollQuarkQrLogin()
    expect(poll).toMatchObject({
      provider: 'quark',
      state: 'authorized',
      savedAt: new Date(fixedNow).toISOString()
    })
    expect(JSON.stringify(poll)).not.toContain('__pus')
    expect(JSON.stringify(poll)).not.toContain('cookie')

    const status = await manager.getStatus()
    expect(status.quark.loggedIn).toBe(true)
    expect(status.quark.savedAt).toBe(new Date(fixedNow).toISOString())
    expect(JSON.stringify(status)).not.toContain('__pus')
    expect(await store.load('quark.session')).toBeTruthy()

    await manager.logoutQuark()
    expect((await manager.getStatus()).quark.loggedIn).toBe(false)
    expect(await store.load('quark.session')).toBeUndefined()
  })
})
