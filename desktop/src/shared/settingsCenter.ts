/**
 * Pure helpers for the unified settings center (Item 118).
 * Kept free of DOM and Electron APIs so they can be unit tested in Node.
 */

import {
  DEFAULT_FORWARD_BUFFER_SECONDS,
  clampForwardBufferSeconds
} from '../core/playbackHistory'

export type SettingsCategory =
  | 'sources'
  | 'playback'
  | 'proxy'
  | 'history'
  | 'cloud'
  | 'cache'
  | 'appearance'

export interface SettingsCategoryInfo {
  id: SettingsCategory
  label: string
}

export const DEFAULT_SETTINGS_CATEGORY: SettingsCategory = 'sources'

export const SETTINGS_CATEGORIES: readonly SettingsCategoryInfo[] = [
  { id: 'sources', label: '配置管理' },
  { id: 'playback', label: '播放' },
  { id: 'proxy', label: '网络代理' },
  { id: 'history', label: '历史与隐私' },
  { id: 'cloud', label: '云盘登录' },
  { id: 'cache', label: '缓存' },
  { id: 'appearance', label: '外观' }
]

export function isSettingsCategory(value: unknown): value is SettingsCategory {
  return SETTINGS_CATEGORIES.some((category) => category.id === value)
}

/** Falls back to the default category for unknown or missing values. */
export function resolveSettingsCategory(value: unknown): SettingsCategory {
  return isSettingsCategory(value) ? value : DEFAULT_SETTINGS_CATEGORY
}

export function settingsCategoryLabel(value: unknown): string {
  const id = resolveSettingsCategory(value)
  return SETTINGS_CATEGORIES.find((category) => category.id === id)?.label ?? ''
}

/** Playback rates shared by the player chrome and the settings center. */
export const PLAYBACK_RATE_OPTIONS: readonly number[] = [
  0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3, 4
]

/** Keeps an unknown stored rate selectable instead of silently resetting it. */
export function playbackRateOptions(current: number): number[] {
  const options = [...PLAYBACK_RATE_OPTIONS]
  if (Number.isFinite(current) && !options.includes(current)) {
    options.push(current)
    options.sort((a, b) => a - b)
  }
  return options
}

/** Parses free-form input; invalid values fall back to the default. */
export function normalizeForwardBufferInput(value: unknown): number {
  if (typeof value === 'string' && value.trim() === '') return DEFAULT_FORWARD_BUFFER_SECONDS
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return DEFAULT_FORWARD_BUFFER_SECONDS
  return clampForwardBufferSeconds(parsed)
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

export function formatCacheBytes(value: unknown): string {
  const bytes = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0
  let size = bytes
  let unit = 0
  while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
    size /= 1024
    unit += 1
  }
  const rounded = unit === 0 ? Math.round(size) : Math.round(size * 10) / 10
  return `${rounded} ${BYTE_UNITS[unit]}`
}

/** Share of the cache budget in use, 0–100. */
export function cacheUsagePercent(bytes: unknown, maxBytes: unknown): number {
  const used = typeof bytes === 'number' && Number.isFinite(bytes) ? Math.max(0, bytes) : 0
  const limit = typeof maxBytes === 'number' && Number.isFinite(maxBytes) ? maxBytes : 0
  if (limit <= 0) return 0
  return Math.min(100, Math.round((used / limit) * 100))
}

/** Hit rate over hits + misses, 0–100; zero traffic reports 0. */
export function cacheHitRate(hits: unknown, misses: unknown): number {
  const hitCount = typeof hits === 'number' && Number.isFinite(hits) ? Math.max(0, hits) : 0
  const missCount = typeof misses === 'number' && Number.isFinite(misses) ? Math.max(0, misses) : 0
  const total = hitCount + missCount
  if (total === 0) return 0
  return Math.round((hitCount / total) * 100)
}
