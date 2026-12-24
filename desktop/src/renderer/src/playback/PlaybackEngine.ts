/**
 * PlaybackEngine abstraction: the UI and playlist logic depend only on this
 * interface, so a future native libmpv engine can replace or complement the
 * HTML5 engine without touching app state, episode switching or controls.
 *
 * Phase 1 ships Html5PlaybackEngine (HTML5 video + hls.js). The libmpv route
 * stays behind this interface and is intentionally not advertised as
 * available yet (see desktop/docs/playback-engine.md).
 */

import type { BufferedRange } from '../../../core/bufferedRanges'
import type { MediaFormat } from '../../../core/media'
import type { PlayerChromePlaybackState } from '../../../core/playerChrome'

export type PlaybackState = PlayerChromePlaybackState

export interface PlaybackLoadRequest {
  url: string
  format: MediaFormat
  title?: string
  /** Restored only after metadata is ready; a user seek cancels it. */
  startPosition?: number
  playbackRate?: number
  volume?: number
  muted?: boolean
  forwardBufferSeconds?: number
  /** Live streams have no seekable timeline; the engine disables seek and rate. */
  isLive?: boolean
}

export interface PlaybackSnapshot {
  engineId: string
  state: PlaybackState
  /** Playback can be requested even when the element is waiting for data. */
  wantsPlay: boolean
  /** Recent player throughput in bytes/s. Native video may not expose it. */
  downloadHistory?: readonly number[]
  isLive: boolean
  currentTime: number
  duration: number
  volume: number
  muted: boolean
  playbackRate: number
  /** All currently buffered media intervals, including disjoint ranges. */
  bufferedRanges: BufferedRange[]
  bufferedEnd: number
  error?: string
}

export interface PlaybackEngineCapabilities {
  engineId: string
  label: string
  available: boolean
  directFormats: string[]
  notes: string[]
  unavailableReason?: string
}

export interface PlaybackEngine {
  readonly id: string
  readonly label: string
  capabilities(): PlaybackEngineCapabilities
  /** Mount the engine's rendering surface inside `host`. */
  attach(host: HTMLElement): void
  load(request: PlaybackLoadRequest | (() => Promise<PlaybackLoadRequest | undefined>), autoplay?: boolean): Promise<void>
  play(): Promise<void>
  pause(): void
  seek(seconds: number): void
  seekBy(deltaSeconds: number): void
  setVolume(volume: number): void
  setMuted(muted: boolean): void
  setRate(rate: number): void
  setForwardBufferSeconds(seconds: number): void
  retry(): Promise<void>
  snapshot(): PlaybackSnapshot
  subscribe(listener: (snapshot: PlaybackSnapshot) => void): () => void
  destroy(): void
}

export const PLANNED_MPV_CAPABILITIES: PlaybackEngineCapabilities = {
  engineId: 'mpv',
  label: 'libmpv（后续阶段）',
  available: false,
  directFormats: [],
  notes: [
    '后续阶段通过 libmpv 原生嵌入或受控 mpv 进程支持 MKV/ASS 等格式',
    '当前阶段未接入 libmpv，界面不会将 MKV/ASS 标记为可播放'
  ],
  unavailableReason: 'libmpv 引擎尚未接入，当前提供 HTML5 + hls.js + mpegts.js 播放 MP4/M3U8/FLV'
}
