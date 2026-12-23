/**
 * Local-only playback preferences and bounded user history.
 *
 * Playback identities contain source/video/playlist indices only. Media URLs,
 * cloud credentials and temporary signed responses are deliberately absent.
 */

import {
  DANMAKU_DISPLAY_AREAS,
  DANMAKU_POSITIONS,
  danmakuModesFrom,
  type DanmakuMode,
  type DanmakuPosition
} from './danmaku'
import { danmakuServersFrom } from './danmakuServers'

export const SEARCH_HISTORY_LIMIT = 20
export const PLAYBACK_HISTORY_LIMIT = 50
export const DEFAULT_FORWARD_BUFFER_SECONDS = 30
export const MIN_FORWARD_BUFFER_SECONDS = 10
export const MAX_FORWARD_BUFFER_SECONDS = 120

export interface PlaybackPreferences {
  playbackRate: number
  volume: number
  muted: boolean
  forwardBufferSeconds: number
  danmakuEnabled: boolean
  danmakuOpacity: number
  danmakuFontScale: number
  danmakuSpeed: number
  /** Fraction of the video height occupied by comments. */
  danmakuDisplayArea: number
  /** The selected band is attached to the top or bottom of the video. */
  danmakuPosition: DanmakuPosition
  /** Comment types the user hides: any of scroll, top and bottom. */
  danmakuBlockedModes: DanmakuMode[]
  /** Third-party dandanplay-compatible danmaku servers, tried after Bilibili. */
  danmakuServers: string[]
}

export type PlaybackPreferencesPatch = Partial<PlaybackPreferences>

export interface SearchHistoryEntry {
  keyword: string
  lastUsedAt: string
}

export interface PlaybackIdentity {
  siteId: string
  videoId: string
  sourceIndex: number
  episodeIndex: number
}

export interface PlaybackProgressInput extends PlaybackIdentity {
  siteName: string
  videoTitle: string
  sourceName: string
  episodeTitle: string
  positionSeconds: number
  durationSeconds: number
  ended?: boolean
}

