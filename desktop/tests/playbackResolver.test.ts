import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudAuthManager } from '../src/main/cloudAuth'
import type { CloudMediaRequestAuthorizer } from '../src/main/cloudMediaRequestAuthorizer'
import type { MediaRemuxService } from '../src/main/mediaRemux'
import { PlaybackResolver } from '../src/main/playbackResolver'
import type { SourceLocator } from '../src/main/sourceLocator'
import type { SourceRuntimeServices } from '../src/main/sourceRuntime'
import type { TemporaryPlaybackSessions } from '../src/main/temporaryPlayback'
import { WoggEpisodeURL } from '../src/core/wogg'

const headerMocks = vi.hoisted(() => ({
  begin: vi.fn(),
  clear: vi.fn(),
  destroy: vi.fn(),
  register: vi.fn(),
  proxy: vi.fn()
}))

vi.mock('../src/main/spiderPlaybackHeaders', () => ({
  beginSpiderPlaybackResolution: headerMocks.begin,
  clearSpiderPlaybackHeaders: headerMocks.clear,
  destroySpiderPlaybackHeaders: headerMocks.destroy,
  registerSpiderPlaybackHeaders: headerMocks.register,
  resolveSpiderPlaybackProxyURL: headerMocks.proxy
}))

function senderWithID(id: number): WebContents {
  return Object.assign(new EventEmitter(), { id }) as unknown as WebContents
}

function resolverWith(overrides: {
  locator: SourceLocator
  services: SourceRuntimeServices
  cloudAuth?: CloudAuthManager
  temporaryPlayback?: TemporaryPlaybackSessions
  cloudMediaRequests?: CloudMediaRequestAuthorizer
  mediaRemux?: MediaRemuxService
}) {
  return new PlaybackResolver({
    locator: overrides.locator,
    services: overrides.services,
    cloudAuth: overrides.cloudAuth ?? {} as CloudAuthManager,
    temporaryPlayback: overrides.temporaryPlayback ?? {} as TemporaryPlaybackSessions,
    cloudMediaRequests: overrides.cloudMediaRequests ?? {} as CloudMediaRequestAuthorizer,
    mediaRemux: overrides.mediaRemux
  })
}

