import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import type { CMSVideoDetail } from '../../../core/cmsModels'
import {
  classifyMediaURL,
  mediaFormatBadge,
  resolveMediaURL,
  type MediaFormat
} from '../../../core/media'
import { WoggEpisodeURL } from '../../../core/wogg'
import type { ResolvedPlaybackView, SiteView } from '../../../shared/ipc'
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
import { formatTime, toErrorMessage } from '../utils'

interface PlayerViewProps {
  site: SiteView
  detail: CMSVideoDetail
  sourceIndex: number
  episodeIndex: number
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

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]

const PROVIDER_LABELS: Record<string, string> = {
  quark: '夸克网盘',
  aliyun: '阿里云盘',
  uc: 'UC网盘'
}

function isWoggEpisode(rawURL: string): boolean {
  return WoggEpisodeURL.parse(rawURL) !== undefined
}

function episodeIsPlayable(rawURL: string): boolean {
  return isWoggEpisode(rawURL) || resolveMediaURL(rawURL).ok
}

export function PlayerView({
  site,
  detail,
  sourceIndex,
  episodeIndex,
  onBack,
  onNavigate
}: PlayerViewProps): JSX.Element {
  const engineRef = useRef<Html5PlaybackEngine | null>(null)
  if (!engineRef.current) engineRef.current = new Html5PlaybackEngine()
  const engine = engineRef.current

  const hostRef = useRef<HTMLDivElement>(null)
  const stageWrapRef = useRef<HTMLDivElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const [snapshot, setSnapshot] = useState<PlaybackSnapshot>(() => engine.snapshot())
  const [localError, setLocalError] = useState<string | undefined>()
  const [retryToken, setRetryToken] = useState(0)
  const [resolvedInfo, setResolvedInfo] = useState<ResolvedPlaybackView | null>(null)
  const [resolving, setResolving] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [controlsVisible, setControlsVisible] = useState(true)

  // Refs mirror the latest render values for timers and window-level events.
  const isFullscreenRef = useRef(false)
  const snapshotStateRef = useRef<PlaybackSnapshot['state']>('idle')
  const controlsVisibleRef = useRef(true)
  const hideTimerRef = useRef<number | null>(null)
  const pointerHeldRef = useRef(false)
  const keyboardFocusRef = useRef(false)
  isFullscreenRef.current = isFullscreen
  snapshotStateRef.current = snapshot.state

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

  const source = detail.playSources[sourceIndex] ?? detail.playSources[0]
  const safeSourceIndex = source ? detail.playSources.indexOf(source) : 0
  const episode = source?.episodes[episodeIndex] ?? source?.episodes[0]
  const safeEpisodeIndex = episode && source ? source.episodes.indexOf(episode) : 0

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    engine.attach(host)
    const unsubscribe = engine.subscribe(setSnapshot)
    return () => {
      unsubscribe()
      engine.destroy()
    }
  }, [engine])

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
    if (!episode) return
    let cancelled = false
    setLocalError(undefined)
    setResolvedInfo(null)
    setResolving(false)
    const isWogg = isWoggEpisode(episode.rawURL)
    const run = async () => {
      try {
        let url: string
        let format: MediaFormat
        if (isWogg) {
          setResolving(true)
          const result = await window.macbox.cmsResolvePlayback({
            siteId: site.id,
            rawUrl: episode.rawURL
          })
          if (cancelled) return
          setResolvedInfo(result)
          url = result.url
          format = result.format
        } else {
          const resolved = resolveMediaURL(episode.rawURL)
          url = resolved.ok ? resolved.url : episode.rawURL
          format = resolved.ok
            ? resolved.format
            : ({ kind: 'unsupported', reason: resolved.reason } as const)
        }
        await engine.load({ url, format, title: episode.title })
        if (cancelled) return
        await engine.play()
      } catch (error) {
        if (!cancelled) setLocalError(toErrorMessage(error))
      } finally {
        if (!cancelled) setResolving(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [engine, site.id, source?.id, episode?.id, episode?.rawURL, retryToken])

  const togglePlay = () => {
    if (snapshot.state === 'playing') {
      engine.pause()
    } else {
      void engine.play().catch((error) => setLocalError(toErrorMessage(error)))
    }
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
    engine.setMuted(false)
    engine.setVolume(Math.min(1, Math.max(0, snapshot.volume + delta)))
  }

  const changeEpisode = (delta: number) => {
    if (!source) return
    const nextIndex = safeEpisodeIndex + delta
    if (nextIndex < 0 || nextIndex >= source.episodes.length) return
    onNavigate(safeSourceIndex, nextIndex)
  }

  const selectSource = (index: number) => {
    const nextSource = detail.playSources[index]
    if (!nextSource) return
    const firstPlayable = nextSource.episodes.findIndex((item) => episodeIsPlayable(item.rawURL))
    onNavigate(index, firstPlayable >= 0 ? firstPlayable : 0)
  }

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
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
          event.preventDefault()
          togglePlay()
          break
        case 'ArrowLeft':
          event.preventDefault()
          engine.seekBy(-10)
          break
        case 'ArrowRight':
          event.preventDefault()
          engine.seekBy(10)
          break
        case 'ArrowUp':
          event.preventDefault()
          changeVolumeBy(0.1)
          break
        case 'ArrowDown':
          event.preventDefault()
          changeVolumeBy(-0.1)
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
          onBack()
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
      <div data-testid="player-view">
        <button type="button" className="btn small ghost" onClick={onBack}>
          ← 返回详情
        </button>
        <div className="banner warn" style={{ marginTop: 14 }}>
          当前详情没有可播放的线路或选集。
        </div>
      </div>
    )
  }

  const isWogg = isWoggEpisode(episode.rawURL)
  const format: MediaFormat =
    resolvedInfo?.format ?? (isWogg ? { kind: 'httpOther' } : classifyMediaURL(episode.rawURL))
  const errorText = snapshot.error ?? localError
  const statusText =
    errorText ?? (resolving ? '正在解析云盘公开分享播放地址…' : STATE_LABELS[snapshot.state])
  const engineCaps = engine.capabilities()
  const chrome = resolvePlayerChrome(isFullscreen, controlsVisible)

  return (
    <div data-testid="player-view">
      <div style={{ marginBottom: 14, display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" className="btn small ghost" onClick={onBack} data-testid="player-back">
          ← 返回详情
        </button>
        <span className="section-meta">
          {site.name} · {detail.summary.name} · {source.name} · {episode.title}
        </span>
      </div>

      {resolvedInfo?.officialPreviewNotice && (
        <div className="banner warn" data-testid="preview-notice" style={{ marginBottom: 12 }}>
          {resolvedInfo.officialPreviewNotice}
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
          <div className="player-stage">
            <div ref={hostRef} style={{ width: '100%', height: '100%' }} data-testid="engine-host" />
            <div
              className={`player-status-overlay${snapshot.state === 'error' ? ' error' : ''}`}
              data-testid="player-status"
              data-state={snapshot.state}
            >
              {snapshot.state !== 'playing' || errorText ? statusText : `播放中 · ${formatTime(snapshot.currentTime)}`}
            </div>
          </div>
          <div
            className="player-controls"
            ref={controlsRef}
            data-testid="player-controls"
            onFocus={handleControlsFocus}
            onBlur={handleControlsBlur}
          >
            <div className="seek-row">
              <span data-testid="current-time">{formatTime(snapshot.currentTime)}</span>
              <input
                type="range"
                min={0}
                max={Number.isFinite(snapshot.duration) && snapshot.duration > 0 ? snapshot.duration : 0}
                step={0.1}
                value={Math.min(snapshot.currentTime || 0, snapshot.duration || 0)}
                onChange={(event) => engine.seek(Number(event.target.value))}
                aria-label="播放进度"
                data-testid="seek-slider"
              />
              <span>{formatTime(snapshot.duration)}</span>
            </div>
            <div className="controls-row">
              <div className="transport-controls">
                <button
                  type="button"
                  className="btn small"
                  onClick={() => engine.seekBy(-10)}
                  title="快退 10 秒（←）"
                  data-testid="seek-back"
                >
                  « 10s
                </button>
                <button
                  type="button"
                  className="btn small primary"
                  onClick={togglePlay}
                  title="播放 / 暂停（空格）"
                  data-testid="play-pause"
                >
                  {snapshot.state === 'playing' ? '暂停' : '播放'}
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => engine.seekBy(10)}
                  title="快进 10 秒（→）"
                  data-testid="seek-forward"
                >
                  10s »
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={safeEpisodeIndex <= 0}
                  onClick={() => changeEpisode(-1)}
                  title="上一集（[）"
                  data-testid="prev-episode"
                >
                  上一集
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={safeEpisodeIndex >= source.episodes.length - 1}
                  onClick={() => changeEpisode(1)}
                  title="下一集（]）"
                  data-testid="next-episode"
                >
                  下一集
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setRetryToken((value) => value + 1)}
                  data-testid="retry"
                >
                  重试
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={toggleFullscreen}
                  title="全屏（F）"
                  data-testid="fullscreen-button"
                >
                  {isFullscreen ? '退出全屏' : '全屏'}
                </button>
              </div>
              <div className="volume-group">
                <button
                  type="button"
                  className="btn small"
                  onClick={() => changeVolumeBy(-0.1)}
                  aria-label="降低音量"
                  title="降低音量（↓）"
                  data-testid="volume-down"
                >
                  −
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => engine.setMuted(!snapshot.muted)}
                  aria-label={snapshot.muted ? '取消静音' : '静音'}
                  data-testid="mute-toggle"
                >
                  {snapshot.muted || snapshot.volume === 0 ? '静音中' : '音量'}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={snapshot.muted ? 0 : snapshot.volume}
                  onChange={(event) => {
                    engine.setMuted(false)
                    engine.setVolume(Number(event.target.value))
                  }}
                  aria-label="音量"
                  data-testid="volume-slider"
                />
                <button
                  type="button"
                  className="btn small"
                  onClick={() => changeVolumeBy(0.1)}
                  aria-label="提高音量"
                  title="提高音量（↑）"
                  data-testid="volume-up"
                >
                  +
                </button>
                <select
                  className="rate-select"
                  value={snapshot.playbackRate}
                  onChange={(event) => engine.setRate(Number(event.target.value))}
                  aria-label="倍速"
                  title="播放速度"
                  data-testid="rate-select"
                >
                  {RATES.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}x
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="shortcut-hint" data-testid="player-shortcuts">
              空格 播放/暂停 · ←/→ 快退/快进 10s · ↑/↓ 音量 · [ / ] 上一集/下一集 · F 全屏 · Esc 退出全屏/返回详情
            </div>
          </div>
        </div>

        <div className="player-info">
          <h3>{detail.summary.name}</h3>
          <div className="player-info-row">
            <span className="player-info-label">当前线路 / 选集</span>
            <span>
              {source.name} · {episode.title}
            </span>
          </div>
          <div className="player-info-row">
            <span className="player-info-label">播放地址格式</span>
            <span>
              {isWogg && !resolvedInfo
                ? resolving
                  ? '云盘解析中'
                  : '云盘'
                : mediaFormatBadge(format)}
              {format.kind === 'unsupported' && (resolvedInfo || !isWogg)
                ? ` · ${format.reason}`
                : ''}
              {resolvedInfo
                ? ` · ${resolvedInfo.qualityLabel} · ${
                    PROVIDER_LABELS[resolvedInfo.provider] ?? resolvedInfo.provider
                  }`
                : ''}
            </span>
          </div>
          <div className="player-info-row">
            <span className="player-info-label">播放地址</span>
            {isWogg ? (
              <div className="player-url">
                {resolvedInfo
                  ? `${
                      PROVIDER_LABELS[resolvedInfo.provider] ?? resolvedInfo.provider
                    } · 临时地址已隐藏`
                  : resolving
                    ? '正在解析播放地址…'
                    : '尚未解析'}
              </div>
            ) : (
              <div className="player-url">{episode.rawURL || '（空）'}</div>
            )}
          </div>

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
            <span className="player-info-label">选集（{source.episodes.length}）</span>
            <div className="episode-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(88px, 1fr))' }}>
              {source.episodes.map((item, index) => {
                const itemWogg = isWoggEpisode(item.rawURL)
                const itemFormat = classifyMediaURL(item.rawURL)
                const playable = itemWogg || itemFormat.kind !== 'unsupported'
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="episode-button"
                    style={index === safeEpisodeIndex ? { borderColor: 'var(--accent)', background: 'var(--accent-dim)' } : undefined}
                    disabled={!playable}
                    title={
                      itemWogg
                        ? '云盘公开分享选集，播放时解析临时播放地址'
                        : playable
                          ? item.rawURL
                          : itemFormat.reason
                    }
                    onClick={() => onNavigate(safeSourceIndex, index)}
                    data-testid="player-episode-button"
                  >
                    <span className="episode-title">{item.title}</span>
                    <span className={`episode-format${playable ? '' : ' bad'}`}>
                      {itemWogg ? '云盘' : mediaFormatBadge(itemFormat)}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="engine-note" data-testid="engine-note">
            <details>
              <summary>
                <strong>引擎：</strong>
                {engineCaps.label}
              </summary>
              <div className="engine-note-body">
                <div>{engineCaps.notes.join('；')}</div>
                <div style={{ marginTop: 4 }}>
                  <strong>{PLANNED_MPV_CAPABILITIES.label}：</strong>
                  {PLANNED_MPV_CAPABILITIES.unavailableReason}
                </div>
              </div>
            </details>
          </div>
        </div>
      </div>
    </div>
  )
}
