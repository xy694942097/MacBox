import { describe, expect, it, vi } from 'vitest'

import { AliyunTransferChallenges } from '../src/main/aliyunTransferChallenges'

const file = {
  provider: 'aliyun' as const,
  fileID: 'exact-file', driveID: 'exact-drive', fileName: '确切视频.mp4', size: 946510345,
  isDirectory: false, isVideo: true, relativePath: '确切视频.mp4'
}
const query = { challengeID: '', siteId: 'wogg', rawUrl: 'wogg://aliyun/share/file' }

function setup(now = { value: 1000 }) {
  const challenges = new AliyunTransferChallenges(60_000, () => now.value, () => 'opaque-challenge')
  const view = challenges.create(7, 'wogg', query.rawUrl, 'private-share', file)
  return { challenges, view, now }
}

describe('AliyunTransferChallenges', () => {
  it('exposes only display fields and confirms the privately held exact identity once', async () => {
    const { challenges, view } = setup()
    expect(view).toEqual({
      challengeID: 'opaque-challenge', fileName: file.fileName, size: file.size,
      expiresAt: new Date(61_000).toISOString()
    })
    expect(view).not.toHaveProperty('shareID')
    expect(view).not.toHaveProperty('fileID')
    const operation = vi.fn(async () => undefined)
    await challenges.confirm(7, { ...query, challengeID: view.challengeID }, operation)
    expect(operation).toHaveBeenCalledOnce()
    expect(operation).toHaveBeenCalledWith({ shareID: 'private-share', file })
    await expect(challenges.confirm(7, { ...query, challengeID: view.challengeID }, operation)).rejects.toThrow('已取消、过期或使用')
    expect(operation).toHaveBeenCalledOnce()
  })

  it.each([
    ['window', 8, query],
    ['site', 7, { ...query, siteId: 'other' }],
    ['episode', 7, { ...query, rawUrl: 'wogg://aliyun/share/other' }]
  ])('rejects a mismatched %s with zero operation', async (_name, windowID, patch) => {
    const { challenges, view } = setup()
    const operation = vi.fn(async () => undefined)
    await expect(challenges.confirm(windowID, { ...patch, challengeID: view.challengeID }, operation)).rejects.toThrow('不一致')
    expect(operation).not.toHaveBeenCalled()
  })

  it('expires and cancels challenges with zero operation', async () => {
    const { challenges, view, now } = setup()
    const operation = vi.fn(async () => undefined)
    now.value += 60_000
    await expect(challenges.confirm(7, { ...query, challengeID: view.challengeID }, operation)).rejects.toThrow('已过期')
    expect(operation).not.toHaveBeenCalled()

    const second = setup()
    second.challenges.cancel(7, second.view.challengeID)
    await expect(second.challenges.confirm(7, { ...query, challengeID: second.view.challengeID }, operation)).rejects.toThrow()
    expect(operation).not.toHaveBeenCalled()
  })

  it('atomically consumes a challenge before a concurrent operation can copy again', async () => {
    const { challenges, view } = setup()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const operation = vi.fn(async () => gate)
    const first = challenges.confirm(7, { ...query, challengeID: view.challengeID }, operation)
    await expect(challenges.confirm(7, { ...query, challengeID: view.challengeID }, operation)).rejects.toThrow()
    expect(operation).toHaveBeenCalledOnce()
    release()
    await first
  })
})
