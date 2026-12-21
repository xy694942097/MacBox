import { describe, expect, it } from 'vitest'
import {
  normalizeBufferedRanges,
  readBufferedRanges,
  toBufferedPercentRanges
} from '../src/core/bufferedRanges'

describe('buffered ranges', () => {
  it('reads every TimeRanges interval and skips malformed entries', () => {
    const starts = [20, Number.NaN, 0, 40]
    const ends = [30, 10, 10, 40]
    expect(
      readBufferedRanges({
        length: starts.length,
        start: (index) => starts[index],
        end: (index) => ends[index]
      })
    ).toEqual([
      { start: 20, end: 30 },
      { start: 0, end: 10 }
    ])
  })

  it('keeps readable ranges when a browser accessor throws', () => {
    expect(
      readBufferedRanges({
        length: 3,
        start: (index) => {
          if (index === 1) throw new Error('invalid range')
          return index * 20
        },
        end: (index) => index * 20 + 10
      })
    ).toEqual([
      { start: 0, end: 10 },
      { start: 40, end: 50 }
    ])
  })

  it('sorts, clips and merges overlaps without losing disjoint intervals', () => {
    expect(
      normalizeBufferedRanges(
        [
          { start: 80, end: 120 },
          { start: 20, end: 40 },
          { start: -10, end: 10 },
          { start: 40, end: 50 },
          { start: 65, end: 60 },
          { start: Number.NaN, end: 70 }
        ],
        100
      )
    ).toEqual([
      { start: 0, end: 10 },
      { start: 20, end: 50 },
      { start: 80, end: 100 }
    ])
  })

  it('merges contained and touching intervals', () => {
    expect(
      normalizeBufferedRanges(
        [
          { start: 10, end: 30 },
          { start: 15, end: 20 },
          { start: 30, end: 40 }
        ],
        100
      )
    ).toEqual([{ start: 10, end: 40 }])
  })

  it('returns no ranges for an unknown or invalid duration', () => {
    for (const duration of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(normalizeBufferedRanges([{ start: 0, end: 10 }], duration)).toEqual([])
      expect(toBufferedPercentRanges([{ start: 0, end: 10 }], duration)).toEqual([])
    }
  })

  it('converts multiple clipped intervals to independent percentages', () => {
    expect(
      toBufferedPercentRanges(
        [
          { start: 150, end: 250 },
          { start: 50, end: 80 },
          { start: 0, end: 20 }
        ],
        200
      )
    ).toEqual([
      { startPercent: 0, endPercent: 10 },
      { startPercent: 25, endPercent: 40 },
      { startPercent: 75, endPercent: 100 }
    ])
  })
})
