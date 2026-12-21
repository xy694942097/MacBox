/** DOM-free buffered-range helpers shared by the playback engine and player UI. */

export interface BufferedRange {
  start: number
  end: number
}

export interface BufferedPercentRange {
  startPercent: number
  endPercent: number
}

export interface TimeRangesLike {
  readonly length: number
  start(index: number): number
  end(index: number): number
}

/** Copy every valid HTMLVideoElement.buffered interval without collapsing gaps. */
export function readBufferedRanges(timeRanges: TimeRangesLike): BufferedRange[] {
  const ranges: BufferedRange[] = []
  for (let index = 0; index < timeRanges.length; index += 1) {
    try {
      const start = timeRanges.start(index)
      const end = timeRanges.end(index)
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        ranges.push({ start, end })
      }
    } catch {
      // Ignore a malformed browser range rather than hiding the other ranges.
    }
  }
  return ranges
}

/** Sort, clip and merge overlapping/touching intervals while preserving real gaps. */
export function normalizeBufferedRanges(
  ranges: readonly BufferedRange[],
  duration: number
): BufferedRange[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  const clipped = ranges
    .filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end))
    .map((range) => ({
      start: Math.min(duration, Math.max(0, range.start)),
      end: Math.min(duration, Math.max(0, range.end))
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start || left.end - right.end)

  const normalized: BufferedRange[] = []
  for (const range of clipped) {
    const previous = normalized[normalized.length - 1]
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end)
    } else {
      normalized.push({ ...range })
    }
  }
  return normalized
}

export function toBufferedPercentRanges(
  ranges: readonly BufferedRange[],
  duration: number
): BufferedPercentRange[] {
  return normalizeBufferedRanges(ranges, duration).map((range) => ({
    startPercent: (range.start / duration) * 100,
    endPercent: (range.end / duration) * 100
  }))
}
