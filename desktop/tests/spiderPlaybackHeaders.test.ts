import { afterEach, describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({
  beforeRequest: ((_details: unknown, _callback: unknown) => {}) as (
    details: { webContentsId?: number; resourceType: string; url: string },
    callback: (result: { cancel?: boolean; redirectURL?: string }) => void
  ) => void
}))

vi.mock('electron', () => ({
  session: {
    defaultSession: {
      webRequest: {
        onBeforeRequest: (_filter: unknown, listener: typeof hooks.beforeRequest) => { hooks.beforeRequest = listener }
      }
    }
  }
}))

import {
  beginSpiderPlaybackResolution,
  clearSpiderPlaybackHeaders,
  registerSpiderPlaybackHeaders,
  resolveSpiderPlaybackProxyURL
} from '../src/main/spiderPlaybackHeaders'
import { closeSpiderPlaybackProxyForTests } from '../src/main/spiderPlaybackProxy'

afterEach(async () => {
  clearSpiderPlaybackHeaders(7)
  await closeSpiderPlaybackProxyForTests()
})

describe('Spider playback request boundary', () => {
  it('cancels a private redirect even when the Spider supplied no headers', async () => {
    const generation = beginSpiderPlaybackResolution(7)
    registerSpiderPlaybackHeaders(7, generation, 'https://media.example.com/index.m3u8', {})
    const result = await new Promise<{ cancel?: boolean }>((resolve) => {
      hooks.beforeRequest({
        webContentsId: 7,
        resourceType: 'media',
        url: 'http://127.0.0.1/private.m3u8'
      }, resolve)
    })
    expect(result.cancel).toBe(true)
  })

  it('redirects direct public media to the token-protected pinned proxy', async () => {
    const generation = beginSpiderPlaybackResolution(7)
    registerSpiderPlaybackHeaders(7, generation, 'https://media.example.com/index.m3u8', {})
    const initial = new URL(await resolveSpiderPlaybackProxyURL(7, generation))
    expect(initial.hostname).toBe('127.0.0.1')
    expect(initial.pathname).toMatch(/^\/[A-Za-z0-9_-]{32}\/[A-Za-z0-9_-]+\/index\.m3u8$/)

    const result = await new Promise<{ cancel?: boolean; redirectURL?: string }>((resolve) => {
      hooks.beforeRequest({
        webContentsId: 7,
        resourceType: 'xhr',
        url: 'https://cdn.example.com/segment.ts?part=1'
      }, resolve)
    })
    expect(result.cancel).not.toBe(true)
    const redirected = new URL(result.redirectURL!)
    expect(redirected.origin).toBe(initial.origin)
    expect(redirected.pathname).toMatch(/\/segment\.ts$/)
    expect(redirected.search).toBe('?part=1')

    const proxied = await new Promise<{ cancel?: boolean; redirectURL?: string }>((resolve) => {
      hooks.beforeRequest({
        webContentsId: 7,
        resourceType: 'media',
        url: result.redirectURL!
      }, resolve)
    })
    expect(proxied).toEqual({})
  })

  it('rejects an older A response without replacing or revoking newer B playback', async () => {
    const generationA = beginSpiderPlaybackResolution(7)
    const generationB = beginSpiderPlaybackResolution(7)
    registerSpiderPlaybackHeaders(7, generationB, 'https://b.example.com/index.m3u8', {})
    const playbackB = await resolveSpiderPlaybackProxyURL(7, generationB)

    expect(() => registerSpiderPlaybackHeaders(7, generationA, 'https://a.example.com/index.m3u8', {}))
      .toThrow('已过期')
    await expect(resolveSpiderPlaybackProxyURL(7, generationA)).rejects.toThrow('已过期')
    expect(new URL(playbackB).pathname).toMatch(/\/index\.m3u8$/)
    await expect(resolveSpiderPlaybackProxyURL(7, generationB)).resolves.toBe(playbackB)

    const redirected = await new Promise<{ cancel?: boolean; redirectURL?: string }>((resolve) => {
      hooks.beforeRequest({
        webContentsId: 7,
        resourceType: 'media',
        url: 'https://cdn.example.com/current-b.ts'
      }, resolve)
    })
    expect(redirected.cancel).not.toBe(true)
    expect(redirected.redirectURL).toContain('http://127.0.0.1:')
  })
})
