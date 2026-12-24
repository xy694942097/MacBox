import { expect, test } from 'vitest'
import { DownloadMeter, bufferedAhead, formatSpeed } from '../src/core/playbackSpeed'

test('sums concurrent request deltas once and decays to zero without new bytes', () => {
  const meter = new DownloadMeter(100)
  const first = meter.requestProgress()
  const second = meter.requestProgress()
  first(512)
  first(1024)
  second(1024)
  first(1024)
  expect(meter.sample(1100)).toEqual([2048])
  first(2048)
  expect(meter.sample(3100)).toEqual([2048, 512])
  expect(meter.sample(4100)).toEqual([2048, 512, 0])
})

test('uses the elapsed sample interval, caps history and isolates loads', () => {
  const meter = new DownloadMeter(0)
  meter.add(500)
  meter.add(-100)
  meter.add(NaN)
  const first = meter.sample(500)
  expect(first).toEqual([1000])
  for (let i = 1; i <= 60; i++) meter.sample(i * 1000 + 500, i)
  expect(meter.history).toHaveLength(60)
  expect(meter.history[0]).toBe(1)
  expect(meter.history.at(-1)).toBe(60)
  expect(first).toEqual([1000])
  expect(new DownloadMeter(0).history).toEqual([])
})

test('shows unavailable separately from idle, and only counts contiguous buffer', () => {
  expect(formatSpeed(undefined)).toBe('—')
  expect(formatSpeed(0)).toBe('0 KB/s')
  expect(formatSpeed(1536)).toBe('1.5 KB/s')
  expect(formatSpeed(1024 * 1024)).toBe('1.00 MB/s')
  const ranges = [{ start: 1, end: 6 }, { start: 10, end: 18 }]
  expect(bufferedAhead(ranges, 2)).toBe(4)
  expect(bufferedAhead(ranges, 9)).toBe(0)
})
