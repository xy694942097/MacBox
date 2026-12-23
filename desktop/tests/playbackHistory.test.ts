import { describe, expect, it } from 'vitest'
import {
  PLAYBACK_HISTORY_LIMIT,
  SEARCH_HISTORY_LIMIT,
  applyPlaybackPreferencesPatch,
  clampForwardBufferSeconds,
  defaultPlaybackPreferences,
  isPlaybackComplete,
  normalizePlaybackHistory,
  normalizePlaybackPreferences,
  normalizeSearchHistory,
  playbackKey,
  recordSearchHistory,
  removePlaybackHistoryEntry,
  removeSearchHistoryEntry,
  resumePositionForEntry,
  upsertPlaybackProgress,
  type PlaybackHistoryEntry,
  type PlaybackProgressInput
} from '../src/core/playbackHistory'

function progress(episodeIndex = 0): PlaybackProgressInput {
  return {
    siteId: 'preset::0::local',
    videoId: 'video-1',
    sourceIndex: 0,
    episodeIndex,
    siteName: '本地源',
    videoTitle: '星海航线',
    sourceName: '默认线路',
    episodeTitle: `第 ${episodeIndex + 1} 集`,
    positionSeconds: 42,
    durationSeconds: 600
  }
}

function historyEntry(overrides: Partial<PlaybackHistoryEntry> = {}): PlaybackHistoryEntry {
  return {
    ...progress(),
    id: playbackKey(progress()),
    positionSeconds: 42,
    durationSeconds: 600,
    updatedAt: '2026-12-21T08:00:00.000Z',
    completed: false,
    ...overrides
  }
}

describe('playback preferences', () => {
  it('uses safe defaults and normalizes corrupt persisted values', () => {
    expect(normalizePlaybackPreferences(undefined)).toEqual(defaultPlaybackPreferences())
    expect(normalizePlaybackPreferences(null)).toEqual(defaultPlaybackPreferences())
    expect(
      normalizePlaybackPreferences({ playbackRate: 'fast', volume: null, muted: 'yes', forwardBufferSeconds: {} })
    ).toEqual(defaultPlaybackPreferences())
  })

  it('keeps only known danmaku types when loading stored blocked types', () => {
    const stored = { danmakuBlockedModes: ['top', 'top', 'scroll', 'side', 7] }
    expect(normalizePlaybackPreferences(stored).danmakuBlockedModes).toEqual(['top', 'scroll'])
    expect(normalizePlaybackPreferences({ danmakuBlockedModes: 'top' }).danmakuBlockedModes).toEqual([])
    expect(normalizePlaybackPreferences({}).danmakuBlockedModes).toEqual([])
    expect(
      applyPlaybackPreferencesPatch(defaultPlaybackPreferences(), { danmakuBlockedModes: ['bottom'] })
        .danmakuBlockedModes
    ).toEqual(['bottom'])
  })

  it('clamps rate, volume and integer forward-buffer boundaries', () => {
    expect(normalizePlaybackPreferences({ playbackRate: 99, volume: -2, forwardBufferSeconds: 1000 })).toMatchObject({
      playbackRate: 4,
      volume: 0,
      forwardBufferSeconds: 120
    })
    expect(clampForwardBufferSeconds(1)).toBe(10)
    expect(clampForwardBufferSeconds(44.6)).toBe(45)
    expect(clampForwardBufferSeconds(Number.NaN)).toBe(30)
    expect(normalizePlaybackPreferences({
      danmakuOpacity: 5,
      danmakuFontScale: 0,
      danmakuSpeed: -1,
      danmakuDisplayArea: 0.75,
      danmakuEnabled: 'yes'
    })).toMatchObject({
      danmakuEnabled: true,
      danmakuOpacity: 1,
      danmakuFontScale: 0.7,
      danmakuSpeed: 0.5,
      danmakuDisplayArea: 0.5
    })
    expect(applyPlaybackPreferencesPatch(defaultPlaybackPreferences(), { playbackRate: 1.5, muted: true })).toEqual({
      playbackRate: 1.5,
      volume: 1,
      muted: true,
      forwardBufferSeconds: 30,
      danmakuEnabled: true,
      danmakuOpacity: 0.85,
      danmakuFontScale: 1,
      danmakuSpeed: 1,
      danmakuDisplayArea: 0.5,
      danmakuPosition: 'top',
      danmakuBlockedModes: [],
      danmakuServers: []
    })
  })

  it('migrates old danmaku areas and validates the display position', () => {
    expect(normalizePlaybackPreferences({ danmakuDisplayArea: 0.25 })).toMatchObject({
      danmakuDisplayArea: 0.2
    })
    expect(normalizePlaybackPreferences({ danmakuDisplayArea: 1 })).toMatchObject({
      danmakuDisplayArea: 0.5
    })
    expect(normalizePlaybackPreferences({ danmakuDisplayArea: 0.1, danmakuPosition: 'bottom' })).toMatchObject({
      danmakuDisplayArea: 0.1,
      danmakuPosition: 'bottom'
    })
    expect(normalizePlaybackPreferences({ danmakuDisplayArea: 0.25, danmakuPosition: 'middle' })).toMatchObject({
      danmakuDisplayArea: 0.2,
      danmakuPosition: 'top'
    })
    expect(applyPlaybackPreferencesPatch(defaultPlaybackPreferences(), { danmakuPosition: 'bottom' })).toMatchObject({
      danmakuPosition: 'bottom',
      danmakuDisplayArea: 0.5
    })
  })
})

