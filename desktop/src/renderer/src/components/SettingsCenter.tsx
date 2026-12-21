import { useCallback, useEffect, useState, type JSX } from 'react'
import type { AppBootstrap, CacheStatsView, CloudAuthStatusView } from '../../../shared/ipc'
import type { SourceLibraryPreferencesPatch } from '../../../core/sourceLibrary'
import {
  DEFAULT_FORWARD_BUFFER_SECONDS,
  MAX_FORWARD_BUFFER_SECONDS,
  MIN_FORWARD_BUFFER_SECONDS,
  type PlaybackPreferences,
  type PlaybackPreferencesPatch
} from '../../../core/playbackHistory'
import {
  SETTINGS_CATEGORIES,
  cacheHitRate,
  cacheUsagePercent,
  formatCacheBytes,
  normalizeForwardBufferInput,
  playbackRateOptions,
  resolveSettingsCategory,
  settingsCategoryLabel,
  type SettingsCategory
} from '../../../shared/settingsCenter'
import { toErrorMessage } from '../utils'
import { CloudLoginPanel } from './CloudLoginModal'
import { ConfigPanel } from './ConfigModal'

const api = window.macbox

const APPEARANCE_MODES: Array<{ mode: AppBootstrap['preferences']['appearanceMode']; label: string }> = [
  { mode: 'system', label: '跟随系统' },
  { mode: 'light', label: '浅色' },
  { mode: 'dark', label: '深色' }
]

const ACCENT_THEMES: Array<{ accent: AppBootstrap['preferences']['accentTheme']; label: string }> = [
  { accent: 'blue', label: '蓝色' },
  { accent: 'violet', label: '紫罗兰' },
  { accent: 'teal', label: '青绿' },
  { accent: 'amber', label: '琥珀' }
]

interface PlaybackSettingsProps {
  preferences: PlaybackPreferences
  onUpdate: (patch: PlaybackPreferencesPatch) => void
}

function PlaybackSettings({ preferences, onUpdate }: PlaybackSettingsProps): JSX.Element {
  const [bufferDraft, setBufferDraft] = useState(String(preferences.forwardBufferSeconds))

  useEffect(() => {
    setBufferDraft(String(preferences.forwardBufferSeconds))
  }, [preferences.forwardBufferSeconds])

  const commitBuffer = () => {
    const next = normalizeForwardBufferInput(bufferDraft)
    setBufferDraft(String(next))
    if (next !== preferences.forwardBufferSeconds) onUpdate({ forwardBufferSeconds: next })
  }

  return (
    <div className="settings-group" data-testid="settings-playback">
      <div className="settings-row">
        <label className="settings-row-copy" htmlFor="settings-playback-rate">
          <span className="settings-row-title">播放速度</span>
          <span className="settings-row-meta">新播放的剧集默认使用</span>
        </label>
        <select
          id="settings-playback-rate"
          className="settings-select"
          value={preferences.playbackRate}
          onChange={(event) => onUpdate({ playbackRate: Number(event.target.value) })}
          data-testid="settings-playback-rate"
        >
          {playbackRateOptions(preferences.playbackRate).map((rate) => (
            <option key={rate} value={rate}>
              {rate}x
            </option>
          ))}
        </select>
      </div>

      <div className="settings-row">
        <label className="settings-row-copy" htmlFor="settings-playback-volume">
          <span className="settings-row-title">音量</span>
          <span className="settings-row-meta">{Math.round(preferences.volume * 100)}%</span>
        </label>
        <input
          id="settings-playback-volume"
          className="settings-range"
          type="range"
          min={0}
          max={100}
          step={1}
          value={Math.round(preferences.volume * 100)}
          onChange={(event) => onUpdate({ volume: Number(event.target.value) / 100, muted: false })}
          data-testid="settings-playback-volume"
        />
      </div>

      <div className="settings-row">
        <label className="settings-row-copy" htmlFor="settings-playback-muted">
          <span className="settings-row-title">静音</span>
          <span className="settings-row-meta">调整音量会自动取消静音</span>
        </label>
        <input
          id="settings-playback-muted"
          type="checkbox"
          checked={preferences.muted}
          onChange={(event) => onUpdate({ muted: event.target.checked })}
          data-testid="settings-playback-muted"
        />
      </div>

      <div className="settings-row">
        <label className="settings-row-copy" htmlFor="settings-forward-buffer">
          <span className="settings-row-title">预缓冲</span>
          <span className="settings-row-meta">
            {MIN_FORWARD_BUFFER_SECONDS}–{MAX_FORWARD_BUFFER_SECONDS} 秒，回车或失焦生效
          </span>
        </label>
        <div className="settings-inline">
          <input
            id="settings-forward-buffer"
            className="settings-number"
            type="number"
            min={MIN_FORWARD_BUFFER_SECONDS}
            max={MAX_FORWARD_BUFFER_SECONDS}
            step={1}
            value={bufferDraft}
            onChange={(event) => setBufferDraft(event.target.value)}
            onBlur={commitBuffer}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.blur()
              }
            }}
            data-testid="settings-forward-buffer"
          />
          <span className="settings-unit">秒</span>
        </div>
      </div>

      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-title">恢复默认</span>
          <span className="settings-row-meta">1x、100% 音量、预缓冲 {DEFAULT_FORWARD_BUFFER_SECONDS} 秒</span>
        </div>
        <button
          type="button"
          className="btn small"
          onClick={() =>
            onUpdate({
              playbackRate: 1,
              volume: 1,
              muted: false,
              forwardBufferSeconds: DEFAULT_FORWARD_BUFFER_SECONDS
            })
          }
          data-testid="settings-playback-reset"
        >
          恢复默认
        </button>
      </div>
    </div>
  )
}

