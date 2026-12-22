import { describe, expect, it } from 'vitest'
import type { WebRequest } from 'electron'
import { CloudMediaRequestAuthorizer } from '../src/main/cloudMediaRequestAuthorizer'

type HeaderListener = (
  details: { url: string; requestHeaders: Record<string, string> },
  callback: (response: { requestHeaders?: Record<string, string> }) => void
) => void

function harness() {
  let listener: HeaderListener | undefined
  const webRequest = {
    onBeforeSendHeaders: (_filter: unknown, callback: HeaderListener) => { listener = callback }
  } as unknown as WebRequest
  const authorizer = new CloudMediaRequestAuthorizer(webRequest)
  const send = (url: string) => {
    const requestHeaders = { Range: 'bytes=0-1023', Existing: 'preserved' }
    let response: { requestHeaders?: Record<string, string> } | undefined
    listener?.({ url, requestHeaders }, (value) => { response = value })
    return response?.requestHeaders ?? requestHeaders
  }
  return { authorizer, send }
}

describe('CloudMediaRequestAuthorizer', () => {
  it('authorizes only the exact URL and revokes credentials with the session', () => {
    const { authorizer, send } = harness()
    const exactURL = 'https://download.quark.cn/media.mp4?signature=test-only'
    authorizer.authorize('session-a', exactURL, { Cookie: 'test-cookie', Referer: 'https://pan.quark.cn/' })
    expect(send(exactURL)).toEqual({
      Range: 'bytes=0-1023', Existing: 'preserved', Cookie: 'test-cookie', Referer: 'https://pan.quark.cn/'
    })
    expect(send('https://download.quark.cn/other.mp4?signature=test-only')).toEqual({
      Range: 'bytes=0-1023', Existing: 'preserved'
    })
    authorizer.revoke('session-a')
    expect(send(exactURL)).toEqual({ Range: 'bytes=0-1023', Existing: 'preserved' })
  })

  it('never attaches cloud credentials to a non-Quark or insecure URL', () => {
    const { authorizer } = harness()
    expect(() => authorizer.authorize('session-b', 'https://example.com/media.mp4', { Cookie: 'test-cookie' }))
      .toThrow('拒绝为非夸克官方 HTTPS 媒体地址')
    expect(() => authorizer.authorize('session-b', 'http://download.quark.cn/media.mp4', { Cookie: 'test-cookie' }))
      .toThrow('拒绝为非夸克官方 HTTPS 媒体地址')
  })
})
