import type { BufferedRange } from './bufferedRanges'

/** One meter per load. Old callbacks can only write to their detached meter. */
export class DownloadMeter {
  private bytes = 0
  history: readonly number[] = []

  constructor(private lastTime: number) {}

  add(bytes: number): void {
    if (Number.isFinite(bytes) && bytes > 0) this.bytes += bytes
  }

  /** XHR reports a cumulative value per request, including its final event. */
  requestProgress(): (loaded: number) => void {
    let seen = 0
    return (loaded) => {
      if (!Number.isFinite(loaded) || loaded <= seen) return
      this.add(loaded - seen)
      seen = loaded
    }
  }

  sample(now: number, reportedBytesPerSecond?: number): readonly number[] {
    if (now <= this.lastTime) return this.history
    const speed = reportedBytesPerSecond ?? (this.bytes * 1000) / (now - this.lastTime)
    this.bytes = 0
    this.lastTime = now
    if (Number.isFinite(speed) && speed >= 0) this.history = [...this.history.slice(-59), speed]
    return this.history
  }
}

export function bufferedAhead(ranges: readonly BufferedRange[], time: number): number {
  const current = ranges.find(({ start, end }) => start <= time && time < end)
  return current ? current.end - time : 0
}

export function formatSpeed(bytesPerSecond: number | undefined): string {
  if (bytesPerSecond === undefined) return '—'
  if (bytesPerSecond === 0) return '0 KB/s'
  if (bytesPerSecond < 1024) return Math.round(bytesPerSecond) + ' B/s'
  if (bytesPerSecond < 1024 ** 2) return (bytesPerSecond / 1024).toFixed(1) + ' KB/s'
  return (bytesPerSecond / 1024 ** 2).toFixed(2) + ' MB/s'
}
