/**
 * HTML5 <video> + hls.js + mpegts.js PlaybackEngine implementation.
 *
 * Supported:
 *  - direct MP4/MOV/M4V over HTTP(S)
 *  - HLS (.m3u8) through hls.js (Chromium MSE) or native HLS when available
 *  - HTTP-FLV (.flv) through mpegts.js (Chromium MSE transmuxing)
 *
 * Explicitly unsupported (shown as errors, never faked):
 *  - MKV, AVI, TS, WebM etc. containers
 *  - ASS/SSA bitmap/styled subtitle rendering (no subtitle layer yet)
 *  - iframe/HTML player pages
 */

import Hls, { ErrorData as HlsErrorData, Events as HlsEvents } from 'hls.js'
import { readBufferedRanges } from '../../../core/bufferedRanges'
import mpegts from 'mpegts.js'
import type { MediaFormat } from '../../../core/media'
import { RemuxedMp4Transport } from './RemuxedMp4Transport'
import { clampForwardBufferSeconds } from '../../../core/playbackHistory'
import {
  PlaybackEngine,
  PlaybackEngineCapabilities,
  PlaybackLoadRequest,
  PlaybackSnapshot,
  PlaybackState
} from './PlaybackEngine'

const LOAD_TIMEOUT_MS = 20_000

function describeFlvError(errorType: string, errorDetail: string, info?: unknown): string {
  const code =
    info && typeof info === 'object' && 'code' in info && typeof (info as { code?: unknown }).code === 'number'
      ? (info as { code: number }).code
      : undefined
  const statusSuffix = code ? ` (HTTP ${code})` : ''
  if (errorType === mpegts.ErrorTypes.NETWORK_ERROR) {
    return `FLV 网络错误：${errorDetail || '连接中断'}${statusSuffix}`
  }
  if (errorType === mpegts.ErrorTypes.MEDIA_ERROR) {
    return `FLV 解码错误：${errorDetail || '不支持的视频或音频编码'}`
  }
  return `FLV 播放错误：${errorDetail || errorType || '未知错误'}${statusSuffix}`
}

function describeMediaError(mediaError: MediaError | null): string {
  if (!mediaError) return '播放失败：未知媒体错误'
  switch (mediaError.code) {
    case 1:
      return '播放被中止'
    case 2:
      return '播放失败：网络读取媒体时出错'
    case 3:
      return '播放失败：媒体解码出错（当前 HTML5 引擎可能不支持该视频编码）'
    case 4:
      return '当前 HTML5 引擎无法播放此媒体（可能是 MKV/ASS 或 Chromium 不支持的编码/容器，后续需 libmpv 引擎支持）'
    default:
      return `播放失败：${mediaError.message || '未知错误'}`
  }
}

function describeHlsError(data: HlsErrorData): string {
  const detail = data.details ? String(data.details) : '未知错误'
  switch (data.type) {
    case Hls.ErrorTypes.NETWORK_ERROR:
      return `HLS 网络错误：${detail}${data.response?.code ? ` (HTTP ${data.response.code})` : ''}`
    case Hls.ErrorTypes.MEDIA_ERROR:
      return `HLS 解码错误：${detail}`
    case Hls.ErrorTypes.KEY_SYSTEM_ERROR:
      return `HLS 加密/密钥错误：${detail}`
    default:
      return `HLS 播放错误：${detail}`
  }
}

export class Html5PlaybackEngine implements PlaybackEngine {
  readonly id = 'html5'
  readonly label = 'HTML5 + hls.js + mpegts.js'

