import { describe, expect, it, vi } from 'vitest'
import type { CloudDrivePlaybackInfo } from '../src/core'
import { TemporaryPlaybackSessions } from '../src/main/temporaryPlayback'

function playback(cleanup: () => Promise<{ fileID: string; state: 'trashed' | 'deleted' | 'notFound' }>): CloudDrivePlaybackInfo {
  return {
    provider: 'aliyun',
    url: 'https://cdn.example.com/video.m3u8',
    format: 'm3u8',
    qualityLabel: '1080P',
    temporaryCopy: {
      driveID: 'own-drive', fileID: 'new-temp-file', parentID: 'root', fileName: '01.mp4', size: 123456
    },
    cleanupTemporaryCopy: cleanup
  }
}

describe('TemporaryPlaybackSessions', () => {
  it('deletes only the registered copy and rejects arbitrary session IDs', async () => {
    const cleanup = vi.fn(async () => ({ fileID: 'new-temp-file', state: 'trashed' as const }))
    const sessions = new TemporaryPlaybackSessions()
    const view = sessions.register(playback(cleanup))
    expect(view).toMatchObject({ fileID: 'new-temp-file', parentID: 'root' })
    await expect(sessions.cleanup('arbitrary-file-or-session')).rejects.toThrow('未执行任何文件操作')
    expect(cleanup).not.toHaveBeenCalled()
    await expect(sessions.cleanup(view?.sessionID ?? '')).resolves.toMatchObject({
      fileID: 'new-temp-file', state: 'trashed'
    })
    expect(cleanup).toHaveBeenCalledTimes(1)
    await expect(sessions.cleanup(view?.sessionID ?? '')).rejects.toThrow('未执行任何文件操作')
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it('keeps a failed session available for retry and reports the exact new file ID', async () => {
    const cleanup = vi.fn()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce({ fileID: 'new-temp-file', state: 'trashed' as const })
    const sessions = new TemporaryPlaybackSessions()
    const view = sessions.register(playback(cleanup))
    await expect(sessions.cleanup(view?.sessionID ?? '')).rejects.toThrow('new-temp-file')
    await expect(sessions.cleanup(view?.sessionID ?? '')).resolves.toMatchObject({ state: 'trashed' })
    expect(cleanup).toHaveBeenCalledTimes(2)
  })

  it('coalesces duplicate cleanup requests for the same session', async () => {
    let finish: ((value: { fileID: string; state: 'trashed' }) => void) | undefined
    const cleanup = vi.fn(() => new Promise<{ fileID: string; state: 'trashed' }>((resolve) => { finish = resolve }))
    const sessions = new TemporaryPlaybackSessions()
    const view = sessions.register(playback(cleanup))
    const first = sessions.cleanup(view?.sessionID ?? '')
    const second = sessions.cleanup(view?.sessionID ?? '')
    expect(cleanup).toHaveBeenCalledTimes(1)
    finish?.({ fileID: 'new-temp-file', state: 'trashed' })
    await expect(Promise.all([first, second])).resolves.toHaveLength(2)
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it('keeps Quark cleanup behind the same opaque session and reports exact recycle-record removal', async () => {
    const cleanup = vi.fn(async () => ({ fileID: 'new-temp-file', state: 'deleted' as const }))
    const sessions = new TemporaryPlaybackSessions()
    const view = sessions.register({ ...playback(cleanup), provider: 'quark' })
    expect(view?.provider).toBe('quark')
    await expect(sessions.cleanup(view?.sessionID ?? '')).resolves.toMatchObject({
      fileID: 'new-temp-file', state: 'deleted'
    })
    expect(cleanup).toHaveBeenCalledTimes(1)
  })
})
