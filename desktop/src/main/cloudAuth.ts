/**
 * Main-process cloud-drive login coordinator. Holds transient Quark QR login
 * sessions in memory, delegates protocol work to the pure core service and
 * keeps credential material inside the injected secure CredentialStore.
 * Nothing in this module returns tokens/cookies to the renderer, logs them or
 * performs any save/transfer/write/delete action.
 */

import {
  CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES,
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

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return fallback
}

export class CloudAuthManager {
  private readonly now: () => number
  private readonly quarkAuth: QuarkAuthService
  private quarkLogin: ActiveQuarkLogin | undefined

  constructor(options: CloudAuthManagerOptions) {
    this.now = options.now ?? (() => Date.now())
    this.quarkAuth = new QuarkAuthService({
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
    return {
      quark,
      writeOperationsEnabled: false,
      transferConfirmationRequired: true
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
      return {
        provider: 'quark',
        state: 'waiting',
        message: '等待使用夸克 App 扫码'
      }
    }
    if (result.state === 'expired') {
      this.quarkLogin = undefined
      return {
        provider: 'quark',
        state: 'expired',
        message: result.message
      }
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
}