describe('search history', () => {
  it('trims, deduplicates case-insensitively and moves the latest spelling first', () => {
    let history = recordSearchHistory([], '  星海航线  ', new Date('2026-12-21T08:00:00Z'))
    history = recordSearchHistory(history, 'Alien', new Date('2026-12-21T08:01:00Z'))
    history = recordSearchHistory(history, ' alien ', new Date('2026-12-21T08:02:00Z'))
    expect(history.map((entry) => entry.keyword)).toEqual(['alien', '星海航线'])
    expect(history[0].lastUsedAt).toBe('2026-12-21T08:02:00.000Z')
    expect(recordSearchHistory(history, '   ')).toEqual(history)
  })

  it('removes entries, drops corrupt values and enforces the bound', () => {
    let history = normalizeSearchHistory([null, { keyword: '' }, { keyword: 3 }, { keyword: ' valid ', lastUsedAt: 'bad' }])
    expect(history).toEqual([{ keyword: 'valid', lastUsedAt: '1970-01-01T00:00:00.000Z' }])
    for (let index = 0; index < SEARCH_HISTORY_LIMIT + 5; index += 1) {
      history = recordSearchHistory(history, `keyword-${index}`, new Date(2026, 0, 1, 0, index))
    }
    expect(history).toHaveLength(SEARCH_HISTORY_LIMIT)
    expect(history[0].keyword).toBe(`keyword-${SEARCH_HISTORY_LIMIT + 4}`)
    expect(removeSearchHistoryEntry(history, ` KEYWORD-${SEARCH_HISTORY_LIMIT + 4} `)).toHaveLength(
      SEARCH_HISTORY_LIMIT - 1
    )
  })
})

describe('playback history', () => {
  it('uses stable identities and has no media URL or credential content', () => {
    expect(playbackKey(progress())).toBe(playbackKey(progress()))
    expect(playbackKey(progress(1))).not.toBe(playbackKey(progress()))
    const saved = upsertPlaybackProgress([], progress())[0]
    expect(saved.id).toBe(playbackKey(progress()))
    expect(saved).not.toHaveProperty('url')
    expect(JSON.stringify(saved)).not.toMatch(/https?:|\.mp4|\.m3u8|cookie|token|signature/i)
  })

  it('upserts the same episode, sorts recent entries and enforces deletion and the bound', () => {
    let history = upsertPlaybackProgress([], progress(), new Date('2026-12-21T08:00:00Z'))
    history = upsertPlaybackProgress(
      history,
      { ...progress(), positionSeconds: 88 },
      new Date('2026-12-21T08:01:00Z')
    )
    expect(history).toHaveLength(1)
    expect(history[0].positionSeconds).toBe(88)
    for (let index = 0; index < PLAYBACK_HISTORY_LIMIT + 5; index += 1) {
      history = upsertPlaybackProgress(history, progress(index), new Date(2026, 0, 1, 0, index))
    }
    expect(history).toHaveLength(PLAYBACK_HISTORY_LIMIT)
    expect(history[0].episodeIndex).toBe(PLAYBACK_HISTORY_LIMIT + 4)
    expect(removePlaybackHistoryEntry(history, history[0].id)).toHaveLength(PLAYBACK_HISTORY_LIMIT - 1)
  })

  it('normalizes malformed progress and recalculates stable IDs', () => {
    const normalized = normalizePlaybackHistory([
      null,
      { siteId: '', videoId: 'bad', sourceIndex: 0, episodeIndex: 0 },
      { ...historyEntry(), id: 'untrusted-id', positionSeconds: 900 },
      { ...historyEntry(), sourceIndex: -1 }
    ])
    expect(normalized).toHaveLength(1)
    expect(normalized[0].id).toBe(playbackKey(progress()))
    expect(normalized[0].positionSeconds).toBe(600)
    expect(normalized[0].completed).toBe(true)
  })

  it('marks the near-end window complete and restarts completed entries', () => {
    expect(isPlaybackComplete(570, 600)).toBe(true)
    expect(isPlaybackComplete(569, 600)).toBe(false)
    expect(isPlaybackComplete(90, 100)).toBe(false)
    expect(isPlaybackComplete(96, 100)).toBe(true)
    expect(isPlaybackComplete(0, 0, true)).toBe(true)
    expect(resumePositionForEntry(historyEntry())).toBe(42)
    expect(resumePositionForEntry(historyEntry({ completed: true }))).toBe(0)
    const ended = upsertPlaybackProgress([], { ...progress(), positionSeconds: 599 })[0]
    expect(ended.completed).toBe(true)
    expect(resumePositionForEntry(ended)).toBe(0)
  })
})
