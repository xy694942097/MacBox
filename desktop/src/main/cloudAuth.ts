/**
 * Main-process Quark login coordinator. Holds only the transient QR token in
 * memory; credential material remains inside the injected secure store.
 */
import {
  CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES,
  AliyunAuthService,
  AliyunQRSession,
  CloudDrivePlaybackOptions,
  CredentialStore,
  HttpClient,
  QuarkAuthError,
  QuarkAuthService
} from '../core'
import type {
  CloudAuthStatusView,
  CloudProviderAuthView,
  CloudQrLoginPollView,
  CloudQrLoginStartView
} from '../shared/ipc'

export interface CloudAuthManagerOptions {
  httpClient: HttpClient
  credentialStore: CredentialStore
  now?: () => number
}

interface ActiveQuarkLogin {
  token: string
  expiresAt: number
}

interface ActiveAliyunLogin {
  session: AliyunQRSession
  expiresAt: number
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return fallback
}

export class CloudAuthManager {
  private readonly now: () => number
  private readonly quarkAuth: QuarkAuthService
  private readonly aliyunAuth: AliyunAuthService
  private quarkLogin: ActiveQuarkLogin | undefined
  private aliyunLogin: ActiveAliyunLogin | undefined

  constructor(options: CloudAuthManagerOptions) {
    this.now = options.now ?? (() => Date.now())
    this.quarkAuth = new QuarkAuthService({
      httpClient: options.httpClient,
      credentialStore: options.credentialStore,
      now: this.now
    })
    this.aliyunAuth = new AliyunAuthService({
      httpClient: options.httpClient,
      credentialStore: options.credentialStore,
      now: this.now
    })
  }

  async getStatus(): Promise<CloudAuthStatusView> {
    let quark: CloudProviderAuthView = {
      provider: 'quark',
      displayName: CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES.quark,
      loggedIn: false,
      configured: true
    }
    try {
      const credentials = await this.quarkAuth.loadStoredCredentials()
      if (credentials) {
        quark = {
          ...quark,
          loggedIn: true,
          savedAt: new Date(credentials.savedAt * 1000).toISOString()
        }
      }
    } catch (error) {
      quark = {
        ...quark,
        message: safeErrorMessage(error, '读取夸克登录凭证失败')
      }
    }
    let aliyun: CloudProviderAuthView = {
      provider: 'aliyun',
      displayName: CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES.aliyun,
      loggedIn: false,
      configured: true
    }
    try {
      const credentials = await this.aliyunAuth.loadStoredCredentials()
      if (credentials) {
        aliyun = {
          ...aliyun,
          loggedIn: true,
          savedAt: new Date(credentials.savedAt * 1000).toISOString()
        }
      }
    } catch (error) {
      aliyun = {
        ...aliyun,
        message: safeErrorMessage(error, '读取阿里云盘登录凭证失败')
      }
    }
    return {
      quark,
      aliyun,
      writeOperationsEnabled: false,
      transferConfirmationRequired: true,
      automaticTemporaryOriginal: false
    }
  }

  async startQuarkQrLogin(): Promise<CloudQrLoginStartView> {
    this.quarkLogin = undefined
    const qr = await this.quarkAuth.createQRCode()
    const expiresInSeconds = 300
    this.quarkLogin = {
      token: qr.token,
      expiresAt: this.now() + expiresInSeconds * 1000
    }
    return {
      provider: 'quark',
      loginURL: qr.loginURL,
      createdAt: new Date(qr.createdAt).toISOString(),
      expiresInSeconds,
      instructions:
        '请使用夸克 App 扫描二维码并在官方页面确认登录；二维码只在本机渲染，登录会话仅保存到系统安全存储，不会写入日志或发送到其他服务。'
    }
  }