export interface PlaybackHistoryEntry extends PlaybackIdentity {
  id: string
  siteName: string
  videoTitle: string
  sourceName: string
  episodeTitle: string
  positionSeconds: number
  durationSeconds: number
  updatedAt: string
  completed: boolean
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function cleanString(value: unknown, maxLength: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback
  return value.trim().slice(0, maxLength)
}

function cleanIndex(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10000
    ? value
    : undefined
}

function cleanTimestamp(value: unknown): string {
  if (typeof value !== 'string') return new Date(0).toISOString()
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : new Date(0).toISOString()
}

export function clampForwardBufferSeconds(value: unknown): number {
  return Math.round(
    clamp(
      finiteNumber(value, DEFAULT_FORWARD_BUFFER_SECONDS),
      MIN_FORWARD_BUFFER_SECONDS,
      MAX_FORWARD_BUFFER_SECONDS
    )
  )
}

export function defaultPlaybackPreferences(): PlaybackPreferences {
  return {
    playbackRate: 1,
    volume: 1,
    muted: false,
    forwardBufferSeconds: DEFAULT_FORWARD_BUFFER_SECONDS,
    danmakuEnabled: true,
    danmakuOpacity: 0.85,
    danmakuFontScale: 1,
    danmakuSpeed: 1,
    danmakuDisplayArea: 0.5,
    danmakuPosition: 'top',
    danmakuBlockedModes: [],
    danmakuServers: []
  }
}

function normalizeDanmakuDisplayArea(value: unknown, fallback: number): number {
  // Older releases offered 1/4 screen and full screen. Move them to the
  // nearest new option instead of resetting the whole preference set.
  if (value === 0.25) return 0.2
  if (value === 1) return 0.5
  return (DANMAKU_DISPLAY_AREAS as readonly number[]).includes(value as number)
    ? value as number
    : fallback
}

function normalizeDanmakuPosition(value: unknown, fallback: DanmakuPosition): DanmakuPosition {
  return DANMAKU_POSITIONS.includes(value as DanmakuPosition) ? value as DanmakuPosition : fallback
}

export function normalizePlaybackPreferences(raw: unknown): PlaybackPreferences {
  const defaults = defaultPlaybackPreferences()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults
  const record = raw as Record<string, unknown>
  return {
    playbackRate: clamp(finiteNumber(record.playbackRate, defaults.playbackRate), 0.25, 4),
    volume: clamp(finiteNumber(record.volume, defaults.volume), 0, 1),
    muted: typeof record.muted === 'boolean' ? record.muted : defaults.muted,
    forwardBufferSeconds: clampForwardBufferSeconds(record.forwardBufferSeconds),
    danmakuEnabled: typeof record.danmakuEnabled === 'boolean' ? record.danmakuEnabled : defaults.danmakuEnabled,
    danmakuOpacity: clamp(finiteNumber(record.danmakuOpacity, defaults.danmakuOpacity), 0.1, 1),
    danmakuFontScale: clamp(finiteNumber(record.danmakuFontScale, defaults.danmakuFontScale), 0.7, 1.6),
    danmakuSpeed: clamp(finiteNumber(record.danmakuSpeed, defaults.danmakuSpeed), 0.5, 2),
    danmakuDisplayArea: normalizeDanmakuDisplayArea(record.danmakuDisplayArea, defaults.danmakuDisplayArea),
    danmakuPosition: normalizeDanmakuPosition(record.danmakuPosition, defaults.danmakuPosition),
    danmakuBlockedModes: danmakuModesFrom(record.danmakuBlockedModes) ?? defaults.danmakuBlockedModes,
    danmakuServers: danmakuServersFrom(record.danmakuServers) ?? defaults.danmakuServers
  }
}

export function applyPlaybackPreferencesPatch(
  current: PlaybackPreferences,
  patch: PlaybackPreferencesPatch
): PlaybackPreferences {
  if (!patch || typeof patch !== 'object') return current
  return normalizePlaybackPreferences({
    playbackRate: patch.playbackRate ?? current.playbackRate,
    volume: patch.volume ?? current.volume,
    muted: patch.muted ?? current.muted,
    forwardBufferSeconds: patch.forwardBufferSeconds ?? current.forwardBufferSeconds,
    danmakuEnabled: patch.danmakuEnabled ?? current.danmakuEnabled,
    danmakuOpacity: patch.danmakuOpacity ?? current.danmakuOpacity,
    danmakuFontScale: patch.danmakuFontScale ?? current.danmakuFontScale,
    danmakuSpeed: patch.danmakuSpeed ?? current.danmakuSpeed,
    danmakuDisplayArea: patch.danmakuDisplayArea ?? current.danmakuDisplayArea,
    danmakuPosition: patch.danmakuPosition ?? current.danmakuPosition,
    danmakuBlockedModes: patch.danmakuBlockedModes ?? current.danmakuBlockedModes,
    danmakuServers: patch.danmakuServers ?? current.danmakuServers
  })
}

function searchIdentity(keyword: string): string {
  return keyword.toLocaleLowerCase()
}

export function normalizeSearchHistory(raw: unknown): SearchHistoryEntry[] {
  if (!Array.isArray(raw)) return []
  const byKeyword = new Map<string, SearchHistoryEntry>()
  for (const value of raw) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const record = value as Record<string, unknown>
    const keyword = cleanString(record.keyword, 200)
    if (!keyword) continue
    const entry = { keyword, lastUsedAt: cleanTimestamp(record.lastUsedAt) }
    const key = searchIdentity(keyword)
    const previous = byKeyword.get(key)
    if (!previous || Date.parse(entry.lastUsedAt) > Date.parse(previous.lastUsedAt)) {
      byKeyword.set(key, entry)
    }
  }
  return [...byKeyword.values()]
    .sort((lhs, rhs) => Date.parse(rhs.lastUsedAt) - Date.parse(lhs.lastUsedAt))
    .slice(0, SEARCH_HISTORY_LIMIT)
}

export function recordSearchHistory(
  current: SearchHistoryEntry[],
  rawKeyword: string,
  now = new Date()
): SearchHistoryEntry[] {
  const keyword = cleanString(rawKeyword, 200)
  if (!keyword) return normalizeSearchHistory(current)
  const next = normalizeSearchHistory(current).filter(
    (entry) => searchIdentity(entry.keyword) !== searchIdentity(keyword)
  )
  next.unshift({ keyword, lastUsedAt: now.toISOString() })
  return next.slice(0, SEARCH_HISTORY_LIMIT)
}

export function removeSearchHistoryEntry(
  current: SearchHistoryEntry[],
  rawKeyword: string
): SearchHistoryEntry[] {
  const keyword = cleanString(rawKeyword, 200)
  return normalizeSearchHistory(current).filter(
    (entry) => searchIdentity(entry.keyword) !== searchIdentity(keyword)
  )
}

export function playbackKey(identity: PlaybackIdentity): string {
  return JSON.stringify([
    identity.siteId,
    identity.videoId,
    identity.sourceIndex,
    identity.episodeIndex
  ])
}