  private host: HTMLElement | null = null
  private video: HTMLVideoElement | null = null
  private hls: Hls | null = null
  private flvPlayer: mpegts.Player | null = null
  private remux: RemuxedMp4Transport | null = null
  private listeners = new Set<(snapshot: PlaybackSnapshot) => void>()
  private currentRequest: PlaybackLoadRequest | null = null
  private pendingSeek: number | null = null
  private forwardBufferSeconds = 30
  private state: PlaybackState = 'idle'
  private errorMessage: string | undefined
  private loadSettle: {
    resolve: () => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
    settled: boolean
  } | null = null
  private visibilityListener: (() => void) | null = null
  private snapshotValue: PlaybackSnapshot = {
    engineId: 'html5',
    state: 'idle',
    isLive: false,
    currentTime: 0,
    duration: 0,
    volume: 1,
    muted: false,
    playbackRate: 1,
    bufferedRanges: [],
    bufferedEnd: 0
  }

  /** Read-only access for media-time overlays such as the danmaku canvas. */
  getMediaElement(): HTMLVideoElement | null {
    return this.video
  }

  capabilities(): PlaybackEngineCapabilities {
    return {
      engineId: this.id,
      label: this.label,
      available: true,
      directFormats: ['MP4', 'M4V', 'MOV', 'M3U8', 'FLV', 'MKV'],
      notes: [
        '支持 Chromium 可解码的 MP4、HLS（M3U8）与 HTTP-FLV 直播/点播流',
        '夸克 MKV 中的 H.264/AAC 经主进程 FFmpeg 无损转封装为 fMP4，不重新编码',
        'MKV 内嵌 ASS/SSA 字幕与额外音轨暂不显示；其他编码仍需原生播放引擎',
        'iframe/HTML 播放页不支持'
      ]
    }
  }

  attach(host: HTMLElement): void {
    if (this.host === host && this.video) return
    this.detachVisual()
    this.host = host
    const video = document.createElement('video')
    video.className = 'playback-video'
    video.playsInline = true
    video.preload = 'metadata'
    video.controls = false
    video.style.width = '100%'
    video.style.height = '100%'
    video.style.background = '#000'
    video.style.display = 'block'
    video.setAttribute('data-engine', 'html5')
    this.video = video

    const update = () => {
      this.applyPendingSeek()
      this.emit()
    }
    video.addEventListener('loadedmetadata', update)
    video.addEventListener('durationchange', update)
    video.addEventListener('timeupdate', update)
    video.addEventListener('progress', update)
    video.addEventListener('seeked', update)
    video.addEventListener('emptied', update)
    video.addEventListener('canplay', update)
    video.addEventListener('playing', () => {
      this.state = 'playing'
      this.errorMessage = undefined
      this.emit()
    })
    video.addEventListener('pause', () => {
      if (this.state !== 'ended' && this.state !== 'error') {
        this.state = 'paused'
      }
      this.emit()
    })
    video.addEventListener('waiting', () => {
      if (this.state === 'playing' || this.state === 'ready') {
        this.state = 'buffering'
        this.emit()
      }
    })
    video.addEventListener('ended', () => {
      this.state = 'ended'
      this.emit()
    })
    video.addEventListener('ratechange', update)
    video.addEventListener('volumechange', update)
    video.addEventListener('error', () => {
      if (this.hls || this.flvPlayer || this.remux) return // MSE transports report their own detailed errors
      this.fail(describeMediaError(video.error))
    })

    host.appendChild(video)
    this.visibilityListener = () => {
      if (document.hidden && this.video && !this.video.paused) {
        // Keep playing in background like a desktop media player; just refresh snapshot.
        this.emit()
      }
    }
    document.addEventListener('visibilitychange', this.visibilityListener)
  }

  private applyPendingSeek(): void {
    const video = this.video
    const target = this.pendingSeek
    if (!video || target === null || video.readyState < 1) return
    const duration = video.duration
    if (!Number.isFinite(duration) || duration <= 0) return
    this.pendingSeek = null
    try {
      video.currentTime = Math.min(Math.max(0, target), duration)
    } catch {
      // A later metadata/canplay event can still apply the one-time restore.
      this.pendingSeek = target
    }
  }

