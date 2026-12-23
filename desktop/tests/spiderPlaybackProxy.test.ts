import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

const network = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('../src/main/spiderNetwork', () => ({ openPinnedSpiderStream: network.open }))

import {
  closeSpiderPlaybackProxyForTests,
  createSpiderPlaybackChildTicket,
  createSpiderPlaybackProxyURL,
  createSpiderPlaybackTicket,
  removeSpiderPlaybackProxyTicket
} from '../src/main/spiderPlaybackProxy'

function upstream(statusCode: number, headers: Record<string, string>, body = ''): Readable {
  return Object.assign(Readable.from([body]), { statusCode, headers })
}

afterEach(async () => {
  network.open.mockReset()
  await closeSpiderPlaybackProxyForTests()
})

describe('Spider playback proxy', () => {
  it('rewrites root-relative HLS media and key URIs without relying on a playlist Referer', async () => {
    network.open.mockImplementation(() => upstream(
      200,
      { 'content-type': 'application/vnd.apple.mpegurl' },
      '#EXTM3U\n/segment.ts\n#EXT-X-KEY:METHOD=AES-128,URI="/key.key"'
    ))
    const ticket = createSpiderPlaybackTicket('https://media.example.com/path/index.m3u8', { 'User-Agent': 'fixture' })
    const proxyURL = await createSpiderPlaybackProxyURL(ticket)
    const manifest = await fetch(proxyURL)
    expect(manifest.status).toBe(200)
    const manifestText = await manifest.text()
    const segmentURL = manifestText.split('\n')[1]
    const keyURL = /URI="([^"]+)"/.exec(manifestText)?.[1]
    expect(new URL(segmentURL).hostname).toBe('127.0.0.1')
    expect(new URL(segmentURL).pathname).toMatch(/\/segment\.ts$/)
    expect(new URL(keyURL!).pathname).toMatch(/\/key\.key$/)
    expect(network.open.mock.calls[0][0].url).toBe('https://media.example.com/path/index.m3u8')
    expect(network.open.mock.calls[0][0].headers['User-Agent']).toBe('fixture')

    const segment = await fetch(segmentURL)
    expect(segment.status).toBe(200)
    await segment.text()
    expect(network.open.mock.calls[1][0].url).toBe('https://media.example.com/segment.ts')
    const key = await fetch(keyURL!)
    expect(key.status).toBe(200)
    await key.text()
    expect(network.open.mock.calls[2][0].url).toBe('https://media.example.com/key.key')
  })

  it('proxies relative and absolute HLS references and revokes the whole tree', async () => {
    network.open.mockImplementation(() => upstream(
      200,
      { 'content-type': 'application/vnd.apple.mpegurl' },
      '#EXTM3U\nnested/segment.ts\nhttps://cdn.example.net/absolute.ts\n#EXT-X-KEY:METHOD=AES-128,URI="data:text/plain;base64,AAEC"'
    ))
    const ticket = createSpiderPlaybackTicket('https://media.example.com/path/index.m3u8', {
      Origin: 'https://media.example.com',
      Referer: 'https://media.example.com/',
      'User-Agent': 'fixture'
    })
    const proxyURL = await createSpiderPlaybackProxyURL(ticket)
    const manifest = await fetch(proxyURL)
    const manifestText = await manifest.text()
    const relativeURL = manifestText.split('\n')[1]
    const absoluteURL = manifestText.split('\n')[2]
    expect(new URL(relativeURL).origin).toBe(new URL(proxyURL).origin)
    expect(new URL(absoluteURL).origin).toBe(new URL(proxyURL).origin)
    expect(manifestText).toContain('URI="data:text/plain;base64,AAEC"')

    await (await fetch(relativeURL)).text()
    expect(network.open.mock.calls[1][0].url).toBe('https://media.example.com/path/nested/segment.ts')
    expect(network.open.mock.calls[1][0].headers.Referer).toBe('https://media.example.com/')
    await (await fetch(absoluteURL)).text()
    expect(network.open.mock.calls[2][0].url).toBe('https://cdn.example.net/absolute.ts')
    expect(network.open.mock.calls[2][0].headers.Origin).toBeUndefined()
    expect(network.open.mock.calls[2][0].headers.Referer).toBeUndefined()

    removeSpiderPlaybackProxyTicket(ticket)
    const revoked = await fetch(relativeURL)
    expect(revoked.status).toBe(403)
    await revoked.text()
    expect(network.open).toHaveBeenCalledTimes(3)
  })

  it('returns a loopback redirect so HLS resolves against the final upstream URL', async () => {
    network.open.mockImplementation(() => upstream(302, { location: '/final/index.m3u8' }))
    const ticket = createSpiderPlaybackTicket('https://media.example.com/start.m3u8', {})
    const response = await fetch(await createSpiderPlaybackProxyURL(ticket), { redirect: 'manual' })
    expect(response.status).toBe(302)
    await response.text()
    const location = new URL(response.headers.get('location')!)
    expect(location.hostname).toBe('127.0.0.1')
    expect(location.pathname).toMatch(/\/final\/index\.m3u8$/)
    expect(network.open).toHaveBeenCalledTimes(1)
  })

  it('does not follow an upstream redirect to a private address', async () => {
    network.open.mockImplementation(() => upstream(302, { location: 'http://127.0.0.1/private.m3u8' }))
    const ticket = createSpiderPlaybackTicket('https://media.example.com/index.m3u8', {})
    const response = await fetch(await createSpiderPlaybackProxyURL(ticket), { redirect: 'manual' })
    expect(response.status).toBe(502)
    await response.text()
    expect(network.open).toHaveBeenCalledTimes(1)
  })

  it('keeps revocation irreversible across listener startup and late child creation', async () => {
    const ticket = createSpiderPlaybackTicket('https://media.example.com/index.m3u8', {})
    const pending = createSpiderPlaybackProxyURL(ticket)
    removeSpiderPlaybackProxyTicket(ticket)
    await expect(pending).rejects.toThrow('已撤销')
    const lateChild = createSpiderPlaybackChildTicket(ticket, 'https://cdn.example.com/late.ts')
    await expect(createSpiderPlaybackProxyURL(lateChild)).rejects.toThrow('已撤销')
    expect(network.open).not.toHaveBeenCalled()
  })

  it('does not register manifest children when cleanup wins an upstream response race', async () => {
    let resolveUpstream!: (value: Readable) => void
    network.open.mockReturnValue(new Promise<Readable>((resolve) => { resolveUpstream = resolve }))
    const ticket = createSpiderPlaybackTicket('https://media.example.com/index.m3u8', {})
    const responsePromise = fetch(await createSpiderPlaybackProxyURL(ticket))
    await vi.waitFor(() => expect(network.open).toHaveBeenCalledTimes(1))
    removeSpiderPlaybackProxyTicket(ticket)
    resolveUpstream(upstream(
      200,
      { 'content-type': 'application/vnd.apple.mpegurl' },
      '#EXTM3U\nhttps://cdn.example.net/late.ts\n'
    ))
    const response = await responsePromise
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('cdn.example.net')
    await expect(createSpiderPlaybackProxyURL(
      createSpiderPlaybackChildTicket(ticket, 'https://cdn.example.net/late.ts')
    )).rejects.toThrow('已撤销')
  })

  it.each([
    { name: 'ordinary 200 media', status: 200, type: 'video/mp4', body: 'late-media-secret' },
    { name: 'ordinary 206 media', status: 206, type: 'video/mp4', body: 'late-range-secret' },
    { name: 'manifest without HTTP children', status: 200, type: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n#EXTINF:4,\n' }
  ])('aborts and hides a late $name response after cleanup', async ({ status, type, body }) => {
    let resolveUpstream!: (value: Readable) => void
    network.open.mockReturnValue(new Promise<Readable>((resolve) => { resolveUpstream = resolve }))
    const ticket = createSpiderPlaybackTicket('https://media.example.com/watch', {})
    const responsePromise = fetch(await createSpiderPlaybackProxyURL(ticket))
    await vi.waitFor(() => expect(network.open).toHaveBeenCalledTimes(1))
    const signal = network.open.mock.calls[0][0].signal as AbortSignal
    removeSpiderPlaybackProxyTicket(ticket)
    expect(signal.aborted).toBe(true)
    const late = upstream(status, { 'content-type': type }, body)
    resolveUpstream(late)
    const response = await responsePromise
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('secret')
    expect(late.destroyed).toBe(true)
  })

  it('sniffs split #EXTM3U content without a filename or HLS MIME type', async () => {
    const body = Object.assign(Readable.from([
      Buffer.from([0xef]),
      Buffer.from([0xbb, 0xbf]),
      Buffer.from('#EXT'),
      Buffer.from('M3U\nhttps://cdn.example.net/segment.ts\n')
    ]), { statusCode: 200, headers: { 'content-type': 'application/octet-stream' } })
    network.open.mockReturnValue(body)
    const ticket = createSpiderPlaybackTicket('https://media.example.com/watch', {})
    const response = await fetch(await createSpiderPlaybackProxyURL(ticket))
    expect(response.status).toBe(200)
    const text = await response.text()
    const segment = text.split('\n')[1]
    expect(new URL(segment).hostname).toBe('127.0.0.1')
    expect(text).not.toContain('https://cdn.example.net/segment.ts')
  })

  it('fails closed for a partial playlist instead of exposing public subrequest URLs', async () => {
    network.open.mockImplementation(() => upstream(
      206,
      { 'content-type': 'application/octet-stream', 'content-range': 'bytes 0-45/46' },
      '#EXTM3U\nhttps://cdn.example.net/segment.ts\n'
    ))
    const ticket = createSpiderPlaybackTicket('https://media.example.com/watch', {})
    const response = await fetch(await createSpiderPlaybackProxyURL(ticket))
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('cdn.example.net')
    expect(network.open).toHaveBeenCalledTimes(1)
  })

  it.each([403, 404, 500])(
    'reports a playlist the upstream refused with HTTP %i as that status and without its content',
    async (status) => {
      network.open.mockImplementation(() => upstream(
        status,
        { 'content-type': 'application/vnd.apple.mpegurl' },
        '#EXTM3U\nhttps://cdn.example.net/segment.ts\n'
      ))
      const ticket = createSpiderPlaybackTicket('https://media.example.com/index.m3u8', {})
      const response = await fetch(await createSpiderPlaybackProxyURL(ticket))
      expect(response.status).toBe(status)
      expect(await response.text()).not.toContain('cdn.example.net')
    }
  )

  it('preserves ordinary partial media responses and forwards the renderer User-Agent', async () => {
    network.open.mockImplementation(() => upstream(
      206,
      { 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/8' },
      'test'
    ))
    const ticket = createSpiderPlaybackTicket('https://media.example.com/movie.mp4', {})
    const response = await fetch(await createSpiderPlaybackProxyURL(ticket), {
      headers: { Range: 'bytes=0-3', 'User-Agent': 'MacBox-Chromium-Fixture' }
    })
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 0-3/8')
    expect(await response.text()).toBe('test')
    expect(network.open.mock.calls[0][0].headers['User-Agent']).toBe('MacBox-Chromium-Fixture')
    expect(network.open.mock.calls[0][0].headers.Range).toBe('bytes=0-3')
  })
})
