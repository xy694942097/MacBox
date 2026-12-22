import { randomUUID } from 'node:crypto'
import type { CloudDrivePlaybackInfo } from '../core'
import type { TemporaryPlaybackCleanupView, TemporaryPlaybackView } from '../shared/ipc'

interface TemporaryPlaybackEntry {
  view: TemporaryPlaybackView
  cleanup: () => Promise<{ fileID: string; state: 'trashed' | 'deleted' | 'notFound' }>
  inFlight?: Promise<TemporaryPlaybackCleanupView>
}

/**
 * Owns every write-capable playback closure in main. The renderer receives an
 * opaque session ID and can never choose an arbitrary drive file to delete.
 */
export class TemporaryPlaybackSessions {
  private readonly entries = new Map<string, TemporaryPlaybackEntry>()

  register(info: CloudDrivePlaybackInfo): TemporaryPlaybackView | undefined {
    const copy = info.temporaryCopy
    const cleanup = info.cleanupTemporaryCopy
    if (!copy || !cleanup) return undefined
    const view: TemporaryPlaybackView = { sessionID: randomUUID(), provider: info.provider, ...copy }
    this.entries.set(view.sessionID, { view, cleanup })
    return view
  }

  async cleanup(sessionID: string): Promise<TemporaryPlaybackCleanupView> {
    const entry = this.entries.get(sessionID)
    if (!entry) throw new Error('临时播放会话不存在或已完成清理；未执行任何文件操作')
    if (entry.inFlight) return entry.inFlight
    const operation = this.performCleanup(entry)
    entry.inFlight = operation
    try {
      return await operation
    } finally {
      entry.inFlight = undefined
    }
  }

  private async performCleanup(entry: TemporaryPlaybackEntry): Promise<TemporaryPlaybackCleanupView> {
    try {
      const result = await entry.cleanup()
      if (result.fileID !== entry.view.fileID) {
        throw new Error('清理结果文件 ID 与本次临时副本不一致')
      }
      this.entries.delete(entry.view.sessionID)
      const action = result.state === 'trashed'
        ? '移入回收站'
        : result.state === 'deleted'
          ? '删除并清理其回收站记录'
          : '确认不存在'
      return {
        ...result,
        message: `本次临时副本 ${entry.view.fileName} 已${action}；未清空回收站或操作其他文件。`
      }
    } catch (error) {
      const providerName = entry.view.provider === 'quark' ? '夸克网盘' : entry.view.provider === 'aliyun' ? '阿里云盘' : 'UC网盘'
      throw new Error(`${error instanceof Error ? error.message : String(error)}；本次新副本文件 ID：${entry.view.fileID}。可在本页面重试，或仅按此 ID 在${providerName}手动核对清理。`)
    }
  }
}
