import type { WebRequest } from 'electron'

interface MediaAuthorization {
  url: string
  headers: Record<string, string>
}

/**
 * Attaches main-only credentials to one exact signed cloud-media URL. There is
 * no host-wide Cookie rule and the renderer cannot register or read entries.
 */
export class CloudMediaRequestAuthorizer {
  private readonly bySession = new Map<string, MediaAuthorization>()
  private readonly byURL = new Map<string, Record<string, string>>()

  constructor(webRequest: WebRequest) {
    webRequest.onBeforeSendHeaders({ urls: ['https://*/*'] }, (details, callback) => {
      const headers = this.byURL.get(details.url)
      if (!headers) {
        callback({})
        return
      }
      callback({ requestHeaders: { ...details.requestHeaders, ...headers } })
    })
  }

  authorize(sessionID: string, rawURL: string, headers: Record<string, string>): void {
    const url = new URL(rawURL)
    const hostname = url.hostname.toLowerCase()
    if (url.protocol !== 'https:' || (hostname !== 'quark.cn' && !hostname.endsWith('.quark.cn'))) {
      throw new Error('拒绝为非夸克官方 HTTPS 媒体地址附加登录请求头')
    }
    this.revoke(sessionID)
    const authorization = { url: url.toString(), headers: { ...headers } }
    this.bySession.set(sessionID, authorization)
    this.byURL.set(authorization.url, authorization.headers)
  }

  revoke(sessionID: string): void {
    const current = this.bySession.get(sessionID)
    if (!current) return
    this.bySession.delete(sessionID)
    if (this.byURL.get(current.url) === current.headers) this.byURL.delete(current.url)
  }
}