  async pollQuarkQrLogin(): Promise<CloudQrLoginPollView> {
    const active = this.quarkLogin
    if (!active) throw new Error('夸克二维码已失效，请重新生成二维码')
    if (this.now() >= active.expiresAt) {
      this.quarkLogin = undefined
      return {
        provider: 'quark',
        state: 'expired',
        message: '二维码已过期，请刷新二维码后重试'
      }
    }
    const result = await this.quarkAuth.pollQRCode(active.token)
    if (result.state === 'waiting') {
      return { provider: 'quark', state: 'waiting', message: '等待使用夸克 App 扫码' }
    }
    if (result.state === 'expired') {
      this.quarkLogin = undefined
      return { provider: 'quark', state: 'expired', message: result.message }
    }
    try {
      const credentials = await this.quarkAuth.exchange(result.serviceTicket)
      this.quarkLogin = undefined
      return {
        provider: 'quark',
        state: 'authorized',
        message: '夸克登录成功，会话已保存到系统安全存储',
        savedAt: new Date(credentials.savedAt * 1000).toISOString()
      }
    } catch (error) {
      if (!(error instanceof QuarkAuthError) || error.kind !== 'network') {
        this.quarkLogin = undefined
      }
      throw error
    }
  }

  async cancelQuarkQrLogin(): Promise<CloudAuthStatusView> {
    this.quarkLogin = undefined
    return this.getStatus()
  }

  async logoutQuark(): Promise<CloudAuthStatusView> {
    this.quarkLogin = undefined
    await this.quarkAuth.clearStoredCredentials()
    return this.getStatus()
  }

  /** Main-only playback credential handoff; never exposed as an IPC result. */
  async getQuarkPlaybackOptions(): Promise<CloudDrivePlaybackOptions> {
    const credentials = await this.quarkAuth.loadStoredCredentials()
    return credentials ? { cookie: credentials.cookie, temporaryFullPlayback: true } : {}
  }

  /** Main-only playback credential handoff; never exposed as an IPC result. */
  async getAliyunPlaybackOptions(): Promise<CloudDrivePlaybackOptions> {
    const credentials = await this.aliyunAuth.loadValidCredentials()
    return credentials
      ? { accessToken: credentials.accessToken, ownDriveID: credentials.defaultDriveID }
      : {}
  }

  async startAliyunQrLogin(): Promise<CloudQrLoginStartView> {
    this.aliyunLogin = undefined
    const session = await this.aliyunAuth.createQRCode()
    const expiresInSeconds = 300
    this.aliyunLogin = {
      session,
      expiresAt: this.now() + expiresInSeconds * 1000
    }
    return {
      provider: 'aliyun',
      loginURL: session.loginURL,
      createdAt: new Date(session.createdAt).toISOString(),
      expiresInSeconds,
      instructions:
        '请使用阿里云盘 App 扫描二维码并确认登录。这是阿里云盘官方消费者网页登录，不是 MacBox 自有开放平台应用授权；令牌仅保存到系统安全存储。'
    }
  }

  async pollAliyunQrLogin(): Promise<CloudQrLoginPollView> {
    const active = this.aliyunLogin
    if (!active) throw new Error('阿里云盘二维码已失效，请重新生成二维码')
    if (this.now() >= active.expiresAt) {
      this.aliyunLogin = undefined
      return {
        provider: 'aliyun',
        state: 'expired',
        message: '二维码已过期，请刷新二维码后重试'
      }
    }
    const result = await this.aliyunAuth.pollQRCode(active.session)
    if (result.state === 'waiting') {
      return { provider: 'aliyun', state: 'waiting', message: '等待使用阿里云盘 App 扫码' }
    }
    if (result.state === 'scanned') {
      return { provider: 'aliyun', state: 'scanned', message: '已扫码，请在阿里云盘 App 中确认登录' }
    }
    if (result.state === 'expired') {
      this.aliyunLogin = undefined
      return { provider: 'aliyun', state: 'expired', message: result.message }
    }
    this.aliyunLogin = undefined
    return {
      provider: 'aliyun',
      state: 'authorized',
      message: `阿里云盘登录成功；官方只读身份和本人网盘列表校验通过（根目录读取 ${result.rootEntryCount} 项），会话已保存到系统安全存储`,
      savedAt: new Date(result.credentials.savedAt * 1000).toISOString()
    }
  }

  async cancelAliyunQrLogin(): Promise<CloudAuthStatusView> {
    this.aliyunLogin = undefined
    return this.getStatus()
  }

  async logoutAliyun(): Promise<CloudAuthStatusView> {
    this.aliyunLogin = undefined
    await this.aliyunAuth.clearStoredCredentials()
    return this.getStatus()
  }
}