describe('PlaybackResolver', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    headerMocks.begin.mockReturnValue(41)
    headerMocks.proxy.mockResolvedValue('http://127.0.0.1:3000/spider/ticket')
  })

  it('keeps Spider target authorization, playback tickets and sender teardown', async () => {
    const sender = senderWithID(7)
    const target = { siteId: 'js-source', name: 'Fixture', api: 'fixture.js' }
    const playback = {
      url: 'https://media.example.test/movie.m3u8',
      headers: { 'User-Agent': 'fixture' },
      format: { kind: 'hls' }
    }
    const play = vi.fn().mockResolvedValue(playback)
    const revokeOwner = vi.fn()
    const locator = {
      resolveSite: vi.fn(() => ({ compatibility: { kind: 'jsSpider' } })),
      resolveJSSpiderTarget: vi.fn(() => target)
    } as unknown as SourceLocator
    const resolver = resolverWith({
      locator,
      services: { jsSpider: { play } } as unknown as SourceRuntimeServices,
      mediaRemux: { revokeOwner } as unknown as MediaRemuxService
    })

    const view = await resolver.resolve({
      siteId: 'js-source',
      rawUrl: 'opaque-episode',
      flag: ' line ',
      videoId: ' video '
    }, sender)

    expect(revokeOwner).toHaveBeenCalledWith(7)
    expect(play).toHaveBeenCalledWith(target, 'line', 'opaque-episode', 'video')
    expect(headerMocks.register).toHaveBeenCalledWith(7, 41, playback.url, playback.headers)
    expect(view).toEqual({
      provider: 'jsSpider',
      url: 'http://127.0.0.1:3000/spider/ticket',
      format: { kind: 'hls' },
      qualityLabel: 'Spider 解析',
      officialPreviewNotice: ''
    })

    resolver.clear(7)
    expect(headerMocks.clear).toHaveBeenCalledWith(7)
    sender.emit('destroyed')
    expect(headerMocks.destroy).toHaveBeenCalledWith(7)
  })

  it('keeps Quark MKV lossless remux orchestration in the playback module', async () => {
    const sender = senderWithID(9)
    const info = {
      provider: 'quark',
      url: 'https://quark.cn/fixture.mkv',
      format: 'mkv',
      qualityLabel: '4K'
    }
    const createSession = vi.fn().mockResolvedValue({
      sessionID: 'remux-session',
      url: 'http://127.0.0.1:3000/remux-session'
    })
    const getQuarkPlaybackOptions = vi.fn().mockResolvedValue({ fixture: true })
    const resolver = resolverWith({
      locator: {
        resolveSite: vi.fn(() => ({ compatibility: { kind: 'woggCloud' } })),
        resolveWoggSiteId: vi.fn(() => 'wogg')
      } as unknown as SourceLocator,
      services: {
        wogg: { resolveEpisodePlayback: vi.fn().mockResolvedValue(info) }
      } as unknown as SourceRuntimeServices,
      cloudAuth: { getQuarkPlaybackOptions } as unknown as CloudAuthManager,
      temporaryPlayback: { register: vi.fn(() => undefined) } as unknown as TemporaryPlaybackSessions,
      mediaRemux: { createSession, revokeOwner: vi.fn() } as unknown as MediaRemuxService
    })

    const view = await resolver.resolve({ siteId: 'wogg', rawUrl: 'wogg://quark/share/file' }, sender)

    expect(getQuarkPlaybackOptions).toHaveBeenCalledOnce()
    expect(createSession).toHaveBeenCalledWith(info.url, {}, 9, undefined)
    expect(view.url).toBe('http://127.0.0.1:3000/remux-session')
    expect(view.format).toEqual({ kind: 'remux' })
    expect(view.qualityLabel).toBe('4K · 无损转封装')
    expect(view.officialPreviewNotice).toContain('不重新编码或降低画质')
  })

  it('selects cloud credentials independently for different providers in one Wogg source', async () => {
    const sender = senderWithID(11)
    const quarkURL = WoggEpisodeURL.make('share-q', 'file-q', 'token-q', 'root', '01.mp4')
    const aliyunURL = WoggEpisodeURL.makeAliyun('share-a', 'file-a', 'drive-a', '02.mp4', '1234')
    const quarkOptions = { fixture: 'quark' }
    const aliyunOptions = { fixture: 'aliyun' }
    const getQuarkPlaybackOptions = vi.fn().mockResolvedValue(quarkOptions)
    const getAliyunPlaybackOptions = vi.fn().mockResolvedValue(aliyunOptions)
    const resolveEpisodePlayback = vi.fn((rawURL: string) => Promise.resolve({
      provider: rawURL === quarkURL ? 'quark' : 'aliyun',
      url: rawURL === quarkURL
        ? 'https://cdn.example.test/quark.mp4'
        : 'https://cdn.example.test/aliyun.mp4',
      format: 'mp4',
      qualityLabel: '1080P'
    }))
    const resolver = resolverWith({
      locator: {
        resolveSite: vi.fn(() => ({ compatibility: { kind: 'woggCloud' } })),
        resolveWoggSiteId: vi.fn(() => 'wogg')
      } as unknown as SourceLocator,
      services: { wogg: { resolveEpisodePlayback } } as unknown as SourceRuntimeServices,
      cloudAuth: {
        getQuarkPlaybackOptions,
        getAliyunPlaybackOptions
      } as unknown as CloudAuthManager,
      temporaryPlayback: { register: vi.fn(() => undefined) } as unknown as TemporaryPlaybackSessions
    })

    const quark = await resolver.resolve({ siteId: 'wogg', rawUrl: quarkURL }, sender)
    const aliyun = await resolver.resolve({ siteId: 'wogg', rawUrl: aliyunURL }, sender)

    expect(quark).toMatchObject({ provider: 'quark', format: { kind: 'mp4' } })
    expect(aliyun).toMatchObject({ provider: 'aliyun', format: { kind: 'mp4' } })
    expect(resolveEpisodePlayback).toHaveBeenNthCalledWith(1, quarkURL, quarkOptions)
    expect(resolveEpisodePlayback).toHaveBeenNthCalledWith(2, aliyunURL, aliyunOptions)
    expect(getQuarkPlaybackOptions).toHaveBeenCalledOnce()
    expect(getAliyunPlaybackOptions).toHaveBeenCalledOnce()
  })

  it('revokes remux and request authorization even when temporary cleanup fails', async () => {
    const revoke = vi.fn()
    const cloudRevoke = vi.fn()
    const resolver = resolverWith({
      locator: {} as SourceLocator,
      services: {} as SourceRuntimeServices,
      temporaryPlayback: {
        cleanup: vi.fn().mockRejectedValue(new Error('cleanup failed'))
      } as unknown as TemporaryPlaybackSessions,
      cloudMediaRequests: { revoke: cloudRevoke } as unknown as CloudMediaRequestAuthorizer,
      mediaRemux: { revoke } as unknown as MediaRemuxService
    })

    await expect(resolver.cleanupTemporaryPlayback('temporary-session')).rejects.toThrow('cleanup failed')
    expect(revoke).toHaveBeenCalledWith('temporary-session')
    expect(cloudRevoke).toHaveBeenCalledWith('temporary-session')
  })
})