interface HistorySettingsProps {
  searchCount: number
  playbackCount: number
  onClearSearchHistory: () => Promise<unknown>
  onClearPlaybackHistory: () => Promise<unknown>
}

function HistorySettings({
  searchCount,
  playbackCount,
  onClearSearchHistory,
  onClearPlaybackHistory
}: HistorySettingsProps): JSX.Element {
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()

  const run = async (key: string, action: () => Promise<unknown>, success: string): Promise<void> => {
    setBusy(key)
    setError(undefined)
    setMessage(undefined)
    try {
      await action()
      setMessage(success)
    } catch (err) {
      setError(toErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="settings-group" data-testid="settings-history">
      {error && <div className="banner error">{error}</div>}
      {message && <div className="banner success">{message}</div>}

      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-title">搜索历史</span>
          <span className="settings-row-meta" data-testid="settings-search-history-count">
            {searchCount} 条关键词
          </span>
        </div>
        <button
          type="button"
          className="btn small"
          disabled={busy !== null || searchCount === 0}
          onClick={() => void run('search', onClearSearchHistory, '已清空搜索历史')}
          data-testid="settings-clear-search-history"
        >
          清空
        </button>
      </div>

      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-title">播放记录</span>
          <span className="settings-row-meta" data-testid="settings-playback-history-count">
            {playbackCount} 条进度
          </span>
        </div>
        <button
          type="button"
          className="btn small"
          disabled={busy !== null || playbackCount === 0}
          onClick={() => void run('playback', onClearPlaybackHistory, '已清空播放记录')}
          data-testid="settings-clear-playback-history"
        >
          清空
        </button>
      </div>

      <div className="settings-note">
        记录只保存在本机，不包含播放地址、Cookie 或登录凭证。
      </div>
    </div>
  )
}

function CacheSettings(): JSX.Element {
  const [stats, setStats] = useState<CacheStatsView | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const load = useCallback(async () => {
    try {
      setStats(await api.cacheStats())
      setError(undefined)
    } catch (err) {
      setError(toErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const clear = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      setStats(await api.clearCache())
    } catch (err) {
      setError(toErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-group" data-testid="settings-cache">
      {error && <div className="banner error">{error}</div>}
      {loading && !stats && (
        <div className="banner">
          <span className="loading-inline">
            <span className="spinner" /> 正在读取缓存统计…
          </span>
        </div>
      )}
      {stats && (
        <>
          <div className="settings-row">
            <div className="settings-row-copy">
              <span className="settings-row-title">占用</span>
              <span className="settings-row-meta" data-testid="settings-cache-usage">
                {formatCacheBytes(stats.bytes)} / {formatCacheBytes(stats.maxBytes)}（{cacheUsagePercent(stats.bytes, stats.maxBytes)}%）
              </span>
            </div>
            <span className="settings-value">{stats.entries} 项</span>
          </div>
          <div className="settings-row">
            <div className="settings-row-copy">
              <span className="settings-row-title">命中率</span>
              <span className="settings-row-meta">
                命中 {stats.hits} · 未命中 {stats.misses}
              </span>
            </div>
            <span className="settings-value">{cacheHitRate(stats.hits, stats.misses)}%</span>
          </div>
          <div className="settings-row">
            <div className="settings-row-copy">
              <span className="settings-row-title">清理缓存</span>
              <span className="settings-row-meta">只删除本机缓存的元数据与封面，不影响配置与记录</span>
            </div>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => void clear()}
              data-testid="settings-clear-cache"
            >
              {busy ? '清理中…' : '清理'}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

interface AppearanceSettingsProps {
  preferences: AppBootstrap['preferences']
  onUpdate: (patch: SourceLibraryPreferencesPatch) => void
}

function AppearanceSettings({ preferences, onUpdate }: AppearanceSettingsProps): JSX.Element {
  return (
    <div className="settings-group" data-testid="settings-appearance">
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-title">外观</span>
        </div>
        <div className="chip-row">
          {APPEARANCE_MODES.map((item) => (
            <button
              key={item.mode}
              type="button"
              className={`mini-chip${preferences.appearanceMode === item.mode ? ' active' : ''}`}
              onClick={() => onUpdate({ appearanceMode: item.mode })}
              data-testid={`appearance-mode-${item.mode}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-title">主题色</span>
        </div>
        <div className="chip-row">
          {ACCENT_THEMES.map((item) => (
            <button
              key={item.accent}
              type="button"
              className={`accent-chip${preferences.accentTheme === item.accent ? ' active' : ''}`}
              onClick={() => onUpdate({ accentTheme: item.accent })}
              data-testid={`accent-theme-${item.accent}`}
              title={item.label}
              aria-label={`主题色：${item.label}`}
            >
              <span className={`accent-dot accent-${item.accent}`} />
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export interface SettingsCenterProps {
  bootstrap: AppBootstrap
  category: SettingsCategory
  onCategoryChange: (category: SettingsCategory) => void
  onClose: () => void
  onImportLocal: () => Promise<AppBootstrap>
  onRefresh: () => Promise<AppBootstrap>
  onRefreshOne: (configId: string) => Promise<AppBootstrap>
  onSetEnabled: (configId: string, enabled: boolean) => Promise<AppBootstrap>
  onAddRemote: (url: string, alias?: string) => Promise<AppBootstrap>
  onRemove: (configId: string) => Promise<AppBootstrap>
  onUpdatePreferences: (patch: SourceLibraryPreferencesPatch) => Promise<unknown>
  onUpdatePlaybackPreferences: (patch: PlaybackPreferencesPatch) => void
  onClearSearchHistory: () => Promise<AppBootstrap>
  onClearPlaybackHistory: () => Promise<AppBootstrap>
  onCloudStatusChange: (status: CloudAuthStatusView) => void
}

export function SettingsCenter({
  bootstrap,
  category,
  onCategoryChange,
  onClose,
  onImportLocal,
  onRefresh,
  onRefreshOne,
  onSetEnabled,
  onAddRemote,
  onRemove,
  onUpdatePreferences,
  onUpdatePlaybackPreferences,
  onClearSearchHistory,
  onClearPlaybackHistory,
  onCloudStatusChange
}: SettingsCenterProps): JSX.Element {
  const activeCategory = resolveSettingsCategory(category)

  // One Escape handler for the whole center; embedded panels never bind their own.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const updateAppearance = (patch: SourceLibraryPreferencesPatch) => {
    void onUpdatePreferences(patch).catch(() => undefined)
  }

  return (
    <div className="modal-backdrop settings-backdrop" onClick={onClose}>
      <div
        className="settings-center"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-center-title"
        onClick={(event) => event.stopPropagation()}
        data-testid="settings-center"
      >
        <nav className="settings-nav" aria-label="设置分类">
          {SETTINGS_CATEGORIES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`settings-nav-item${item.id === activeCategory ? ' active' : ''}`}
              aria-current={item.id === activeCategory ? 'page' : undefined}
              onClick={() => onCategoryChange(item.id)}
              data-testid={`settings-tab-${item.id}`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <section className="settings-content">
          <header className="settings-head">
            <h2 id="settings-center-title">{settingsCategoryLabel(activeCategory)}</h2>
            <button
              type="button"
              className="btn small ghost"
              onClick={onClose}
              data-testid="settings-close"
            >
              关闭
            </button>
          </header>

          <div className="settings-body">
            {activeCategory === 'sources' && (
              <ConfigPanel
                bootstrap={bootstrap}
                onImportLocal={onImportLocal}
                onRefresh={onRefresh}
                onRefreshOne={onRefreshOne}
                onSetEnabled={onSetEnabled}
                onAddRemote={onAddRemote}
                onRemove={onRemove}
                onUpdatePreferences={onUpdatePreferences}
              />
            )}

            {activeCategory === 'playback' && (
              <PlaybackSettings
                preferences={bootstrap.playbackPreferences}
                onUpdate={onUpdatePlaybackPreferences}
              />
            )}

            {activeCategory === 'history' && (
              <HistorySettings
                searchCount={bootstrap.searchHistory.length}
                playbackCount={bootstrap.playbackHistory.length}
                onClearSearchHistory={onClearSearchHistory}
                onClearPlaybackHistory={onClearPlaybackHistory}
              />
            )}

            {activeCategory === 'cloud' && (
              <div className="settings-group" data-testid="settings-cloud">
                <CloudLoginPanel onStatusChange={onCloudStatusChange} />
                <section className="cloud-provider-card cloud-provider-blocked" data-testid="cloud-provider-aliyun">
                  <div className="cloud-provider-head">
                    <div className="cloud-provider-title">
                      <span>阿里云盘</span>
                      <span className="badge">未开放</span>
                    </div>
                  </div>
                  <div className="cloud-provider-meta">登录入口已预留，当前版本暂不可用。</div>
                </section>
              </div>
            )}

            {activeCategory === 'cache' && <CacheSettings />}

            {activeCategory === 'appearance' && (
              <AppearanceSettings preferences={bootstrap.preferences} onUpdate={updateAppearance} />
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
