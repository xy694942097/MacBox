import { randomUUID } from 'node:crypto'

import type { CloudDriveShareFile } from '../core/cloudDrive'
import type { AliyunTransferChallengeView, ConfirmAliyunTransferQuery } from '../shared/ipc'

interface PendingTransfer {
  challengeID: string
  windowID: number
  siteID: string
  rawURL: string
  shareID: string
  file: CloudDriveShareFile
  expiresAt: number
}

export interface ConfirmedAliyunTransfer {
  shareID: string
  file: CloudDriveShareFile
}

/**
 * Main-process-only, opaque one-shot consent. The renderer sees display fields,
 * never source IDs; confirmation is consumed before the cloud write begins so
 * concurrent/repeated clicks cannot create a second copy.
 */
export class AliyunTransferChallenges {
  private readonly pending = new Map<string, PendingTransfer>()

  constructor(
    private readonly ttlMS = 5 * 60_000,
    private readonly now: () => number = Date.now,
    private readonly id: () => string = randomUUID
  ) {}

  create(windowID: number, siteID: string, rawURL: string, shareID: string, file: CloudDriveShareFile): AliyunTransferChallengeView {
    this.prune()
    for (const [id, entry] of this.pending) {
      if (entry.windowID === windowID) this.pending.delete(id)
    }
    const challengeID = this.id()
    const expiresAt = this.now() + this.ttlMS
    this.pending.set(challengeID, {
      challengeID, windowID, siteID, rawURL, shareID,
      file: { ...file }, expiresAt
    })
    return { challengeID, fileName: file.fileName, size: file.size ?? 0, expiresAt: new Date(expiresAt).toISOString() }
  }

  async confirm(windowID: number, query: ConfirmAliyunTransferQuery, operation: (transfer: ConfirmedAliyunTransfer) => Promise<unknown>): Promise<void> {
    const challengeID = typeof query?.challengeID === 'string' ? query.challengeID : ''
    const entry = this.pending.get(challengeID)
    if (!entry) throw new Error('确认已取消、过期或使用，请重新播放')
    if (entry.windowID !== windowID || entry.siteID !== query.siteId || entry.rawURL !== query.rawUrl) {
      throw new Error('确认与当前窗口或选集不一致，未创建副本')
    }
    if (entry.expiresAt <= this.now()) {
      this.pending.delete(challengeID)
      throw new Error('确认已过期，未创建副本，请重新播放')
    }
    // Atomic consumption: no await before this deletion.
    this.pending.delete(challengeID)
    await operation({ shareID: entry.shareID, file: { ...entry.file } })
  }

  cancel(windowID: number, challengeID: string): void {
    const entry = this.pending.get(challengeID)
    if (entry?.windowID === windowID) this.pending.delete(challengeID)
  }

  private prune(): void {
    const now = this.now()
    for (const [id, entry] of this.pending) {
      if (entry.expiresAt <= now) this.pending.delete(id)
    }
  }
}
