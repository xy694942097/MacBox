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
  it('runs the Quark QR session while returning only transient loginURL and redacted status', async () => {
    const store = new InMemoryCredentialStore()
    const httpClient = new MockHttpClient((request) => {
      const path = pathOf(request)
      if (path === '/') {
        return textResponse('<html></html>', {
          'set-cookie': 'ctoken=csrf-1; Path=/; Domain=.quark.cn'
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
          data: { members: { service_ticket: '{{SECRET_kc6rxdfj}}' } }
        })
      }
      if (path === '/account/info') {
        return jsonResponse({ success: true }, 200, {
          'set-cookie': '__puus=puus-1; Path=/; Domain=.quark.cn\n__pus=pus-1; Path=/; Domain=.quark.cn'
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
    await expect(manager.getQuarkPlaybackOptions()).resolves.toEqual({
      cookie: expect.any(String), temporaryFullPlayback: true
    })

    await manager.logoutQuark()
    expect((await manager.getStatus()).quark.loggedIn).toBe(false)
    expect(await store.load('quark.session')).toBeUndefined()
  })

  it('runs official Aliyun consumer QR login with read-only validation and no token views', async () => {
    const store = new InMemoryCredentialStore()
    let qrStatus = 'NEW'
    const httpClient = new MockHttpClient((request) => {
      const url = new URL(request.url)
      if (url.hostname === 'passport.alipan.com' && url.pathname === '/mini_login.htm') {
        return textResponse(`<script>window.viewData = ${JSON.stringify({
          loginFormData: {
            appName: 'aliyun_drive',
            appEntrance: 'web_default',
            _csrf_token: '{{SECRET_5ojb1tf9}}',
            umidToken: 'fixture-umid',
            hsiz: 'fixture-hsiz',
            bizParams: 'taobaoBizLoginFrom=web_default',
            mainPage: false,
            isMobile: false,
            lang: 'zh_CN',
            returnUrl: '',
            fromSite: 52
          }
        })};\n</script>`, { 'set-cookie': 'fixture_session=secret-cookie; Path=/; HttpOnly' })
      }
      if (url.pathname === '/newlogin/qrcode/generate.do') {
        expect(request.headers?.Cookie).toBe('fixture_session=secret-cookie')
        return jsonResponse({ content: { data: {
          codeContent: 'https://passport.alipan.com/fixture-login?key=fixture',
          t: 'fixture-qr-token',
          ck: 'fixture-query-key'
        } } })
      }
      if (url.pathname === '/newlogin/qrcode/query.do') {
        expect(String(request.body)).toContain('t=fixture-qr-token')
        return jsonResponse({ content: { data: qrStatus === 'CONFIRMED' ? {
          qrCodeStatus: 'CONFIRMED',
          st: 'fixture-service-ticket',
          bizExt: JSON.stringify({ pds_login_result: {
            accessToken: 'fixture-access-token',
            refreshToken: 'fixture-refresh-token',
            defaultDriveId: 'fixture-drive',
            expireTime: '2027-01-01T00:00:00.000Z'
          } })
        } : { qrCodeStatus: qrStatus } } })
      }
      if (url.hostname === 'api.alipan.com' && url.pathname === '/v2/user/get') {
        expect(request.headers?.Authorization).toBe('Bearer fixture-access-token')
        return jsonResponse({ default_drive_id: 'fixture-drive' })
      }
      if (url.hostname === 'api.alipan.com' && url.pathname === '/adrive/v3/file/list') {
        expect(JSON.parse(String(request.body))).toMatchObject({ drive_id: 'fixture-drive', parent_file_id: 'root', limit: 1 })
        return jsonResponse({ items: [{ file_id: 'fixture-file' }] })
      }
      throw new Error(`Unexpected request: ${url.hostname}${url.pathname}`)
    })
    const manager = new CloudAuthManager({ httpClient, credentialStore: store, now: () => fixedNow })
    expect((await manager.getStatus()).aliyun.loggedIn).toBe(false)
    const start = await manager.startAliyunQrLogin()
    expect(start.provider).toBe('aliyun')
    expect(start.loginURL).toContain('passport.alipan.com/fixture-login')
    expect('session' in start).toBe(false)
    expect(JSON.stringify(start)).not.toContain('fixture-qr-token')

    expect(await manager.pollAliyunQrLogin()).toMatchObject({ provider: 'aliyun', state: 'waiting' })
    qrStatus = 'SCANED'
    expect(await manager.pollAliyunQrLogin()).toMatchObject({ provider: 'aliyun', state: 'scanned' })
    qrStatus = 'CONFIRMED'
    const authorized = await manager.pollAliyunQrLogin()
    expect(authorized).toMatchObject({ provider: 'aliyun', state: 'authorized' })
    expect(authorized.message).toContain('根目录读取 1 项')
    expect(JSON.stringify(authorized)).not.toContain('fixture-access-token')
    expect(JSON.stringify(authorized)).not.toContain('fixture-refresh-token')
    const status = await manager.getStatus()
    expect(status.aliyun.loggedIn).toBe(true)
    expect(status.quark.loggedIn).toBe(false)
    expect(JSON.stringify(status)).not.toContain('fixture-access-token')
    expect(await store.load('aliyun.session')).toContain('fixture-refresh-token')

    await manager.logoutAliyun()
    expect((await manager.getStatus()).aliyun.loggedIn).toBe(false)
    expect(await store.load('aliyun.session')).toBeUndefined()
  })

  it('refreshes an expired Aliyun consumer session before playback and persists only validated credentials', async () => {
    const store = new InMemoryCredentialStore()
    await store.save('aliyun.session', JSON.stringify({
      version: 1,
      accessToken: 'fixture-old-access',
      refreshToken: 'fixture-old-refresh',
      defaultDriveID: 'fixture-drive',
      expireTime: '2027-01-01T00:00:00.000Z',
      savedAt: 1
    }))
    const httpClient = new MockHttpClient((request) => {
      const path = pathOf(request)
      if (path === '/v2/account/token') {
        expect(JSON.parse(String(request.body))).toEqual({
          grant_type: 'refresh_token', refresh_token: 'fixture-old-refresh'
        })
        return jsonResponse({
          access_token: 'fixture-new-access',
          refresh_token: 'fixture-new-refresh',
          expire_time: '2027-01-16T00:00:00.000Z'
        })
      }
      if (path === '/v2/user/get') {
        expect(request.headers?.Authorization).toBe('Bearer fixture-new-access')
        return jsonResponse({ default_drive_id: 'fixture-drive' })
      }
      if (path === '/adrive/v3/file/list') return jsonResponse({ items: [] })
      throw new Error(`Unexpected request: ${path}`)
    })
    const manager = new CloudAuthManager({ httpClient, credentialStore: store, now: () => fixedNow })
    await expect(manager.getAliyunPlaybackOptions()).resolves.toEqual({
      accessToken: 'fixture-new-access', ownDriveID: 'fixture-drive'
    })
    expect(httpClient.requests.map(pathOf)).toEqual([
      '/v2/account/token', '/v2/user/get', '/adrive/v3/file/list'
    ])
    const stored = await store.load('aliyun.session')
    expect(stored).toContain('fixture-new-refresh')
    expect(stored).not.toContain('fixture-old-access')
  })

  it('does not rotate a still-valid Aliyun consumer session', async () => {
    const store = new InMemoryCredentialStore()
    await store.save('aliyun.session', JSON.stringify({
      accessToken: 'fixture-valid-access', refreshToken: 'fixture-valid-refresh',
      defaultDriveID: 'fixture-drive', expireTime: '2027-01-16T00:00:00.000Z', savedAt: 1
    }))
    const httpClient = new MockHttpClient(() => { throw new Error('Unexpected network request') })
    const manager = new CloudAuthManager({ httpClient, credentialStore: store, now: () => fixedNow })
    await expect(manager.getAliyunPlaybackOptions()).resolves.toEqual({
      accessToken: 'fixture-valid-access', ownDriveID: 'fixture-drive'
    })
    expect(httpClient.requests).toHaveLength(0)
  })

  it('expires an Aliyun QR without storing credentials', async () => {
    const store = new InMemoryCredentialStore()
    let now = fixedNow
    const httpClient = new MockHttpClient((request) => {
      const path = pathOf(request)
      if (path === '/mini_login.htm') return textResponse(`<script>window.viewData = {"loginFormData":{"appName":"aliyun_drive","_csrf_token":"fixture"}};\n</script>`)
      if (path === '/newlogin/qrcode/generate.do') return jsonResponse({ content: { data: { codeContent: 'https://passport.alipan.com/fixture', t: 'fixture-t', ck: 'fixture-ck' } } })
      return jsonResponse({ content: { data: { qrCodeStatus: 'NEW' } } })
    })
    const manager = new CloudAuthManager({ httpClient, credentialStore: store, now: () => now })
    await manager.startAliyunQrLogin()
    now += 301_000
    expect(await manager.pollAliyunQrLogin()).toMatchObject({ state: 'expired' })
    expect(await store.load('aliyun.session')).toBeUndefined()
  })

})
