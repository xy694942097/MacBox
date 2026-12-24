import { useCallback, useEffect, useState, type JSX } from 'react'
import type { AppBootstrap, CacheStatsView, CloudAuthStatusView } from '../../../shared/ipc'
import { DANMAKU_SERVER_LIMIT, parseDanmakuServer } from '../../../core/danmakuServers'
import { parseSpiderProxy, type SpiderProxy } from '../../../core/spiderProxy'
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
import { ConfirmButton } from './ConfirmButton'
import { Icon } from './Icon'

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

function ProxySettings({ value, onUpdate }: {
  value: SpiderProxy
  onUpdate: SettingsCenterProps['onUpdatePreferences']
}): JSX.Element {
  const [mode, setMode] = useState(value.mode)
  const [address, setAddress] = useState(value.mode === 'manual' ? value.url : '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const proxy = parseSpiderProxy({ mode, url: address })
  const changed = mode !== value.mode || (value.mode === 'manual' && address !== value.url)

  const save = async () => {
    if (saving || !changed) return
    if (!proxy) {
      setError('请填写有效的主机和端口，不含账号、密码、路径或参数。')
      return
    }
    setSaving(true)
    setError('')
    try {
      await onUpdate({ spiderProxy: proxy })
      setAddress(proxy.mode === 'manual' ? proxy.url : '')
      setSaved(true)
    } catch (reason) {
      setError(toErrorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="settings-group" data-testid="settings-proxy"
      onSubmit={(event) => { event.preventDefault(); void save() }}
      onChange={() => { setError(''); setSaved(false) }}
    >
      <div className="settings-row">
        <label className="settings-row-copy" htmlFor="settings-proxy-mode">
          <span className="settings-row-title">Spider 代理</span>
          <span className="settings-row-meta">
            {mode === 'auto' && 'Python 和网页解析优先使用启动时的代理变量，其次跟随系统。其他请求保持直连。'}
            {mode === 'direct' && '忽略系统代理和启动时的代理变量，直接连接源站。'}
            {mode === 'manual' && '使用指定的代理服务器。代理不可用时，连接会失败。'}
          </span>
        </label>
        <select className="settings-select" id="settings-proxy-mode" value={mode} disabled={saving}
          onChange={(event) => setMode(event.target.value as SpiderProxy['mode'])}
        >
          <option value="auto">自动</option>
          <option value="manual">手动代理</option>
          <option value="direct">直连</option>
        </select>
      </div>
      {mode === 'manual' && (
        <div className="settings-row settings-row-stacked">
          <label className="settings-row-title" htmlFor="settings-proxy-url">代理地址</label>
          <input id="settings-proxy-url" className="settings-select" type="text"
            placeholder="http://127.0.0.1:7897" autoComplete="off" spellCheck={false} disabled={saving}
            value={address} onChange={(event) => setAddress(event.target.value)}
            aria-invalid={!!error && !proxy} aria-describedby="settings-proxy-hint"
          />
          <span className="settings-row-meta" id="settings-proxy-hint">
            支持 HTTP、HTTPS 和 SOCKS5。只填主机和端口时使用 HTTP。请使用可信且无需认证的代理。
          </span>
        </div>
      )}
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-title">适用范围</span>
          <span className="settings-row-meta">Python、JS 和 Android Spider 的规则下载、站点请求、网页解析和视频流。</span>
          <span className="settings-row-meta">仓库订阅、海报、云盘和其他来源沿用各自的网络设置。</span>
        </div>
      </div>
      <div className="settings-row">
        {error ? <span className="settings-hint-error" role="alert">{error}</span> : (
          <span className="settings-row-meta" role="status">
            {saved ? '已保存，下次请求生效。' : '保存后可重新加载来源或重新播放，无需重启。'}
          </span>
        )}
        <button className="btn primary" type="submit" disabled={saving || !changed}>
          {saving ? '保存中…' : '保存设置'}
        </button>
      </div>
    </form>
  )
}

interface PlaybackSettingsProps {
  preferences: PlaybackPreferences
  onUpdate: (patch: PlaybackPreferencesPatch) => void
}

function PlaybackSettings({ preferences, onUpdate }: PlaybackSettingsProps): JSX.Element {
  const [bufferDraft, setBufferDraft] = useState(String(preferences.forwardBufferSeconds))
  const [serversDraft, setServersDraft] = useState(preferences.danmakuServers.join('\n'))
  const [serversError, setServersError] = useState<string | undefined>(undefined)

  useEffect(() => {
    setBufferDraft(String(preferences.forwardBufferSeconds))
  }, [preferences.forwardBufferSeconds])

  useEffect(() => {
    setServersDraft(preferences.danmakuServers.join('\n'))
    setServersError(undefined)
  }, [preferences.danmakuServers])

  const commitBuffer = () => {
    const next = normalizeForwardBufferInput(bufferDraft)
    setBufferDraft(String(next))
    if (next !== preferences.forwardBufferSeconds) onUpdate({ forwardBufferSeconds: next })
  }

  const commitServers = () => {
    const lines = serversDraft.split('\n').map((line) => line.trim()).filter(Boolean)
    const invalid = lines.find((line) => !parseDanmakuServer(line))
    if (invalid !== undefined) {
      setServersError('每行填写一个 http/https 开头的接口地址，不含空格、账号或参数')
      return
    }
    if (lines.length > DANMAKU_SERVER_LIMIT) {
      setServersError(`最多填写 ${DANMAKU_SERVER_LIMIT} 个接口`)
      return
    }
    const servers = [...new Set(lines.map((line) => parseDanmakuServer(line) ?? ''))]
    setServersError(undefined)
    if (servers.join('\n') !== preferences.danmakuServers.join('\n')) onUpdate({ danmakuServers: servers })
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
            {MIN_FORWARD_BUFFER_SECONDS}–{MAX_FORWARD_BUFFER_SECONDS} 秒，回车或失焦生效。只控制 HLS（m3u8）的内存向前缓冲；
            MP4 由浏览器管理，与磁盘缓存无关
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

      <div className="settings-row settings-row-stacked">
        <label className="settings-row-copy" htmlFor="settings-danmaku-servers">
          <span className="settings-row-title">第三方弹幕接口</span>
          <span className="settings-row-meta">
            B 站没有的剧可以从这里找。每行一个兼容弹弹play 的接口地址（可自建，例如开源项目 danmu_api），按顺序在 B 站之后尝试。
          </span>
          <span className="settings-row-meta">使用时，片名和集数会发送给这些服务器。地址保存在本机。</span>
        </label>
        <textarea
          id="settings-danmaku-servers"
          className="settings-textarea"
          rows={3}
          spellCheck={false}
          placeholder={'https://example.com\nhttp://192.168.1.7:9321'}
          value={serversDraft}
          onChange={(event) => setServersDraft(event.target.value)}
          onBlur={commitServers}
          data-testid="settings-danmaku-servers"
        />
        <div className="settings-inline">
          <button
            type="button"
            className="btn small"
            onClick={commitServers}
            disabled={serversDraft === preferences.danmakuServers.join('\n')}
            title="改动在离开输入框时也会自动保存"
            data-testid="settings-danmaku-servers-save"
          >
            保存
          </button>
          {serversError && (
            <span className="settings-hint settings-hint-error" role="alert">
              {serversError}
            </span>
          )}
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
        <ConfirmButton
          label="清空"
          confirmLabel="确认清空"
          className="btn small"
          disabled={busy !== null || searchCount === 0}
          onConfirm={() => void run('search', onClearSearchHistory, '已清空搜索历史')}
          testId="settings-clear-search-history"
        />
      </div>

      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-title">播放记录</span>
          <span className="settings-row-meta" data-testid="settings-playback-history-count">
            {playbackCount} 条进度
          </span>
        </div>
        <ConfirmButton
          label="清空"
          confirmLabel="确认清空"
          className="btn small"
          disabled={busy !== null || playbackCount === 0}
          onConfirm={() => void run('playback', onClearPlaybackHistory, '已清空播放记录')}
          testId="settings-clear-playback-history"
        />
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
  /** Space freed by the last cleanup, in bytes. */
  const [freedBytes, setFreedBytes] = useState<number | undefined>(undefined)

  const load = useCallback(async () => {
    setLoading(true)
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
    setFreedBytes(undefined)
    try {
      const before = stats?.bytes ?? 0
      const after = await api.clearCache()
      setStats(after)
      setFreedBytes(Math.max(0, before - after.bytes))
    } catch (err) {
      setError(toErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-group" data-testid="settings-cache">
      {error && (
        <div className="banner error cache-error">
          <span>{error}</span>
          {!stats && (
            <button type="button" className="btn small" onClick={() => void load()} data-testid="settings-cache-retry">
              重试
            </button>
          )}
        </div>
      )}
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
              <span className="settings-row-meta" data-testid="settings-cache-freed">
                {freedBytes === undefined
                  ? '只删除本机缓存的元数据与封面，不影响配置与记录'
                  : freedBytes > 0
                    ? `已释放 ${formatCacheBytes(freedBytes)}`
                    : '没有可清理的内容'}
              </span>
            </div>
            <ConfirmButton
              label={busy ? '清理中…' : '清理'}
              confirmLabel="确认清理"
              className="btn small"
              disabled={busy}
              onConfirm={() => void clear()}
              testId="settings-clear-cache"
            />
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
          <span className="settings-row-title">外观模式</span>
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
              className="modal-close"
              onClick={onClose}
              aria-label="关闭设置"
              title="关闭（Esc）"
              data-testid="settings-close"
            >
              <Icon name="close" size={15} />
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

            {activeCategory === 'proxy' && (
              <ProxySettings value={bootstrap.preferences.spiderProxy} onUpdate={onUpdatePreferences} />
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