  private destroyTransports(): void {
    if (this.remux) {
      this.remux.destroy()
      this.remux = null
    }
    if (this.hls) {
      try {
        this.hls.destroy()
      } catch {
        // ignore
      }
      this.hls = null
    }
    if (this.flvPlayer) {
      try {
        this.flvPlayer.pause()
        this.flvPlayer.unload()
        this.flvPlayer.detachMediaElement()
        this.flvPlayer.destroy()
      } catch {
        // ignore
      }
      this.flvPlayer = null
    }
  }

  private detachVisual(): void {
    if (this.visibilityListener) {
      document.removeEventListener('visibilitychange', this.visibilityListener)
      this.visibilityListener = null
    }
    this.destroyTransports()
    if (this.video) {
      try {
        this.video.pause()
        this.video.removeAttribute('src')
        this.video.load()
      } catch {
        // ignore
      }
      this.video.remove()
      this.video = null
    }
  }

  private settleLoad(success: boolean, error?: Error): void {
    const settle = this.loadSettle
    if (!settle) return
    this.loadSettle = null
    clearTimeout(settle.timer)
    if (success) settle.resolve()
    else settle.reject(error ?? new Error('加载失败'))
  }

  private fail(message: string): void {
    this.errorMessage = message
    this.state = 'error'
    this.settleLoad(false, new Error(message))
    this.emit()
  }

