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

const spiderCases = [
  {
    kind: 'jsSpider',
    siteId: 'js-source',
    target: { siteId: 'js-source', name: 'JS Fixture', api: 'fixture.js' },
    locatorMethod: 'resolveJSSpiderTarget',
    serviceName: 'jsSpider',
    qualityLabel: 'Spider 解析'
  },
  {
    kind: 'androidSpider',
    siteId: 'android-source',
    target: { siteId: 'android-source', name: 'Android Fixture', api: 'fixture.dex' },
    locatorMethod: 'resolveCspSpiderTarget',
    serviceName: 'cspSpider',
    qualityLabel: 'Android Spider 解析'
  },
  {
    kind: 'pythonSpider',
    siteId: 'python-source',
    target: { siteId: 'python-source', name: 'Python Fixture', api: 'fixture.py' },
    locatorMethod: 'resolvePythonSpiderTarget',
    serviceName: 'pythonSpider',
    qualityLabel: 'Python Spider 解析'
  }
] as const

describe('PlaybackResolver', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    headerMocks.begin.mockReturnValue(41)
    headerMocks.proxy.mockResolvedValue('http://127.0.0.1:3000/spider/ticket')
  })

  it.each(spiderCases)('keeps $kind target authorization, playback tickets and sender teardown', async (testCase) => {
    const { kind, siteId, target, locatorMethod, serviceName, qualityLabel } = testCase
    const sender = senderWithID(7)
    const playback = {
      url: 'https://media.example.test/movie.m3u8',
      headers: { 'User-Agent': 'fixture' },
      format: { kind: 'hls' }
    }
    const play = vi.fn().mockResolvedValue(playback)
    const resolveTarget = vi.fn(() => target)
    const revokeOwner = vi.fn()
    const locator = {
      resolveSite: vi.fn(() => ({ compatibility: { kind } })),
      [locatorMethod]: resolveTarget
    } as unknown as SourceLocator
    const resolver = resolverWith({
      locator,
      services: { [serviceName]: { play } } as unknown as SourceRuntimeServices,
      mediaRemux: { revokeOwner } as unknown as MediaRemuxService
    })

    const view = await resolver.resolve({
      siteId,
      rawUrl: 'opaque-episode',
      flag: ' line ',
      videoId: ' video '
    }, sender)

    expect(revokeOwner).toHaveBeenCalledWith(7)
    expect(resolveTarget).toHaveBeenCalledWith(siteId)
    expect(play).toHaveBeenCalledWith(target, 'line', 'opaque-episode', 'video')
    expect(headerMocks.register).toHaveBeenCalledWith(7, 41, playback.url, playback.headers)
    expect(headerMocks.proxy).toHaveBeenCalledWith(7, 41)
    expect(view).toEqual({
      provider: kind,
      url: 'http://127.0.0.1:3000/spider/ticket',
      format: { kind: 'hls' },
      qualityLabel,
      officialPreviewNotice: ''
    })

    resolver.clear(7)
    expect(headerMocks.clear).toHaveBeenCalledWith(7)
    sender.emit('destroyed')
    expect(headerMocks.destroy).toHaveBeenCalledWith(7)
  })

  it.each(spiderCases)('propagates $kind playback failures without creating a playback proxy', async (testCase) => {
    const { kind, siteId, target, locatorMethod, serviceName } = testCase
    const failure = new Error(`${kind} playback failed`)
    const play = vi.fn().mockRejectedValue(failure)
    const resolveTarget = vi.fn(() => target)
    const resolver = resolverWith({
      locator: {
        resolveSite: vi.fn(() => ({ compatibility: { kind } })),
        [locatorMethod]: resolveTarget
      } as unknown as SourceLocator,
      services: { [serviceName]: { play } } as unknown as SourceRuntimeServices
    })

    await expect(resolver.resolve({ siteId, rawUrl: 'opaque-episode' }, senderWithID(8)))
      .rejects.toBe(failure)
    expect(resolveTarget).toHaveBeenCalledWith(siteId)
    expect(play).toHaveBeenCalledWith(target, '', 'opaque-episode', undefined)
    expect(headerMocks.register).not.toHaveBeenCalled()
    expect(headerMocks.proxy).not.toHaveBeenCalled()
  })

  it('keeps Huya live playback outside the Spider proxy contract', async () => {
    const resolved = {
      url: 'https://huya.example.test/live.flv',
      format: { kind: 'flv' },
      qualityLabel: '蓝光 10M',
      isLive: true
    }
    const resolvePlayback = vi.fn().mockResolvedValue(resolved)
    const resolver = resolverWith({
      locator: {
        resolveSite: vi.fn(() => ({ compatibility: { kind: 'huyaLive' } }))
      } as unknown as SourceLocator,
      services: { huya: { resolvePlayback } } as unknown as SourceRuntimeServices
    })

    const view = await resolver.resolve({
      siteId: 'huya',
      rawUrl: 'https://www.huya.test/room'
    }, senderWithID(8))

    expect(resolvePlayback).toHaveBeenCalledWith('https://www.huya.test/room')
    expect(view).toEqual({
      provider: 'huya',
      ...resolved,
      officialPreviewNotice: ''
    })
    expect(headerMocks.register).not.toHaveBeenCalled()
    expect(headerMocks.proxy).not.toHaveBeenCalled()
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
