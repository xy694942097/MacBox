import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS_CATEGORY,
  PLAYBACK_RATE_OPTIONS,
  SETTINGS_CATEGORIES,
  cacheHitRate,
  cacheUsagePercent,
  formatCacheBytes,
  isSettingsCategory,
  normalizeForwardBufferInput,
  playbackRateOptions,
  resolveSettingsCategory,
  settingsCategoryLabel
} from '../src/shared/settingsCenter'
import {
  DEFAULT_FORWARD_BUFFER_SECONDS,
  MAX_FORWARD_BUFFER_SECONDS,
  MIN_FORWARD_BUFFER_SECONDS
} from '../src/core/playbackHistory'

describe('settings center categories', () => {
  it('exposes the unified categories with unique ids', () => {
    const ids = SETTINGS_CATEGORIES.map((category) => category.id)
    expect(ids).toEqual(['sources', 'playback', 'proxy', 'history', 'cloud', 'cache', 'appearance'])
    expect(new Set(ids).size).toBe(ids.length)
    for (const category of SETTINGS_CATEGORIES) {
      expect(category.label.trim()).not.toBe('')
    }
  })

  it('resolves known categories and falls back for unknown values', () => {
    for (const category of SETTINGS_CATEGORIES) {
      expect(isSettingsCategory(category.id)).toBe(true)
      expect(resolveSettingsCategory(category.id)).toBe(category.id)
      expect(settingsCategoryLabel(category.id)).toBe(category.label)
    }
    expect(isSettingsCategory('nope')).toBe(false)
    expect(resolveSettingsCategory('nope')).toBe(DEFAULT_SETTINGS_CATEGORY)
    expect(resolveSettingsCategory(undefined)).toBe(DEFAULT_SETTINGS_CATEGORY)
    expect(resolveSettingsCategory(null)).toBe(DEFAULT_SETTINGS_CATEGORY)
    expect(resolveSettingsCategory(42)).toBe(DEFAULT_SETTINGS_CATEGORY)
    expect(settingsCategoryLabel('nope')).toBe('配置管理')
  })
})

describe('playback settings helpers', () => {
  it('shares one rate list with the player chrome', () => {
    expect(PLAYBACK_RATE_OPTIONS).toContain(1)
    expect(playbackRateOptions(1.5)).toEqual([...PLAYBACK_RATE_OPTIONS])
    expect(playbackRateOptions(1.1)).toEqual([...PLAYBACK_RATE_OPTIONS, 1.1].sort((a, b) => a - b))
    expect(playbackRateOptions(Number.NaN)).toEqual([...PLAYBACK_RATE_OPTIONS])
  })

  it('clamps and rounds forward buffer input', () => {
    expect(normalizeForwardBufferInput('45')).toBe(45)
    expect(normalizeForwardBufferInput(45.4)).toBe(45)
    expect(normalizeForwardBufferInput(MIN_FORWARD_BUFFER_SECONDS - 5)).toBe(MIN_FORWARD_BUFFER_SECONDS)
    expect(normalizeForwardBufferInput(MAX_FORWARD_BUFFER_SECONDS + 500)).toBe(MAX_FORWARD_BUFFER_SECONDS)
    expect(normalizeForwardBufferInput('')).toBe(DEFAULT_FORWARD_BUFFER_SECONDS)
    expect(normalizeForwardBufferInput('   ')).toBe(DEFAULT_FORWARD_BUFFER_SECONDS)
    expect(normalizeForwardBufferInput('abc')).toBe(DEFAULT_FORWARD_BUFFER_SECONDS)
    expect(normalizeForwardBufferInput(Number.NaN)).toBe(DEFAULT_FORWARD_BUFFER_SECONDS)
    expect(normalizeForwardBufferInput(undefined)).toBe(DEFAULT_FORWARD_BUFFER_SECONDS)
  })
})

describe('cache settings helpers', () => {
  it('formats byte counts with safe fallbacks', () => {
    expect(formatCacheBytes(0)).toBe('0 B')
    expect(formatCacheBytes(512)).toBe('512 B')
    expect(formatCacheBytes(1024)).toBe('1 KB')
    expect(formatCacheBytes(1536)).toBe('1.5 KB')
    expect(formatCacheBytes(1024 * 1024)).toBe('1 MB')
    expect(formatCacheBytes(1024 * 1024 * 1024 * 3)).toBe('3 GB')
    expect(formatCacheBytes(-10)).toBe('0 B')
    expect(formatCacheBytes(Number.NaN)).toBe('0 B')
    expect(formatCacheBytes('12')).toBe('0 B')
  })

  it('reports usage and hit rate within 0–100', () => {
    expect(cacheUsagePercent(50, 100)).toBe(50)
    expect(cacheUsagePercent(500, 100)).toBe(100)
    expect(cacheUsagePercent(1, 0)).toBe(0)
    expect(cacheUsagePercent(undefined, 100)).toBe(0)
    expect(cacheHitRate(3, 1)).toBe(75)
    expect(cacheHitRate(0, 0)).toBe(0)
    expect(cacheHitRate(5, 0)).toBe(100)
    expect(cacheHitRate(Number.NaN, 2)).toBe(0)
  })
})