  async load(request: PlaybackLoadRequest): Promise<void> {
    const video = this.video
    if (!video) throw new Error('播放器尚未挂载')
    // Tear down previous transport.
    this.destroyTransports()
    this.settleLoad(false, new Error('已切换播放地址'))
    this.currentRequest = request
    this.errorMessage = undefined
    this.state = 'loading'
    const startPosition =
      typeof request.startPosition === 'number' && Number.isFinite(request.startPosition)
        ? Math.max(0, request.startPosition)
        : 0
    // Writing currentTime=0 can emit a real seeking event for MP4 edit lists.
    // From-zero playback needs no restore; only positive history positions seek.
    this.pendingSeek = startPosition > 0 ? startPosition : null
    this.setForwardBufferSeconds(request.forwardBufferSeconds ?? 30)
    video.defaultPlaybackRate = request.playbackRate ?? 1
    video.playbackRate = request.playbackRate ?? 1
    video.volume = Math.min(1, Math.max(0, request.volume ?? 1))
    video.muted = request.muted ?? false
    this.emit()

    const format: MediaFormat = request.format
    if (format.kind === 'unsupported') {
      this.fail(format.reason)
      throw new Error(format.reason)
    }

    video.pause()
    video.removeAttribute('src')
    try {
      video.load()
    } catch {
      // ignore
    }

    if (format.kind === 'remux') {
      this.pendingSeek = null
      const remux = new RemuxedMp4Transport(video, request.url, {
        onReady: () => {
          if (this.remux !== remux) return
          if (this.state === 'loading' || this.state === 'buffering') this.state = 'ready'
          this.emit()
        },
        onError: (message) => {
          if (this.remux === remux) this.fail(message)
        }
      })
      this.remux = remux
      remux.setForwardBufferSeconds(this.forwardBufferSeconds)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          remux.load(startPosition, false),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              if (this.remux !== remux) return
              this.destroyTransports()
              const error = new Error('MKV 媒体探测或首段加载超时，请检查网络后重试')
              this.fail(error.message)
              reject(error)
            }, 60_000)
          })
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
      return
    }

    if (format.kind === 'flv') {
      if (!mpegts.isSupported()) {
        const message = '当前 Chromium 环境不支持 HTTP-FLV 播放（MSE 不可用）'
        this.fail(message)
        throw new Error(message)
      }
      const isLive = request.isLive ?? true
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.flvPlayer === player) {
            this.destroyTransports()
            this.fail('FLV 直播流加载超时，请检查网络或切换线路')
          }
        }, LOAD_TIMEOUT_MS)
        this.loadSettle = {
          resolve: () => resolve(),
          reject: (error: Error) => reject(error),
          timer,
          settled: false
        }
        const player = mpegts.createPlayer(
          {
            type: 'flv',
            isLive,
            cors: true,
            url: request.url
          },
          {
            enableWorker: false,
            enableStashBuffer: false,
            stashInitialSize: 128,
            liveBufferLatencyChasing: isLive,
            liveBufferLatencyMaxLatency: 3.5,
            liveBufferLatencyMinRemain: 0.8
          }
        )
        this.flvPlayer = player

        const cleanupReady = () => {
          video.removeEventListener('loadedmetadata', onReady)
          video.removeEventListener('canplay', onReady)
        }
        const onReady = () => {
          if (this.flvPlayer !== player) return
          cleanupReady()
          if (this.state === 'loading' || this.state === 'buffering') {
            this.state = 'ready'
            this.emit()
          }
          this.settleLoad(true)
        }
        video.addEventListener('loadedmetadata', onReady)
        video.addEventListener('canplay', onReady)

        player.on(mpegts.Events.ERROR, (errorType: string, errorDetail: string, info?: unknown) => {
          if (this.flvPlayer !== player) return
          cleanupReady()
          const message = describeFlvError(errorType, errorDetail, info)
          this.destroyTransports()
          this.fail(message)
        })

        player.attachMediaElement(video)
        player.load()
      })
      return
    }

    if (format.kind === 'm3u8') {
      if (Hls.isSupported()) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.fail('HLS 清单加载超时，请检查网络或切换线路')
          }, LOAD_TIMEOUT_MS)
          this.loadSettle = {
            resolve: () => resolve(),
            reject: (error: Error) => reject(error),
            timer,
            settled: false
          }
          const hls = new Hls({
            enableWorker: true,
            maxBufferLength: this.forwardBufferSeconds,
            lowLatencyMode: false,
            backBufferLength: 30,
            manifestLoadingTimeOut: 15_000,
            levelLoadingTimeOut: 15_000,
            fragLoadingTimeOut: 20_000
          })
          this.hls = hls
          hls.on(HlsEvents.MEDIA_ATTACHED, () => {
            hls.loadSource(request.url)
          })
          hls.on(HlsEvents.MANIFEST_PARSED, () => {
            if (this.state === 'loading') {
              this.state = 'ready'
              this.emit()
            }
            this.settleLoad(true)
          })
          hls.on(HlsEvents.FRAG_BUFFERED, () => this.emit())
          hls.on(HlsEvents.ERROR, (_event, data) => {
            if (!data.fatal) return
            const message = describeHlsError(data)
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              // One automatic recovery attempt for media errors.
              try {
                hls.recoverMediaError()
                return
              } catch {
                // fall through to fail
              }
            }
            try {
              hls.destroy()
            } catch {
              // ignore
            }
            if (this.hls === hls) this.hls = null
            this.fail(message)
          })
          hls.attachMedia(video)
        })
        return
      }
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = request.url
      } else {
        const message = '当前 Chromium 环境不支持 HLS 播放（hls.js 初始化失败）'
        this.fail(message)
        throw new Error(message)
      }
    } else {
      video.src = request.url
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail('媒体加载超时，请检查网络或切换线路')
      }, LOAD_TIMEOUT_MS)
      this.loadSettle = {
        resolve: () => resolve(),
        reject: (error: Error) => reject(error),
        timer,
        settled: false
      }
      const onReady = () => {
        if (this.state === 'loading' || this.state === 'buffering') {
          this.state = 'ready'
          this.emit()
        }
        this.settleLoad(true)
      }
      video.addEventListener('loadedmetadata', onReady, { once: true })
      video.addEventListener('canplay', onReady, { once: true })
      video.addEventListener(
        'error',
        () => {
          const message = describeMediaError(video.error)
          this.fail(message)
        },
        { once: true }
      )
    })
  }

  async play(): Promise<void> {
    const video = this.video
    if (!video) throw new Error('播放器尚未挂载')
    if (this.state === 'error') throw new Error(this.errorMessage ?? '播放失败')
    try {
      await video.play()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes('NotAllowedError')) {
        this.state = 'paused'
        this.emit()
        throw new Error('浏览器阻止了自动播放，请点击播放按钮')
      }
      this.fail(`播放失败：${message}`)
      throw error
    }
  }

  pause(): void {
    this.video?.pause()
  }

  private isCurrentStreamLive(video: HTMLVideoElement | null): boolean {
    if (this.currentRequest?.isLive) return true
    if (video && video.readyState >= 1 && !Number.isFinite(video.duration)) return true
    return false
  }

  seek(seconds: number): void {
    this.pendingSeek = null
    const video = this.video
    if (!video || this.isCurrentStreamLive(video)) return
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined
    let target = Math.max(0, seconds)
    if (duration !== undefined) target = Math.min(duration, target)
    if (this.remux) {
      const resume = !video.paused && !video.ended
      this.state = 'buffering'
      this.emit()
      this.remux.seek(target, resume)
      return
    }
    try {
      video.currentTime = target
    } catch {
      // ignore if metadata not loaded yet
    }
    this.emit()
  }

  seekBy(deltaSeconds: number): void {
    const video = this.video
    if (!video || this.isCurrentStreamLive(video)) return
    this.seek((video.currentTime || 0) + deltaSeconds)
  }

  setVolume(volume: number): void {
    if (!this.video) return
    this.video.volume = Math.min(1, Math.max(0, volume))
    this.emit()
  }

  setMuted(muted: boolean): void {
    if (!this.video) return
    this.video.muted = muted
    this.emit()
  }

  setForwardBufferSeconds(seconds: number): void {
    this.forwardBufferSeconds = clampForwardBufferSeconds(seconds)
    if (this.hls) this.hls.config.maxBufferLength = this.forwardBufferSeconds
    this.remux?.setForwardBufferSeconds(this.forwardBufferSeconds)
  }

  setRate(rate: number): void {
    if (!this.video || this.isCurrentStreamLive(this.video)) return
    const clamped = Math.min(4, Math.max(0.25, rate))
    this.video.playbackRate = clamped
    this.emit()
  }

  async retry(): Promise<void> {
    if (!this.currentRequest) throw new Error('没有可重试的播放地址')
    await this.load(this.currentRequest)
    await this.play()
  }

  snapshot(): PlaybackSnapshot {
    const video = this.video
    if (video) {
      const bufferedRanges = readBufferedRanges(video.buffered)
      const bufferedEnd = bufferedRanges.reduce((latest, range) => Math.max(latest, range.end), 0)
      // Keep semantic state in sync with element events even if events were missed.
      let state = this.state
      if (state === 'ready' && !video.paused && video.readyState >= 2) state = 'playing'
      if (state === 'playing' && video.paused && !video.ended && this.errorMessage === undefined) {
        if (video.readyState >= 2) state = 'paused'
      }
      const snapshot: PlaybackSnapshot = {
        engineId: this.id,
        state,
        isLive: this.isCurrentStreamLive(video),
        currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        volume: video.volume,
        muted: video.muted,
        playbackRate: video.playbackRate,
        bufferedRanges,
        bufferedEnd
      }
      if (this.errorMessage) snapshot.error = this.errorMessage
      this.snapshotValue = snapshot
    }
    return this.snapshotValue
  }

  subscribe(listener: (snapshot: PlaybackSnapshot) => void): () => void {
    this.listeners.add(listener)
    listener(this.snapshot())
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    const snapshot = this.snapshot()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch {
        // listener errors should not break playback
      }
    }
  }

  destroy(): void {
    this.pendingSeek = null
    this.settleLoad(false, new Error('播放器已销毁'))
    this.detachVisual()
    this.listeners.clear()
    this.host = null
    this.state = 'idle'
    this.currentRequest = null
  }
}
