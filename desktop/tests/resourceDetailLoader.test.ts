import { describe, expect, it, vi } from 'vitest'
import type { CMSVideoDetail } from '../src/core/cmsModels'
import type { PlaybackHistoryEntry } from '../src/core/playbackHistory'
import { ResourceDetailLoader, validateResumeTarget } from '../src/renderer/src/resourceDetailLoader'

const detail: CMSVideoDetail = {
  summary: { id: 'video-1', name: '影片一' },
  playSources: [{
    id: 0,
    name: '线路一',
    episodes: [{ id: 0, title: '第 1 集', rawURL: 'https://media.example.com/1.m3u8' }]
  }]
}

const history: PlaybackHistoryEntry = {
  id: 'history-1',
  siteId: 'site-1',
  siteName: '源一',
  videoId: 'video-1',
  videoTitle: '影片一',
  sourceIndex: 0,
  sourceName: '线路一',
  episodeIndex: 0,
  episodeTitle: '第 1 集',
  positionSeconds: 10,
  durationSeconds: 100,
  updatedAt: '2026-01-01T00:00:00.000Z',
  completed: false
}

function callbacks() {
  return {
    onStart: vi.fn(),
    onSuccess: vi.fn(),
    onError: vi.fn(),
    onFinish: vi.fn()
  }
}

describe('ResourceDetailLoader', () => {
  it('loads the current detail and finishes loading', async () => {
    const loader = new ResourceDetailLoader(async () => detail)
    const events = callbacks()

    await loader.load({ siteId: 'site-1', videoId: 'video-1' }, events)

    expect(events.onStart).toHaveBeenCalledOnce()
    expect(events.onSuccess).toHaveBeenCalledWith(detail)
    expect(events.onError).not.toHaveBeenCalled()
    expect(events.onFinish).toHaveBeenCalledOnce()
  })

  it('drops an older response without clearing the newer loading state', async () => {
    const resolvers: Array<(value: CMSVideoDetail) => void> = []
    const loader = new ResourceDetailLoader(
      () => new Promise<CMSVideoDetail>((resolve) => resolvers.push(resolve))
    )
    const older = callbacks()
    const newer = callbacks()
    const newerDetail = { ...detail, summary: { id: 'video-2', name: '影片二' } }

    const olderLoad = loader.load({ siteId: 'site-1', videoId: 'video-1' }, older)
    const newerLoad = loader.load({ siteId: 'site-1', videoId: 'video-2' }, newer)
    resolvers[1]?.(newerDetail)
    await newerLoad
    resolvers[0]?.(detail)
    await olderLoad

    expect(newer.onSuccess).toHaveBeenCalledWith(newerDetail)
    expect(newer.onFinish).toHaveBeenCalledOnce()
    expect(older.onSuccess).not.toHaveBeenCalled()
    expect(older.onError).not.toHaveBeenCalled()
    expect(older.onFinish).not.toHaveBeenCalled()
  })

  it('reports a normal detail failure without the resume prefix', async () => {
    const loader = new ResourceDetailLoader(async () => { throw new Error('网络失败') })
    const events = callbacks()

    await loader.load({ siteId: 'site-1', videoId: 'video-1' }, events)

    expect(events.onSuccess).not.toHaveBeenCalled()
    expect(events.onError).toHaveBeenCalledWith('网络失败')
    expect(events.onFinish).toHaveBeenCalledOnce()
  })

  it('keeps quick resume on the requested line and episode', async () => {
    const loader = new ResourceDetailLoader(async () => detail)
    const events = callbacks()

    await loader.load({ siteId: 'site-1', videoId: 'video-1', resume: history }, events)

    expect(events.onSuccess).toHaveBeenCalledWith(detail)
    expect(events.onError).not.toHaveBeenCalled()
  })

  it('refuses changed resume targets with the existing error message', async () => {
    const changed = {
      ...detail,
      playSources: [{ ...detail.playSources[0]!, name: '线路二' }]
    }
    const loader = new ResourceDetailLoader(async () => changed)
    const events = callbacks()

    await loader.load({ siteId: 'site-1', videoId: 'video-1', resume: history }, events)

    expect(events.onSuccess).not.toHaveBeenCalled()
    expect(events.onError).toHaveBeenCalledWith('无法快速续播：原线路“线路一”已变化，未播放其他线路。')
    expect(events.onFinish).toHaveBeenCalledOnce()
    expect(() => validateResumeTarget(detail, { ...history, episodeTitle: '第 2 集' }))
      .toThrow('原选集“第 2 集”已变化或下线，未播放其他选集。')
  })

  it('ignores a response after its quick resume effect is cancelled', async () => {
    let resolve!: (value: CMSVideoDetail) => void
    const loader = new ResourceDetailLoader(
      () => new Promise<CMSVideoDetail>((done) => { resolve = done })
    )
    const events = callbacks()
    let active = true

    const loading = loader.load(
      { siteId: 'site-1', videoId: 'video-1', resume: history, isActive: () => active },
      events
    )
    active = false
    resolve(detail)
    await loading

    expect(events.onSuccess).not.toHaveBeenCalled()
    expect(events.onError).not.toHaveBeenCalled()
    expect(events.onFinish).not.toHaveBeenCalled()
  })
})