export function isPlaybackComplete(positionSeconds: number, durationSeconds: number, ended = false): boolean {
  if (ended) return true
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return false
  if (!Number.isFinite(positionSeconds) || positionSeconds < 0) return false
  const endWindow = Math.min(30, durationSeconds * 0.05)
  return positionSeconds >= durationSeconds - endWindow
}

export function resumePositionForEntry(entry: PlaybackHistoryEntry): number {
  if (entry.completed) return 0
  const upperBound = entry.durationSeconds > 0 ? entry.durationSeconds : Number.MAX_SAFE_INTEGER
  return clamp(entry.positionSeconds, 0, upperBound)
}

export function normalizePlaybackHistory(raw: unknown): PlaybackHistoryEntry[] {
  if (!Array.isArray(raw)) return []
  const byId = new Map<string, PlaybackHistoryEntry>()
  for (const value of raw) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const record = value as Record<string, unknown>
    const siteId = cleanString(record.siteId, 2048)
    const videoId = cleanString(record.videoId, 200)
    const sourceIndex = cleanIndex(record.sourceIndex)
    const episodeIndex = cleanIndex(record.episodeIndex)
    if (!siteId || !videoId || sourceIndex === undefined || episodeIndex === undefined) continue
    const identity = { siteId, videoId, sourceIndex, episodeIndex }
    const id = playbackKey(identity)
    const durationSeconds = clamp(finiteNumber(record.durationSeconds, 0), 0, 365 * 24 * 3600)
    const positionSeconds = clamp(
      finiteNumber(record.positionSeconds, 0),
      0,
      durationSeconds > 0 ? durationSeconds : 365 * 24 * 3600
    )
    const entry: PlaybackHistoryEntry = {
      ...identity,
      id,
      siteName: cleanString(record.siteName, 300, '未知来源'),
      videoTitle: cleanString(record.videoTitle, 300, '未命名影片'),
      sourceName: cleanString(record.sourceName, 300, '默认线路'),
      episodeTitle: cleanString(record.episodeTitle, 300, `选集 ${episodeIndex + 1}`),
      positionSeconds,
      durationSeconds,
      updatedAt: cleanTimestamp(record.updatedAt),
      completed:
        record.completed === true || isPlaybackComplete(positionSeconds, durationSeconds)
    }
    const previous = byId.get(id)
    if (!previous || Date.parse(entry.updatedAt) > Date.parse(previous.updatedAt)) byId.set(id, entry)
  }
  return [...byId.values()]
    .sort((lhs, rhs) => Date.parse(rhs.updatedAt) - Date.parse(lhs.updatedAt))
    .slice(0, PLAYBACK_HISTORY_LIMIT)
}

export function upsertPlaybackProgress(
  current: PlaybackHistoryEntry[],
  input: PlaybackProgressInput,
  now = new Date()
): PlaybackHistoryEntry[] {
  const identity: PlaybackIdentity = {
    siteId: cleanString(input.siteId, 2048),
    videoId: cleanString(input.videoId, 200),
    sourceIndex: cleanIndex(input.sourceIndex) ?? -1,
    episodeIndex: cleanIndex(input.episodeIndex) ?? -1
  }
  if (!identity.siteId || !identity.videoId || identity.sourceIndex < 0 || identity.episodeIndex < 0) {
    return normalizePlaybackHistory(current)
  }
  const id = playbackKey(identity)
  const durationSeconds = clamp(finiteNumber(input.durationSeconds, 0), 0, 365 * 24 * 3600)
  const positionSeconds = clamp(
    finiteNumber(input.positionSeconds, 0),
    0,
    durationSeconds > 0 ? durationSeconds : 365 * 24 * 3600
  )
  const entry: PlaybackHistoryEntry = {
    ...identity,
    id,
    siteName: cleanString(input.siteName, 300, '未知来源'),
    videoTitle: cleanString(input.videoTitle, 300, '未命名影片'),
    sourceName: cleanString(input.sourceName, 300, '默认线路'),
    episodeTitle: cleanString(input.episodeTitle, 300, `选集 ${identity.episodeIndex + 1}`),
    positionSeconds,
    durationSeconds,
    updatedAt: now.toISOString(),
    completed: isPlaybackComplete(positionSeconds, durationSeconds, input.ended === true)
  }
  const next = normalizePlaybackHistory(current).filter((item) => item.id !== id)
  next.unshift(entry)
  return next.slice(0, PLAYBACK_HISTORY_LIMIT)
}

export function removePlaybackHistoryEntry(
  current: PlaybackHistoryEntry[],
  id: string
): PlaybackHistoryEntry[] {
  return normalizePlaybackHistory(current).filter((entry) => entry.id !== id)
}
