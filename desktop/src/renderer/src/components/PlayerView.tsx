import { useCallback, useEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import { toBufferedPercentRanges } from '../../../core/bufferedRanges'
import type { CMSVideoDetail } from '../../../core/cmsModels'
import {
  clampForwardBufferSeconds,
  resumePositionForEntry,
  type PlaybackHistoryEntry,
  type PlaybackPreferences,
  type PlaybackPreferencesPatch,
  type PlaybackProgressInput
} from '../../../core/playbackHistory'
import {
  classifyMediaURL,
  mediaFormatBadge,
  resolveMediaURL,
  type MediaFormat
} from '../../../core/media'
import { huyaEpisodeFormat, huyaEpisodeRoom } from '../../../core/huya'
import { WoggEpisodeURL } from '../../../core/wogg'
import type { DanmakuResult } from '../../../core/danmaku'
import type { AliyunTransferChallengeView, ResolvedPlaybackView, SiteView } from '../../../shared/ipc'
import { DanmakuCanvasRenderer } from '../playback/DanmakuCanvasRenderer'
import { Html5PlaybackEngine } from '../playback/Html5PlaybackEngine'
import {
  PlaybackSnapshot,
  PLANNED_MPV_CAPABILITIES
} from '../playback/PlaybackEngine'
import {
  IMMERSIVE_CONTROLS_HIDE_MS,
  resolvePlayerChrome,
  shouldAutoHideControls
} from '../../../core/playerChrome'
import { PLAYBACK_RATE_OPTIONS } from '../../../shared/settingsCenter'
import { formatTime, toErrorMessage } from '../utils'
import { EpisodeGrid } from './EpisodeGrid'
import { Icon } from './Icon'

interface PlayerViewProps {
  site: SiteView
  detail: CMSVideoDetail
  sourceIndex: number
  episodeIndex: number
  playbackPreferences: PlaybackPreferences
  playbackHistory: PlaybackHistoryEntry[]
  onSaveProgress: (progress: PlaybackProgressInput) => void
  onUpdatePlaybackPreferences: (patch: PlaybackPreferencesPatch) => void
  onBack: () => void
  onNavigate: (sourceIndex: number, episodeIndex: number) => void
}

const STATE_LABELS: Record<PlaybackSnapshot['state'], string> = {
  idle: '空闲',
  loading: '加载中',
  ready: '已就绪',
  playing: '播放中',
  paused: '已暂停',
  buffering: '缓冲中',
  ended: '播放结束',
  error: '播放失败'
}

const PROVIDER_LABELS: Record<string, string> = {
  jsSpider: 'JS Spider',
  androidSpider: 'Android Spider',
  huya: '虎牙',
  quark: '夸克网盘',
  aliyun: '阿里云盘',
  uc: 'UC网盘'
}

function isWoggEpisode(rawURL: string): boolean {
  return WoggEpisodeURL.parse(rawURL) !== undefined
}

function episodeIsPlayable(rawURL: string): boolean {
  return !!huyaEpisodeRoom(rawURL) || isWoggEpisode(rawURL) || resolveMediaURL(rawURL).ok
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.ceil(bytes / 1024)} KB`
}

// Live playback follows Box's live controller behavior: on failure re-resolve a
// fresh temporary URL for the current line, switch to the next line once that
// line keeps failing, and wrap around when the list is exhausted. The budget is
// bounded so a dead room cannot loop forever, and it is restored once the
// stream actually plays again.
const MAX_LIVE_AUTO_STEPS = 6
const SAME_LINE_RETRIES = 2
const LIVE_RETRY_DELAY_MS = 1200

interface LineRef {
  sourceIndex: number
  episodeIndex: number
}

function nextLiveLine(
  detail: CMSVideoDetail,
  sourceIndex: number,
  episodeIndex: number
): LineRef | undefined {
  const flat: LineRef[] = []
  detail.playSources.forEach((item, si) => {
    item.episodes.forEach((_episode, ei) => flat.push({ sourceIndex: si, episodeIndex: ei }))
  })
  if (flat.length === 0) return undefined
  const current = flat.findIndex(
    (item) => item.sourceIndex === sourceIndex && item.episodeIndex === episodeIndex
  )
  if (current < 0) return flat[0]
  return flat[(current + 1) % flat.length]
}

export function PlayerView({
  site,
  detail,
  sourceIndex,
  episodeIndex,
  playbackPreferences,
  playbackHistory,
  onSaveProgress,
  onUpdatePlaybackPreferences,
  onBack,
  onNavigate
}: PlayerViewProps): JSX.Element {
  const engineRef = useRef<Html5PlaybackEngine | null>(null)
  if (!engineRef.current) engineRef.current = new Html5PlaybackEngine()
  const engine = engineRef.current

  const hostRef = useRef<HTMLDivElement>(null)
  const danmakuCanvasRef = useRef<HTMLCanvasElement>(null)
  const danmakuLayerRef = useRef<DanmakuCanvasRenderer | null>(null)
  if (!danmakuLayerRef.current) danmakuLayerRef.current = new DanmakuCanvasRenderer()
  const stageWrapRef = useRef<HTMLDivElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const [snapshot, setSnapshot] = useState<PlaybackSnapshot>(() => engine.snapshot())
  const [localError, setLocalError] = useState<string | undefined>()
  const [retryToken, setRetryToken] = useState(0)
  const [resolvedInfo, setResolvedInfo] = useState<ResolvedPlaybackView | null>(null)
  const [transferChallenge, setTransferChallenge] = useState<AliyunTransferChallengeView | null>(null)
  const [confirmingTransfer, setConfirmingTransfer] = useState(false)
  const transferChallengeRef = useRef<AliyunTransferChallengeView | null>(null)
  const playbackGenerationRef = useRef(0)
  const [resolving, setResolving] = useState(false)
  const [cleaningTemporary, setCleaningTemporary] = useState(false)
  const [cleanupMessage, setCleanupMessage] = useState<string>()
  const [debugLog, setDebugLog] = useState<Array<{ id: number; time: string; message: string }>>([])
  const [videoDimensions, setVideoDimensions] = useState({ width: 0, height: 0 })
  const debugIDRef = useRef(0)
  const dimensionsRef = useRef('')
  const cleanedSessionsRef = useRef(new Set<string>())
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [controlsVisible, setControlsVisible] = useState(true)
  const [hud, setHud] = useState<'play' | 'pause' | null>(null)
  const [danmakuResult, setDanmakuResult] = useState<DanmakuResult | null>(null)
  const [danmakuStatus, setDanmakuStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [danmakuError, setDanmakuError] = useState<string | undefined>()
  const [danmakuRetryToken, setDanmakuRetryToken] = useState(0)
  const [danmakuKeyword, setDanmakuKeyword] = useState('')
  const [danmakuKeywordDraft, setDanmakuKeywordDraft] = useState('')

  // Refs mirror the latest render values for timers and window-level events.
  const isFullscreenRef = useRef(false)
  const snapshotStateRef = useRef<PlaybackSnapshot['state']>('idle')
  const controlsVisibleRef = useRef(true)
  const hideTimerRef = useRef<number | null>(null)
  const hudTimerRef = useRef<number | null>(null)
  const clickTimerRef = useRef<number | null>(null)
  const pointerHeldRef = useRef(false)
  const keyboardFocusRef = useRef(false)
  isFullscreenRef.current = isFullscreen
  snapshotStateRef.current = snapshot.state

  const addDebug = useCallback((message: string) => {
    debugIDRef.current += 1
    const entry = {
      id: debugIDRef.current,
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      message
    }
    setDebugLog((current) => [...current.slice(-79), entry])
  }, [])

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const applyControlsVisible = useCallback((visible: boolean) => {
    if (controlsVisibleRef.current === visible) return
    controlsVisibleRef.current = visible
    setControlsVisible(visible)
  }, [])

  const controlsHaveFocus = useCallback(() => {
    const controls = controlsRef.current
    const active = document.activeElement as HTMLElement | null
    if (!controls || !active || !controls.contains(active)) return false
    // Mouse clicks focus buttons too; only keyboard interaction (Tab, arrow
    // keys on a focused control) or an active select should pin controls open.
    if (active.tagName === 'SELECT') return true
    return keyboardFocusRef.current
  }, [])

  const canAutoHide = useCallback(() => {
    return shouldAutoHideControls({
      elementFullscreen: isFullscreenRef.current,
      playbackState: snapshotStateRef.current,
      controlsFocused: controlsHaveFocus(),
      pointerActive: pointerHeldRef.current
    })
  }, [controlsHaveFocus])

  const scheduleHide = useCallback(() => {
    clearHideTimer()
    if (!canAutoHide()) return
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null
      if (canAutoHide()) applyControlsVisible(false)
    }, IMMERSIVE_CONTROLS_HIDE_MS)
  }, [applyControlsVisible, canAutoHide, clearHideTimer])

  const revealControls = useCallback(() => {
    clearHideTimer()
    applyControlsVisible(true)
    scheduleHide()
  }, [applyControlsVisible, clearHideTimer, scheduleHide])

  const showHud = useCallback((kind: 'play' | 'pause') => {
    setHud(kind)
    if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current)
    hudTimerRef.current = window.setTimeout(() => {
      hudTimerRef.current = null
      setHud(null)
    }, 520)
  }, [])

  useEffect(
    () => () => {
      if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current)
      if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current)
    },
    []
  )

  const source = detail.playSources[sourceIndex] ?? detail.playSources[0]
  const safeSourceIndex = source ? detail.playSources.indexOf(source) : 0
  const episode = source?.episodes[episodeIndex] ?? source?.episodes[0]
  const safeEpisodeIndex = episode && source ? source.episodes.indexOf(episode) : 0
  const historyEntry = playbackHistory.find(
    (entry) =>
      entry.siteId === site.id &&
      entry.videoId === detail.summary.id &&
      entry.sourceIndex === safeSourceIndex &&
      entry.episodeIndex === safeEpisodeIndex
  )
  const resumePosition = historyEntry ? resumePositionForEntry(historyEntry) : 0
  const resumePositionRef = useRef(resumePosition)
  const preferencesRef = useRef(playbackPreferences)
  resumePositionRef.current = resumePosition
  preferencesRef.current = playbackPreferences

  const loadResolvedPlayback = useCallback(async (info: ResolvedPlaybackView, title: string) => {
    const preferences = preferencesRef.current
    await engine.load({
      url: info.url,
      format: info.format,
      title,
      startPosition: resumePositionRef.current,
      playbackRate: preferences.playbackRate,
      volume: preferences.volume,
      muted: preferences.muted,
      forwardBufferSeconds: preferences.forwardBufferSeconds,
      isLive: info.isLive
    })
    await engine.play()
  }, [engine])

  const cancelTransfer = useCallback(async () => {
    const challenge = transferChallengeRef.current
    playbackGenerationRef.current += 1
    transferChallengeRef.current = null
    setTransferChallenge(null)
    setConfirmingTransfer(false)
    setResolving(false)
    setLocalError('已取消，本次未创建临时副本')
    if (challenge) await window.macbox.cloudCancelAliyunTransfer(challenge.challengeID).catch(() => undefined)
  }, [])

  const lastProgressSaveRef = useRef(0)
  const previousPlaybackStateRef = useRef<PlaybackSnapshot['state']>('idle')
  const saveProgress = useCallback(
    (force: boolean, ended = false) => {
      const current = engine.snapshot()
      if (!source || !episode || current.duration <= 0) return
      const now = Date.now()
      if (!force && now - lastProgressSaveRef.current < 5000) return
      lastProgressSaveRef.current = now
      onSaveProgress({
        siteId: site.id,
        siteName: site.name,
        videoId: detail.summary.id,
        videoTitle: detail.summary.name,
        sourceIndex: safeSourceIndex,
        sourceName: source.name,
        episodeIndex: safeEpisodeIndex,
        episodeTitle: episode.title,
        positionSeconds: current.currentTime,
        durationSeconds: current.duration,
        ended: ended || current.state === 'ended'
      })
    },
    [detail.summary.id, detail.summary.name, engine, episode, onSaveProgress, safeEpisodeIndex, safeSourceIndex, site.id, site.name, source]
  )

  useEffect(() => {
    const previous = previousPlaybackStateRef.current
    if (snapshot.state === 'playing') saveProgress(false)
    if (snapshot.state === 'paused' && previous !== 'paused') saveProgress(true)
    if (snapshot.state === 'ended' && previous !== 'ended') saveProgress(true, true)
    previousPlaybackStateRef.current = snapshot.state
  }, [saveProgress, snapshot.currentTime, snapshot.state])

  useEffect(
    () => () => saveProgress(true, previousPlaybackStateRef.current === 'ended'),
    [saveProgress]
  )

  useEffect(() => {
    engine.setForwardBufferSeconds(playbackPreferences.forwardBufferSeconds)
  }, [engine, playbackPreferences.forwardBufferSeconds])

  // Declared before the effects below: the keyboard handler closes over these,
  // and it is registered even on renders that return early without an episode.
  const isHuya = site.compatibility.kind === 'huyaLive'
  const isLiveStream = Boolean(resolvedInfo?.isLive || snapshot.isLive || isHuya)

  // Bounded automatic line switching for live streams.
  const autoStepRef = useRef(0)
  const lineFailuresRef = useRef(0)
  const autoNavRef = useRef(false)
  const advanceTimerRef = useRef<number | null>(null)
  const onNavigateRef = useRef(onNavigate)
  onNavigateRef.current = onNavigate
  const [autoStep, setAutoStep] = useState(0)

  const clearAdvanceTimer = useCallback(() => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current)
      advanceTimerRef.current = null
    }
  }, [])

  const scheduleLiveAdvance = useCallback(() => {
    if (!isHuya) return
    if (autoStepRef.current >= MAX_LIVE_AUTO_STEPS) return
    // Measured Huya CDNs answer intermittently with 403, so re-resolving the same
    // line usually recovers; only move on after repeated failures on that line.
    const retrySameLine = lineFailuresRef.current < SAME_LINE_RETRIES
    const next = retrySameLine
      ? { sourceIndex: safeSourceIndex, episodeIndex: safeEpisodeIndex }
      : nextLiveLine(detail, safeSourceIndex, safeEpisodeIndex)
    if (!next) return
    clearAdvanceTimer()
    advanceTimerRef.current = window.setTimeout(() => {
      advanceTimerRef.current = null
      autoStepRef.current += 1
      autoNavRef.current = true
      lineFailuresRef.current = retrySameLine ? lineFailuresRef.current + 1 : 0
      setAutoStep(autoStepRef.current)
      if (retrySameLine) {
        setRetryToken((value) => value + 1)
      } else {
        onNavigateRef.current(next.sourceIndex, next.episodeIndex)
      }
    }, LIVE_RETRY_DELAY_MS)
  }, [isHuya, detail, safeSourceIndex, safeEpisodeIndex, clearAdvanceTimer])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    engine.attach(host)
    const video = engine.getMediaElement()
    const canvas = danmakuCanvasRef.current
    if (video && canvas) danmakuLayerRef.current?.attach(video, canvas)
    const unsubscribe = engine.subscribe(setSnapshot)
    return () => {
      unsubscribe()
      danmakuLayerRef.current?.destroy()
      void window.macbox.danmakuCancel().catch(() => undefined)
      engine.destroy()
    }
  }, [engine])

  useEffect(() => {
    danmakuLayerRef.current?.setOptions({
      enabled: playbackPreferences.danmakuEnabled,
      opacity: playbackPreferences.danmakuOpacity,
      fontScale: playbackPreferences.danmakuFontScale,
      speed: playbackPreferences.danmakuSpeed,
      displayArea: playbackPreferences.danmakuDisplayArea
    })
  }, [
    playbackPreferences.danmakuEnabled,
    playbackPreferences.danmakuOpacity,
    playbackPreferences.danmakuFontScale,
    playbackPreferences.danmakuSpeed,
    playbackPreferences.danmakuDisplayArea
  ])

  useEffect(() => {
    danmakuLayerRef.current?.setItems(danmakuResult?.comments ?? [])
  }, [danmakuResult])

  useEffect(() => {
    addDebug(`播放状态：${STATE_LABELS[snapshot.state]}`)
  }, [snapshot.state, addDebug])

  useEffect(() => {
    if (!resolvedInfo) return
    addDebug(`播放路线：${resolvedInfo.qualityLabel}`)
    if (resolvedInfo.officialPreviewNotice) addDebug(resolvedInfo.officialPreviewNotice)
    const temporary = resolvedInfo.temporaryPlayback
    if (temporary) {
      addDebug(`临时副本：${temporary.fileName} · ${formatFileSize(temporary.size)} · ${temporary.parentID} · ${temporary.fileID}`)
    }
  }, [resolvedInfo, addDebug])

  useEffect(() => {
    if (cleanupMessage) addDebug(`清理结果：${cleanupMessage}`)
  }, [cleanupMessage, addDebug])

  useEffect(() => {
    if (localError) addDebug(`错误：${localError}`)
  }, [localError, addDebug])

  useEffect(() => {
    const video = hostRef.current?.querySelector('video')
    const width = video?.videoWidth ?? 0
    const height = video?.videoHeight ?? 0
    setVideoDimensions({ width, height })
    const key = width > 0 && height > 0 ? `${width}×${height}` : ''
    if (key && key !== dimensionsRef.current) {
      dimensionsRef.current = key
      addDebug(`实际解码：${key}${Number.isFinite(snapshot.duration) ? ` · ${formatTime(snapshot.duration)}` : ''}`)
    }
  }, [snapshot.state, snapshot.duration, addDebug])

  useEffect(() => {
    const onChange = () => {
      // Element Fullscreen API only: normal window fullscreen must not be
      // mistaken for the immersive player surface.
      const next = Boolean(
        document.fullscreenElement && document.fullscreenElement === stageWrapRef.current
      )
      isFullscreenRef.current = next
      setIsFullscreen(next)
    }
    document.addEventListener('fullscreenchange', onChange)
    onChange()
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // Keep overlay controls usable while paused/loading/errored, and schedule
  // the inactivity fade only while the element is actually fullscreen+playing.
  useEffect(() => {
    if (!isFullscreen || snapshot.state !== 'playing') {
      clearHideTimer()
      applyControlsVisible(true)
      return
    }
    if (controlsVisibleRef.current) scheduleHide()
  }, [isFullscreen, snapshot.state, applyControlsVisible, clearHideTimer, scheduleHide])

  useEffect(() => clearHideTimer, [clearHideTimer])

  // Releasing a drag (for example the seek or volume range) restarts idle timer.
  useEffect(() => {
    const releasePointer = () => {
      if (!pointerHeldRef.current) return
      pointerHeldRef.current = false
      scheduleHide()
    }
    window.addEventListener('pointerup', releasePointer)
    window.addEventListener('pointercancel', releasePointer)
    return () => {
      window.removeEventListener('pointerup', releasePointer)
      window.removeEventListener('pointercancel', releasePointer)
    }
  }, [scheduleHide])

  useEffect(() => {
    if (!episode || !playbackPreferences.danmakuEnabled) {
      setDanmakuStatus('idle')
      setDanmakuError(undefined)
      void window.macbox.danmakuCancel().catch(() => undefined)
      return
    }
    let cancelled = false
    danmakuLayerRef.current?.setItems([])
    setDanmakuResult(null)
    setDanmakuError(undefined)
    setDanmakuStatus('loading')
    const query = {
      title: detail.summary.name,
      episodeNumber: safeEpisodeIndex + 1,
      episodeTitle: episode.title,
      ...(danmakuKeyword.trim() ? { keyword: danmakuKeyword.trim() } : {})
    }
    void window.macbox.danmakuLoad(query)
      .then((result) => {
        if (cancelled) return
        setDanmakuResult(result)
        setDanmakuStatus('ready')
      })
      .catch((error) => {
        if (cancelled) return
        setDanmakuError(toErrorMessage(error))
        setDanmakuStatus('error')
      })
    return () => {
      cancelled = true
      void window.macbox.danmakuCancel().catch(() => undefined)
    }
  }, [
    detail.summary.id,
    detail.summary.name,
    episode?.id,
    episode?.title,
    safeEpisodeIndex,
    playbackPreferences.danmakuEnabled,
    danmakuRetryToken,
    danmakuKeyword
  ])

  const cleanupResolvedSession = useCallback(async (sessionID: string) => {
    if (cleanedSessionsRef.current.has(sessionID)) return
    const result = await window.macbox.cloudCleanupTemporaryPlayback(sessionID)
    cleanedSessionsRef.current.add(sessionID)
    setCleanupMessage(result.message)
    setResolvedInfo((current) => current?.temporaryPlayback?.sessionID === sessionID
      ? { ...current, temporaryPlayback: undefined }
      : current)
  }, [])

  useEffect(() => {
    if (!episode) return
    let cancelled = false
    let ownedTemporarySessionID: string | undefined
    const generation = ++playbackGenerationRef.current
    transferChallengeRef.current = null
    setTransferChallenge(null)
    setConfirmingTransfer(false)
    setLocalError(undefined)
    setResolvedInfo(null)
    setResolving(false)
    setCleanupMessage(undefined)
    // A manual selection (or manual retry) restores the full auto-switch budget;
    // an automatic switch keeps consuming it.
    if (autoNavRef.current) {
      autoNavRef.current = false
    } else {
      autoStepRef.current = 0
      lineFailuresRef.current = 0
      setAutoStep(0)
    }
    const needsResolution =
      isWoggEpisode(episode.rawURL) ||
      site.compatibility.kind === 'huyaLive' ||
      site.compatibility.kind === 'jsSpider' ||
      site.compatibility.kind === 'androidSpider'
    // Watch this attempt only: `armed` skips the snapshot replayed on subscribe,
    // and `cancelled` drops events that arrive after the selection changed.
    // A live stream that reaches `ended` is also a failure: public live URLs are
    // temporary, so the line must be re-resolved instead of staying stopped.
    let armed = false
    const unsubscribe = engine.subscribe((next) => {
      if (cancelled) return
      if (!armed) {
        armed = true
        return
      }
      if (next.state === 'playing') {
        // A stream that plays again restores the full recovery budget.
        autoStepRef.current = 0
        lineFailuresRef.current = 0
        return
      }
      if (next.state === 'error' || (isHuya && next.state === 'ended')) {
        scheduleLiveAdvance()
      }
    })
    const run = async () => {
      try {
        if (needsResolution) {
          setResolving(true)
          const result = await window.macbox.cmsResolvePlayback({
            siteId: site.id,
            rawUrl: episode.rawURL,
            flag: source?.name,
            videoId: detail.summary.id
          })
          ownedTemporarySessionID = result.type === 'playback' ? result.playback.temporaryPlayback?.sessionID : undefined
          if (cancelled || generation !== playbackGenerationRef.current) {
            // Spider IPC rejects stale generations in the main process, so a
            // late response cannot replace or clear the current playback.
            // A late confirmed response is never left orphaned.
            if (result.type === 'playback' && result.playback.temporaryPlayback) {
              void cleanupResolvedSession(result.playback.temporaryPlayback.sessionID).catch(() => undefined)
            }
            return
          }
          if (result.type === 'confirmationRequired') {
            transferChallengeRef.current = result.challenge
            setTransferChallenge(result.challenge)
            return
          }
          setResolvedInfo(result.playback)
          await loadResolvedPlayback(result.playback, episode.title)
        } else {
          const resolved = resolveMediaURL(episode.rawURL)
          const url = resolved.ok ? resolved.url : episode.rawURL
          const format: MediaFormat = resolved.ok
            ? resolved.format
            : ({ kind: 'unsupported', reason: resolved.reason } as const)
          const preferences = preferencesRef.current
          await engine.load({
            url,
            format,
            title: episode.title,
            startPosition: resumePositionRef.current,
            playbackRate: preferences.playbackRate,
            volume: preferences.volume,
            muted: preferences.muted,
            forwardBufferSeconds: preferences.forwardBufferSeconds
          })
          if (cancelled) return
          await engine.play()
        }
      } catch (error) {
        let message = toErrorMessage(error)
        // engine.load can reject before React has rendered the diagnostic node.
        // The local session reference still authorizes immediate exact cleanup.
        if (ownedTemporarySessionID && !cleanedSessionsRef.current.has(ownedTemporarySessionID)) {
          try {
            await cleanupResolvedSession(ownedTemporarySessionID)
          } catch (cleanupError) {
            message = `${message}；临时副本清理失败：${toErrorMessage(cleanupError)}`
          }
        }
        if (!cancelled && generation === playbackGenerationRef.current) {
          setLocalError(message)
          scheduleLiveAdvance()
        }
      } finally {
        if (!cancelled && generation === playbackGenerationRef.current) setResolving(false)
      }
    }
    void run()
    return () => {
      cancelled = true
      playbackGenerationRef.current += 1
      const pending = transferChallengeRef.current
      transferChallengeRef.current = null
      if (pending) void window.macbox.cloudCancelAliyunTransfer(pending.challengeID).catch(() => undefined)
      unsubscribe()
      clearAdvanceTimer()
      void window.macbox.cmsClearSpiderPlayback().catch(() => undefined)
    }
  }, [
    engine,
    site.id,
    site.compatibility.kind,
    detail.summary.id,
    source?.id,
    source?.name,
    episode?.id,
    episode?.rawURL,
    retryToken,
    loadResolvedPlayback,
    cleanupResolvedSession
  ])

  const confirmTransfer = async () => {
    const challenge = transferChallengeRef.current
    if (!challenge || confirmingTransfer || !episode) return
    const generation = playbackGenerationRef.current
    const rawURL = episode.rawURL
    const title = episode.title
    setConfirmingTransfer(true)
    setLocalError(undefined)
    let ownedTemporarySessionID: string | undefined
    try {
      const playback = await window.macbox.cloudConfirmAliyunTransfer({
        challengeID: challenge.challengeID,
        siteId: site.id,
        rawUrl: rawURL
      })
      ownedTemporarySessionID = playback.temporaryPlayback?.sessionID
      if (generation !== playbackGenerationRef.current || transferChallengeRef.current?.challengeID !== challenge.challengeID) {
        if (playback.temporaryPlayback) {
          await cleanupResolvedSession(playback.temporaryPlayback.sessionID).catch(() => undefined)
        }
        return
      }
      transferChallengeRef.current = null
      setTransferChallenge(null)
      setResolvedInfo(playback)
      await loadResolvedPlayback(playback, title)
    } catch (error) {
      let message = toErrorMessage(error)
      if (ownedTemporarySessionID && !cleanedSessionsRef.current.has(ownedTemporarySessionID)) {
        try {
          await cleanupResolvedSession(ownedTemporarySessionID)
        } catch (cleanupError) {
          message = `${message}；临时副本清理失败：${toErrorMessage(cleanupError)}`
        }
      }
      if (generation === playbackGenerationRef.current) {
        transferChallengeRef.current = null
        setTransferChallenge(null)
        setLocalError(message)
      }
    } finally {
      if (generation === playbackGenerationRef.current) {
        setConfirmingTransfer(false)
        setResolving(false)
      }
    }
  }

  const cleanupTemporaryPlayback = useCallback(async (): Promise<boolean> => {
    const temporary = resolvedInfo?.temporaryPlayback
    if (!temporary || cleanedSessionsRef.current.has(temporary.sessionID)) return true
    setCleaningTemporary(true)
    setCleanupMessage(undefined)
    try {
      const result = await window.macbox.cloudCleanupTemporaryPlayback(temporary.sessionID)
      cleanedSessionsRef.current.add(temporary.sessionID)
      setResolvedInfo((current) => current?.temporaryPlayback?.sessionID === temporary.sessionID
        ? { ...current, temporaryPlayback: undefined }
        : current)
      setCleanupMessage(result.message)
      return true
    } catch (error) {
      setLocalError(toErrorMessage(error))
      return false
    } finally {
      setCleaningTemporary(false)
    }
  }, [resolvedInfo?.temporaryPlayback])

  // Last-resort cleanup for an unmount initiated outside the player controls.
  // Explicit navigation awaits cleanup below so any failure remains visible.
  useEffect(() => {
    const sessionID = resolvedInfo?.temporaryPlayback?.sessionID
    if (!sessionID) return
    return () => {
      if (cleanedSessionsRef.current.has(sessionID)) return
      void window.macbox.cloudCleanupTemporaryPlayback(sessionID).catch(() => undefined)
    }
  }, [resolvedInfo?.temporaryPlayback?.sessionID])

  useEffect(() => {
    if (snapshot.state === 'ended' && resolvedInfo?.temporaryPlayback && !cleaningTemporary) {
      void cleanupTemporaryPlayback()
    }
  }, [snapshot.state, resolvedInfo?.temporaryPlayback, cleaningTemporary, cleanupTemporaryPlayback])

  const handleBack = async () => {
    if (cleaningTemporary || confirmingTransfer) return
    if (transferChallengeRef.current) await cancelTransfer()
    if (await cleanupTemporaryPlayback()) onBack()
  }

  const navigateAfterCleanup = async (nextSourceIndex: number, nextEpisodeIndex: number) => {
    if (cleaningTemporary || confirmingTransfer) return
    if (transferChallengeRef.current) await cancelTransfer()
    if (await cleanupTemporaryPlayback()) onNavigate(nextSourceIndex, nextEpisodeIndex)
  }

  const togglePlay = () => {
    if (snapshot.state === 'playing') {
      engine.pause()
      showHud('pause')
    } else {
      showHud('play')
      void engine.play().catch((error) => setLocalError(toErrorMessage(error)))
    }
  }

  const toggleMute = () => {
    const muted = !snapshot.muted
    engine.setMuted(muted)
    onUpdatePlaybackPreferences({ muted })
  }

  const toggleFullscreen = () => {
    const el = stageWrapRef.current
    if (!el) return
    if (document.fullscreenElement === el) {
      void document.exitFullscreen().catch(() => undefined)
    } else if (document.fullscreenElement) {
      void document
        .exitFullscreen()
        .then(() => el.requestFullscreen())
        .catch(() => {
          setLocalError('当前环境无法进入全屏')
        })
    } else {
      void el.requestFullscreen().catch(() => {
        setLocalError('当前环境无法进入全屏')
      })
    }
  }

  const handleActivity = () => {
    if (!isFullscreenRef.current) return
    revealControls()
  }

  const handlePointerDown = () => {
    pointerHeldRef.current = true
    keyboardFocusRef.current = false
    if (isFullscreenRef.current) revealControls()
  }

  // IINA-style surface: single click toggles playback, double click toggles
  // fullscreen. Delay the single-click action briefly so a double click does
  // not flash play/pause first.
  const handleStageClick = () => {
    if (clickTimerRef.current !== null) return
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null
      togglePlay()
    }, 190)
  }

  const handleStageDoubleClick = () => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current)
      clickTimerRef.current = null
    }
    toggleFullscreen()
  }

  const handleControlsFocus = () => {
    if (isFullscreenRef.current) revealControls()
  }

  const handleControlsBlur = () => {
    window.setTimeout(() => {
      if (!controlsRef.current?.contains(document.activeElement)) {
        keyboardFocusRef.current = false
      }
      if (isFullscreenRef.current) scheduleHide()
    }, 0)
  }

  const changeVolumeBy = (delta: number) => {
    const volume = Math.min(1, Math.max(0, snapshot.volume + delta))
    engine.setMuted(false)
    engine.setVolume(volume)
    onUpdatePlaybackPreferences({ volume, muted: false })
  }

  const changeEpisode = (delta: number) => {
    if (!source) return
    const nextIndex = safeEpisodeIndex + delta
    if (nextIndex < 0 || nextIndex >= source.episodes.length) return
    void navigateAfterCleanup(safeSourceIndex, nextIndex)
  }

  const selectSource = (index: number) => {
    const nextSource = detail.playSources[index]
    if (!nextSource) return
    const firstPlayable = nextSource.episodes.findIndex((item) =>
      episodeIsPlayable(item.rawURL) ||
      site.compatibility.kind === 'jsSpider' ||
      site.compatibility.kind === 'androidSpider'
    )
    void navigateAfterCleanup(index, firstPlayable >= 0 ? firstPlayable : 0)
  }

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (transferChallenge) {
        if (event.key !== 'Tab') event.preventDefault()
        if (event.key === 'Escape' && !confirmingTransfer) void cancelTransfer()
        return
      }
      const target = event.target as HTMLElement | null
      const activeInControls = Boolean(
        controlsRef.current && target && controlsRef.current.contains(target)
      )
      const activeIsAdjustable = Boolean(
        activeInControls &&
          target &&
          (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      )
      if (event.key === 'Tab' || activeIsAdjustable) keyboardFocusRef.current = true
      if (isFullscreenRef.current) revealControls()
      // Esc must always leave fullscreen, even when a control (for example
      // the speed <select>) still owns focus after a mouse click.
      if (event.key === 'Escape' && (document.fullscreenElement || isFullscreenRef.current)) {
        event.preventDefault()
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => undefined)
        } else {
          isFullscreenRef.current = false
          setIsFullscreen(false)
        }
        return
      }
      const fullscreenToggle =
        isFullscreenRef.current && (event.key === 'f' || event.key === 'F')
      if (
        !fullscreenToggle &&
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      switch (event.key) {
        case ' ':
        case 'k':
        case 'K':
          event.preventDefault()
          togglePlay()
          break
        case 'ArrowLeft':
          if (!isLiveStream) {
            event.preventDefault()
            engine.seekBy(-10)
          }
          break
        case 'ArrowRight':
          if (!isLiveStream) {
            event.preventDefault()
            engine.seekBy(10)
          }
          break
        case 'ArrowUp':
          event.preventDefault()
          changeVolumeBy(0.1)
          break
        case 'ArrowDown':
          event.preventDefault()
          changeVolumeBy(-0.1)
          break
        case 'm':
        case 'M':
          event.preventDefault()
          toggleMute()
          break
        case 'd':
        case 'D':
          event.preventDefault()
          onUpdatePlaybackPreferences({ danmakuEnabled: !preferencesRef.current.danmakuEnabled })
          break
        case 'f':
        case 'F':
          event.preventDefault()
          toggleFullscreen()
          break
        case '[':
          changeEpisode(-1)
          break
        case ']':
          changeEpisode(1)
          break
        case 'Escape':
          void handleBack()
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })

  if (!source || !episode) {
    return (
      <div className="player-view" data-testid="player-view">
        <div className="view-back-row">
          <button type="button" className="btn small ghost back-button" onClick={onBack}>
            <Icon name="chevron-left" size={14} />
            返回详情
          </button>
        </div>
        <div className="banner warn" style={{ marginTop: 14 }}>
          当前详情没有可播放的线路或选集。
        </div>
      </div>
    )
  }

  const isWogg = isWoggEpisode(episode.rawURL)
  const format: MediaFormat =
    resolvedInfo?.format ??
    (isHuya
      ? (huyaEpisodeFormat(episode.rawURL) ?? { kind: 'flv' })
      : isWogg
        ? { kind: 'httpOther' }
        : classifyMediaURL(episode.rawURL))
  const errorText = snapshot.error ?? localError
  const statusText =
    errorText ?? (transferChallenge ? '等待你确认是否创建临时副本' : resolving ? '正在准备播放…' : STATE_LABELS[snapshot.state])
  const engineCaps = engine.capabilities()
  const chrome = resolvePlayerChrome(isFullscreen, controlsVisible)
  const duration = Number.isFinite(snapshot.duration) && snapshot.duration > 0 ? snapshot.duration : 0
  const seekPercent = duration > 0 ? Math.min(100, Math.max(0, (snapshot.currentTime / duration) * 100)) : 0
  const bufferedRanges = toBufferedPercentRanges(snapshot.bufferedRanges, duration)
  const volumePercent = snapshot.muted ? 0 : Math.round(snapshot.volume * 100)
  const seekStyle = { '--value': `${seekPercent}%` } as CSSProperties
  const volumeStyle = { '--value': `${volumePercent}%` } as CSSProperties
  const playing = snapshot.state === 'playing'

  return (
    <div className="player-view" data-testid="player-view" data-resolving={resolving}>
      <div className="player-head">
        <button type="button" className="btn small ghost back-button" onClick={() => void handleBack()} data-testid="player-back">
          <Icon name="chevron-left" size={14} />
          返回详情
        </button>
        <div className="player-head-copy">
          <div className="player-head-title">{detail.summary.name}</div>
          <div className="player-head-meta">
            {site.name} · {source.name} · {episode.title}
          </div>
          {historyEntry && !historyEntry.completed && historyEntry.positionSeconds >= 1 && (
            <div className="resume-note" data-testid="resume-note">
              续播位置 {formatTime(historyEntry.positionSeconds)}
            </div>
          )}
        </div>
      </div>

      {transferChallenge && (
        <div className="modal-backdrop transfer-confirmation-backdrop" data-testid="transfer-confirmation">
          <div className="modal transfer-confirmation" role="dialog" aria-modal="true" aria-labelledby="transfer-confirmation-title">
            <h2 id="transfer-confirmation-title">确认创建一次性临时副本？</h2>
            <p className="transfer-confirmation-lead">官方分享原画当前不可用。只有你确认后，才会为下面这个确切文件创建副本并播放原画：</p>
            <div className="transfer-file">
              <strong data-testid="transfer-file-name">{transferChallenge.fileName}</strong>
              <span data-testid="transfer-file-size">{formatFileSize(transferChallenge.size)} · {transferChallenge.size.toLocaleString('zh-CN')} 字节</span>
            </div>
            <ul className="transfer-confirmation-facts">
              <li>将在你的阿里云盘<strong>根目录只创建这 1 个临时副本</strong>；取消不会创建任何文件。</li>
              <li>将通过已授权的 AList 服务交换仅本次内存使用的 Open OAuth 会话，不会向你展示或保存 Open 令牌。</li>
              <li>播放结束、切集或退出时，通常只普通删除本次新副本；不会清空回收站，也不会删除其他文件。</li>
            </ul>
            <div className="modal-actions transfer-confirmation-actions">
              <button
                type="button"
                className="btn ghost"
                onClick={() => void cancelTransfer()}
                disabled={confirmingTransfer}
                data-testid="cancel-aliyun-transfer"
                autoFocus
              >
                取消，不创建副本
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => void confirmTransfer()}
                disabled={confirmingTransfer}
                data-testid="confirm-aliyun-transfer"
              >
                {confirmingTransfer ? '正在创建并准备播放…' : '确认创建并播放'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isHuya && errorText && (
        <div className="banner warn" data-testid="huya-live-error">
          {autoStep >= MAX_LIVE_AUTO_STEPS
            ? `已自动重试 ${autoStep} 次仍未播放成功，可手动切换线路后重试。`
            : '当前直播线路播放失败，正在自动重新解析地址并切换线路…'}{' '}
          <a href={`https://www.huya.com/${detail.summary.id}`} target="_blank" rel="noreferrer">在虎牙官网观看</a>
        </div>
      )}

      <div className="player-layout">
        <div
          className={`player-stage-wrap${chrome.immersive ? ' is-fullscreen' : ''}${
            chrome.controlsHidden ? ' controls-hidden' : ''
          }`}
          ref={stageWrapRef}
          data-testid="player-stage-wrap"
          data-fullscreen={chrome.immersive ? 'true' : 'false'}
          data-controls-visible={chrome.controlsHidden ? 'false' : 'true'}
          onPointerMove={handleActivity}
          onPointerDown={handlePointerDown}
          onTouchStart={handleActivity}
        >
          <div
            className="player-stage"
            onClick={handleStageClick}
            onDoubleClick={handleStageDoubleClick}
          >
            <div ref={hostRef} style={{ width: '100%', height: '100%' }} data-testid="engine-host" />
            <canvas
              ref={danmakuCanvasRef}
              className="danmaku-canvas"
              aria-hidden="true"
              data-testid="danmaku-canvas"
              data-enabled={playbackPreferences.danmakuEnabled ? 'true' : 'false'}
            />
            <div className="player-stage-top" aria-hidden="true">
              <div className="player-stage-top-title">{detail.summary.name}</div>
              <div className="player-stage-top-sub">
                {source.name} · {episode.title}
              </div>
            </div>
            <div
              className={`player-status-overlay${errorText ? ' error' : ''}`}
              data-testid="player-status"
              data-state={snapshot.state}
            >
              {statusText}
            </div>
            <div className={`player-hud${hud ? ' show' : ''}`} aria-hidden="true">
              <Icon name={hud === 'pause' ? 'pause' : 'play'} size={28} />
            </div>
          </div>
          <div
            className="player-controls"
            ref={controlsRef}
            data-testid="player-controls"
            onFocus={handleControlsFocus}
            onBlur={handleControlsBlur}
          >
            {isLiveStream ? (
              <div className="live-row" data-testid="live-row">
                <span className="live-pill" data-testid="live-badge">
                  <span className="live-dot" aria-hidden="true" />
                  直播
                </span>
                <span className="time-label" data-testid="current-time">
                  {formatTime(snapshot.currentTime)}
                </span>
              </div>
            ) : (
              <div className="seek-row">
                <span className="time-label" data-testid="current-time">
                  {formatTime(snapshot.currentTime)}
                </span>
                <div className="seek-slider-wrap" style={seekStyle}>
                  <div className="seek-track" aria-hidden="true" data-testid="seek-track">
                    {bufferedRanges.map((range) => (
                      <span
                        key={`${range.startPercent}-${range.endPercent}`}
                        className="seek-buffered-range"
                        style={{
                          left: `${range.startPercent}%`,
                          width: `${range.endPercent - range.startPercent}%`
                        }}
                        data-testid="seek-buffered-range"
                        data-start-percent={range.startPercent}
                        data-end-percent={range.endPercent}
                      />
                    ))}
                    <span className="seek-played" data-testid="seek-played" />
                  </div>
                  <input
                    className="seek-slider"
                  type="range"
                  min={0}
                  max={duration}
                  step={0.1}
                  value={Math.min(snapshot.currentTime || 0, snapshot.duration || 0)}
                  onChange={(event) => engine.seek(Number(event.target.value))}
                  aria-label="播放进度"
                  data-testid="seek-slider"
                />
                </div>
                <span className="time-label time-duration">{formatTime(snapshot.duration)}</span>
              </div>
            )}
            <div className="controls-row">
              <div className="transport-controls">
                <button
                  type="button"
                  className="player-btn"
                  disabled={safeEpisodeIndex <= 0}
                  onClick={() => changeEpisode(-1)}
                  title={isHuya ? '上一条线路（[）' : '上一集（[）'}
                  aria-label={isHuya ? '上一条线路' : '上一集'}
                  data-testid="prev-episode"
                >
                  <Icon name="chevron-left" size={17} />
                </button>
                {!isLiveStream && (
                  <button
                    type="button"
                    className="player-btn"
                    onClick={() => engine.seekBy(-10)}
                    title="快退 10 秒（←）"
                    aria-label="快退 10 秒"
                    data-testid="seek-back"
                  >
                    <Icon name="skip-back" size={15} />
                  </button>
                )}
                <button
                  type="button"
                  className="player-btn primary-icon"
                  onClick={togglePlay}
                  title="播放 / 暂停（空格）"
                  aria-label={playing ? '暂停' : '播放'}
                  data-testid="play-pause"
                >
                  <Icon name={playing ? 'pause' : 'play'} size={18} />
                </button>
                {!isLiveStream && (
                  <button
                    type="button"
                    className="player-btn"
                    onClick={() => engine.seekBy(10)}
                    title="快进 10 秒（→）"
                    aria-label="快进 10 秒"
                    data-testid="seek-forward"
                  >
                    <Icon name="skip-forward" size={15} />
                  </button>
                )}
                <button
                  type="button"
                  className="player-btn"
                  disabled={safeEpisodeIndex >= source.episodes.length - 1}
                  onClick={() => changeEpisode(1)}
                  title={isHuya ? '下一条线路（]）' : '下一集（]）'}
                  aria-label={isHuya ? '下一条线路' : '下一集'}
                  data-testid="next-episode"
                >
                  <Icon name="chevron-right" size={17} />
                </button>
                <button
                  type="button"
                  className="player-btn subtle"
                  onClick={() => setRetryToken((value) => value + 1)}
                  title={isLiveStream ? '刷新直播流' : '重新加载'}
                  aria-label="重试"
                  data-testid="retry"
                >
                  <Icon name="retry" size={15} />
                </button>
              </div>
              <div className="volume-group">
                <button
                  type="button"
                  className="player-btn"
                  onClick={toggleMute}
                  aria-label={snapshot.muted ? '取消静音' : '静音'}
                  title={snapshot.muted ? '取消静音（M）' : '静音（M）'}
                  data-testid="mute-toggle"
                >
                  <Icon name={snapshot.muted || snapshot.volume === 0 ? 'volume-mute' : 'volume'} size={16} />
                </button>
                <button
                  type="button"
                  className="player-btn volume-step"
                  onClick={() => changeVolumeBy(-0.1)}
                  aria-label="降低音量"
                  title="降低音量（↓）"
                  data-testid="volume-down"
                >
                  −
                </button>
                <input
                  className="volume-slider"
                  style={volumeStyle}
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={snapshot.muted ? 0 : snapshot.volume}
                  onChange={(event) => {
                    const volume = Number(event.target.value)
                    engine.setMuted(false)
                    engine.setVolume(volume)
                    onUpdatePlaybackPreferences({ volume, muted: false })
                  }}
                  aria-label="音量"
                  data-testid="volume-slider"
                />
                <button
                  type="button"
                  className="player-btn volume-step"
                  onClick={() => changeVolumeBy(0.1)}
                  aria-label="提高音量"
                  title="提高音量（↑）"
                  data-testid="volume-up"
                >
                  +
                </button>
                {!isLiveStream && (
                  <select
                    className="rate-select"
                    value={snapshot.playbackRate}
                    onChange={(event) => {
                      const playbackRate = Number(event.target.value)
                      engine.setRate(playbackRate)
                      onUpdatePlaybackPreferences({ playbackRate })
                    }}
                    aria-label="倍速"
                    title="播放速度"
                    data-testid="rate-select"
                  >
                    {PLAYBACK_RATE_OPTIONS.map((rate) => (
                      <option key={rate} value={rate}>
                        {rate}x
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className={`player-btn danmaku-toggle${playbackPreferences.danmakuEnabled ? ' active' : ''}`}
                  onClick={() => onUpdatePlaybackPreferences({ danmakuEnabled: !playbackPreferences.danmakuEnabled })}
                  aria-pressed={playbackPreferences.danmakuEnabled}
                  title={playbackPreferences.danmakuEnabled ? '关闭弹幕（D）' : '开启弹幕（D）'}
                  data-testid="danmaku-toggle"
                >
                  弹幕
                </button>
                <button
                  type="button"
                  className="player-btn fullscreen-btn"
                  onClick={toggleFullscreen}
                  title="全屏（F）"
                  aria-label={isFullscreen ? '退出全屏' : '全屏'}
                  data-testid="fullscreen-button"
                >
                  <Icon name={isFullscreen ? 'minimize' : 'maximize'} size={15} />
                  <span>{isFullscreen ? '退出全屏' : '全屏'}</span>
                </button>
              </div>
            </div>
            <div className="shortcut-hint" data-testid="player-shortcuts">
              <span>
                <kbd>空格</kbd> 播放/暂停
              </span>
              {!isLiveStream && (
                <span>
                  <kbd>←</kbd>
                  <kbd>→</kbd> 快退/快进 10s
                </span>
              )}
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> 音量
              </span>
              <span>
                <kbd>M</kbd> 静音
              </span>
              <span>
                <kbd>[</kbd>
                <kbd>]</kbd> {isHuya ? '切换线路' : '选集'}
              </span>
              <span>
                <kbd>D</kbd> 弹幕
              </span>
              <span>
                <kbd>F</kbd> 全屏
              </span>
              <span>
                <kbd>Esc</kbd> 返回
              </span>
            </div>
          </div>
        </div>

        <aside className="player-info">
          <div className="player-info-row">
            <span className="player-info-label">播放线路</span>
            <div className="source-tabs">
              {detail.playSources.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  className={`source-tab${index === safeSourceIndex ? ' active' : ''}`}
                  onClick={() => selectSource(index)}
                  data-testid="player-source-tab"
                >
                  {item.name}
                </button>
              ))}
            </div>
          </div>

          <div className="player-info-row">
            <div className="player-info-label-row">
              <span className="player-info-label">{isHuya ? 'CDN 线路' : '选集'}</span>
              <span className="player-info-count">{source.episodes.length}</span>
            </div>
            <EpisodeGrid
              episodes={source.episodes}
              resetKey={`${site.id}:${detail.summary.id}:${safeSourceIndex}`}
              selectedEpisodeIndex={safeEpisodeIndex}
              getPresentation={(item) => {
                const itemWogg = isWoggEpisode(item.rawURL)
                const itemFormat: MediaFormat = isHuya
                  ? (huyaEpisodeFormat(item.rawURL) ?? { kind: 'flv' })
                  : classifyMediaURL(item.rawURL)
                const playable = itemWogg || itemFormat.kind !== 'unsupported'
                return {
                  playable,
                  tooltip: itemWogg
                    ? '云盘公开分享选集，播放时解析临时播放地址'
                    : playable
                      ? isHuya ? '观看虎牙直播' : item.rawURL
                      : itemFormat.reason
                }
              }}
              onSelect={(index) => void navigateAfterCleanup(safeSourceIndex, index)}
              buttonTestId="player-episode-button"
              gridTestId="player-episode-grid"
              className="player-episode-grid"
            />
          </div>

          <div className="danmaku-match-panel" data-testid="danmaku-match-panel">
            <div className="player-info-label-row">
              <span className="player-info-label">内置弹幕</span>
              <span className={`danmaku-status ${danmakuStatus}`} data-testid="danmaku-status">
                {!playbackPreferences.danmakuEnabled
                  ? '已关闭'
                  : danmakuStatus === 'loading'
                    ? '正在匹配…'
                    : danmakuStatus === 'ready'
                      ? `${danmakuResult?.comments.length ?? 0} 条`
                      : danmakuStatus === 'error'
                        ? '匹配失败'
                        : '待匹配'}
              </span>
            </div>
            {danmakuResult && playbackPreferences.danmakuEnabled && (
              <div className="danmaku-match-copy" data-testid="danmaku-match-copy">
                <strong>{danmakuResult.sourceName}</strong>
                <span>{danmakuResult.matchedTitle} · {danmakuResult.matchedEpisodeTitle}</span>
              </div>
            )}
            {danmakuError && danmakuStatus === 'error' && (
              <div className="danmaku-error" role="status">{danmakuError}</div>
            )}
            <form
              className="danmaku-keyword-form"
              onSubmit={(event) => {
                event.preventDefault()
                const keyword = danmakuKeywordDraft.trim()
                setDanmakuKeyword(keyword)
                if (keyword === danmakuKeyword) setDanmakuRetryToken((value) => value + 1)
              }}
            >
              <input
                value={danmakuKeywordDraft}
                onChange={(event) => setDanmakuKeywordDraft(event.target.value)}
                maxLength={100}
                placeholder="自动匹配不准？输入片名"
                aria-label="弹幕匹配关键词"
                data-testid="danmaku-keyword"
              />
              <button type="submit" className="btn small" disabled={!playbackPreferences.danmakuEnabled}>
                匹配
              </button>
              {danmakuStatus === 'error' && (
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => setDanmakuRetryToken((value) => value + 1)}
                  data-testid="danmaku-retry"
                >
                  重试
                </button>
              )}
            </form>
            <p>默认使用 Bilibili 公开弹幕，无需源地址或登录。修改关键词会重新匹配；不影响视频播放。</p>
          </div>

          <div className="player-format-row">
            <span className="player-info-label">格式</span>
            <span className={`format-badge${format.kind === 'unsupported' ? ' bad' : ''}`}>
              {isWogg && !resolvedInfo
                ? resolving
                  ? '云盘解析中'
                  : '云盘'
                : mediaFormatBadge(format)}
              {format.kind === 'unsupported' && (resolvedInfo || !isWogg)
                ? ` · ${format.reason}`
                : ''}
            </span>
            {resolvedInfo && (
              <span className="format-provider">
                {resolvedInfo.qualityLabel} · {PROVIDER_LABELS[resolvedInfo.provider] ?? resolvedInfo.provider}
              </span>
            )}
          </div>

          <div className="buffer-setting">
            <label htmlFor="forward-buffer-seconds">HLS 向前预缓冲</label>
            <div className="buffer-setting-control">
              <input
                key={playbackPreferences.forwardBufferSeconds}
                id="forward-buffer-seconds"
                type="number"
                min={10}
                max={120}
                step={1}
                defaultValue={playbackPreferences.forwardBufferSeconds}
                onBlur={(event) => {
                  const forwardBufferSeconds = clampForwardBufferSeconds(event.target.valueAsNumber)
                  event.target.value = String(forwardBufferSeconds)
                  engine.setForwardBufferSeconds(forwardBufferSeconds)
                  onUpdatePlaybackPreferences({ forwardBufferSeconds })
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                }}
                data-testid="buffer-seconds"
              />
              <span>秒</span>
            </div>
            <p>范围 10–120 秒，仅控制 hls.js 内存前向缓冲；MP4 由浏览器管理。与磁盘元数据缓存无关。</p>
          </div>

          <details className="player-tech">
            <summary>播放信息与技术细节</summary>
            <div className="player-tech-body">
              <div className="player-info-row">
                <span className="player-info-label">播放地址</span>
                {isWogg || isHuya ? (
                  <div className="player-url">
                    {resolvedInfo
                      ? `${PROVIDER_LABELS[resolvedInfo.provider] ?? resolvedInfo.provider} · 临时地址已隐藏`
                      : resolving
                        ? '正在解析播放地址…'
                        : '尚未解析'}
                  </div>
                ) : (
                  <div className="player-url">{episode.rawURL || '（空）'}</div>
                )}
              </div>
              <div className="player-info-row">
                <span className="player-info-label">当前线路 / 选集</span>
                <span className="player-tech-value">
                  {source.name} · {episode.title}
                </span>
              </div>
              <div className="engine-note" data-testid="engine-note">
                <strong>引擎：</strong>
                {engineCaps.label}
                <div className="engine-note-body">
                  <div>{engineCaps.notes.join('；')}</div>
                  <div style={{ marginTop: 4 }}>
                    <strong>{PLANNED_MPV_CAPABILITIES.label}：</strong>
                    {PLANNED_MPV_CAPABILITIES.unavailableReason}
                  </div>
                </div>
              </div>
            </div>
          </details>
        </aside>
      </div>

      <details className="player-diagnostics" data-testid="player-diagnostics">
        <summary>
          <span>诊断日志</span>
          <span className="player-diagnostics-count">{debugLog.length}</span>
        </summary>
        <div className="player-diagnostics-body">
          <div className="player-diagnostics-summary">
            <span>实际解码：{videoDimensions.width > 0 ? `${videoDimensions.width}×${videoDimensions.height}` : '等待元数据'}</span>
            <span>位置：{formatTime(snapshot.currentTime)} / {formatTime(snapshot.duration)}</span>
            <button type="button" className="btn small ghost" onClick={() => setDebugLog([])}>清空</button>
          </div>
          {resolvedInfo?.temporaryPlayback && (
            <div
              className="player-diagnostics-copy"
              data-testid="temporary-playback"
              data-session-id={resolvedInfo.temporaryPlayback.sessionID}
              data-provider={resolvedInfo.temporaryPlayback.provider}
              data-temp-file-id={resolvedInfo.temporaryPlayback.fileID}
              data-file-name={resolvedInfo.temporaryPlayback.fileName}
              data-parent-id={resolvedInfo.temporaryPlayback.parentID}
              data-file-size={resolvedInfo.temporaryPlayback.size}
            >
              临时副本：{resolvedInfo.temporaryPlayback.fileName} · {formatFileSize(resolvedInfo.temporaryPlayback.size)} · {resolvedInfo.temporaryPlayback.fileID}
              {cleaningTemporary ? ' · 正在清理' : ''}
            </div>
          )}
          <div className="player-diagnostics-log" data-testid="player-diagnostics-log">
            {debugLog.length === 0 ? <div className="player-diagnostics-empty">暂无日志</div> : debugLog.map((entry) => (
              <div className="player-diagnostics-entry" key={entry.id}>
                <time>{entry.time}</time>
                <span>{entry.message}</span>
              </div>
            ))}
          </div>
        </div>
      </details>
    </div>
  )
}
