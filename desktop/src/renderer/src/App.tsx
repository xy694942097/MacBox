import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { version as appVersion } from '../../../package.json'
import { VersionModal } from './components/VersionModal'
import type { AppBootstrap, CloudAuthStatusView, SiteView } from '../../shared/ipc'
import type { SourceLibraryPreferencesPatch } from '../../core/sourceLibrary'
import type {
  PlaybackHistoryEntry,
  PlaybackPreferencesPatch,
  PlaybackProgressInput
} from '../../core/playbackHistory'
import type { CMSVideoDetail, CMSVideoSummary } from '../../core/cmsModels'
import {
  buildSearchSources,
  effectiveSearchSourceIds,
  sourceDisplayName,
  sourceIdForRepository
} from '../../core/scopedSearch'
import { Sidebar } from './components/Sidebar'
import { BrowseView } from './components/BrowseView'
import { DetailView } from './components/DetailView'
import { PlayerView } from './components/PlayerView'
import { SettingsCenter } from './components/SettingsCenter'
import { Icon } from './components/Icon'
import { ConfirmButton } from './components/ConfirmButton'
import type { SettingsCategory } from '../../shared/settingsCenter'
import { formatTime, toErrorMessage } from './utils'
import { compatibilityBadgeText, requiresSpiderAuthorization } from '../../core/tvbox'
import { sourceOperationAvailable } from '../../core/sourceCapabilities'
import { useBrowseContent } from './useBrowseContent'
import { ResourceDetailLoader } from './resourceDetailLoader'

type ViewName = 'browse' | 'detail' | 'player'

const api = window.macbox

function applyAppearance(preferences: AppBootstrap['preferences']): () => void {
  const media = window.matchMedia('(prefers-color-scheme: light)')
  const apply = () => {
    const resolved =
      preferences.appearanceMode === 'system'
        ? media.matches
          ? 'light'
          : 'dark'
        : preferences.appearanceMode
    document.documentElement.dataset.theme = resolved
    document.documentElement.dataset.accent = preferences.accentTheme
    document.documentElement.style.colorScheme = resolved
  }
  apply()
  if (preferences.appearanceMode !== 'system') return () => undefined
  media.addEventListener('change', apply)
  return () => media.removeEventListener('change', apply)
}

export default function App(): JSX.Element {
  const [bootstrap, setBootstrap] = useState<AppBootstrap | null>(null)
  const [bootError, setBootError] = useState<string | undefined>()
  const [actionError, setActionError] = useState<string | undefined>()

  const [view, setView] = useState<ViewName>('browse')
  const [selectedSummary, setSelectedSummary] = useState<CMSVideoSummary | null>(null)
  const [detail, setDetail] = useState<CMSVideoDetail | null>(null)
  const [detailSiteId, setDetailSiteId] = useState<string | undefined>()
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | undefined>()
  const [detailLoader] = useState(
    () => new ResourceDetailLoader((query) => api.cmsDetail(query))
  )
  const [playerState, setPlayerState] = useState<{ sourceIndex: number; episodeIndex: number } | null>(null)

  const [searchScopeOpen, setSearchScopeOpen] = useState(false)
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false)
  // Single settings state: one center, one active category (null = closed).
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory | null>(null)
  const [cloudAuthStatus, setCloudAuthStatus] = useState<CloudAuthStatusView | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [searchHistoryOpen, setSearchHistoryOpen] = useState(false)
  const [searchHistoryIndex, setSearchHistoryIndex] = useState(-1)
  const [playbackHistoryOpen, setPlaybackHistoryOpen] = useState(false)
  // A deleted playback record stays in storage for a few seconds so a slip can be undone. It is hidden until then.
  const [pendingHistoryRemoval, setPendingHistoryRemoval] = useState<{ id: string; title: string } | null>(null)
  const historyRemovalTimer = useRef<number | undefined>(undefined)
  const visiblePlaybackHistory = useMemo(
    () => bootstrap?.playbackHistory.filter((entry) => entry.id !== pendingHistoryRemoval?.id) ?? [],
    [bootstrap, pendingHistoryRemoval]
  )
  const [pendingResume, setPendingResume] = useState<PlaybackHistoryEntry | null>(null)

  const playbackSeqRef = useRef(0)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const selectedSite: SiteView | undefined = useMemo(() => {
    if (!bootstrap) return undefined
    return bootstrap.sites.find((site) => site.id === bootstrap.selectedSiteId)
  }, [bootstrap])

  const searchSourceInputs = useMemo(
    () =>
      bootstrap?.sites.map((site) => ({
        id: site.id,
        configId: site.configId,
        name: site.name,
        searchAvailable: sourceOperationAvailable(
          site.capabilities.operations.search,
          site.spiderEnabled === true
        )
      })) ?? [],
    [bootstrap?.sites]
  )
  const searchSources = useMemo(
    () => buildSearchSources(selectedSite?.configId, bootstrap?.configs ?? [], searchSourceInputs),
    [bootstrap?.configs, searchSourceInputs, selectedSite?.configId]
  )
  const persistedSearchSourceIds = bootstrap?.preferences.searchSourceIds ?? []
  const searchScopeMode = bootstrap?.preferences.searchScopeMode ?? 'follow'
  const allSourcesSelected = bootstrap?.preferences.siteSelectionMode === 'all'
  const effectiveSourceIds = useMemo(
    () =>
      effectiveSearchSourceIds(
        persistedSearchSourceIds,
        selectedSite?.configId,
        bootstrap?.configs ?? [],
        searchSourceInputs,
        {
          mode: searchScopeMode,
          selectedSiteId: selectedSite?.id,
          siteSelectionMode: allSourcesSelected ? 'all' : 'single'
        }
      ),
    [allSourcesSelected, bootstrap?.configs, persistedSearchSourceIds, searchScopeMode, searchSourceInputs, selectedSite?.configId, selectedSite?.id]
  )
  const effectiveSourceKey = effectiveSourceIds.join('|')
  const currentSourceId = bootstrap && selectedSite
    ? sourceIdForRepository(selectedSite.configId, bootstrap.configs)
    : undefined
  const currentSource = bootstrap?.configs.find((source) => source.id === currentSourceId)
  const customSearchScope = searchScopeMode === 'custom'
  const scopedRepositoryCount = effectiveSourceIds.length
  const detailSite = bootstrap?.sites.find((site) => site.id === detailSiteId)

  // Expose platform for native window chrome spacing.
  useEffect(() => {
    document.documentElement.dataset.platform = api.platform
  }, [])

  const openSettings = useCallback((category: SettingsCategory) => {
    setSearchHistoryOpen(false)
    setSearchHistoryIndex(-1)
    setPlaybackHistoryOpen(false)
    setSearchScopeOpen(false)
    setSourcePickerOpen(false)
    setSettingsCategory(category)
  }, [])

  const closeSettings = useCallback(() => setSettingsCategory(null), [])

  const HISTORY_REMOVAL_UNDO_MS = 6000
  const commitHistoryRemoval = (id: string) => {
    window.clearTimeout(historyRemovalTimer.current)
    void api.removePlaybackHistory(id).then(setBootstrap)
  }
  const removeHistory = (entry: PlaybackHistoryEntry) => {
    // Only one deletion waits at a time; starting another carries out the one still waiting.
    if (pendingHistoryRemoval) commitHistoryRemoval(pendingHistoryRemoval.id)
    setPendingHistoryRemoval({ id: entry.id, title: entry.videoTitle })
    historyRemovalTimer.current = window.setTimeout(() => {
      setPendingHistoryRemoval(null)
      commitHistoryRemoval(entry.id)
    }, HISTORY_REMOVAL_UNDO_MS)
  }
  const undoHistoryRemoval = () => {
    window.clearTimeout(historyRemovalTimer.current)
    setPendingHistoryRemoval(null)
  }

  const [versionOpen, setVersionOpen] = useState(false)
  // On the playback page the sidebar and top bar step aside; the player header can bring them back.
  const [playerAppChrome, setPlayerAppChrome] = useState(false)

  // ⌘K / Ctrl+K focuses the library search field (IINA-style quick access).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        if (settingsCategory !== null) return
        const input = searchInputRef.current
        if (!input || input.disabled) return
        event.preventDefault()
        input.focus()
        input.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [settingsCategory])

  // Boot: load persisted state / preset real sources from main.
  useEffect(() => {
    let cancelled = false
    api
      .bootstrap()
      .then((next) => {
        if (!cancelled) setBootstrap(next)
      })
      .catch((error) => {
        if (!cancelled) setBootError(toErrorMessage(error))
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Load redacted cloud login status for the topbar entry (never any credential material).
  useEffect(() => {
    let cancelled = false
    api
      .cloudAuthStatus()
      .then((next) => {
        if (!cancelled) setCloudAuthStatus(next)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  // Apply and persist-aware appearance (system/light/dark + curated accent).
  useEffect(() => {
    if (!bootstrap) return
    return applyAppearance(bootstrap.preferences)
  }, [bootstrap?.preferences.appearanceMode, bootstrap?.preferences.accentTheme])

  // Reset detail and navigation state whenever the active site changes.
  useEffect(() => {
    setView('browse')
    setSelectedSummary(null)
    setDetail(null)
    setDetailSiteId(undefined)
    setDetailError(undefined)
    setPlayerState(null)
    setSearchScopeOpen(false)
    setActionError(undefined)
  }, [bootstrap?.selectedSiteId])

  const recordSearch = useCallback(async (rawKeyword: string) => {
    const keyword = rawKeyword.trim()
    if (!keyword) return
    try {
      const next = await api.recordSearch(keyword)
      setBootstrap(next)
    } catch (error) {
      setActionError(toErrorMessage(error))
    }
  }, [])

  const showBrowse = useCallback(() => setView('browse'), [])
  const handleSearchCommitted = useCallback((keyword: string) => {
    setSearchHistoryOpen(false)
    void recordSearch(keyword)
  }, [recordSearch])
  const browse = useBrowseContent({
    selectedSite,
    effectiveSourceIds,
    effectiveSourceKey,
    searchSourceCount: searchSources.length,
    reloadKey,
    onShowBrowse: showBrowse,
    onSearchCommitted: handleSearchCommitted
  })

  const handleSelectSite = async (nextSiteId: string) => {
    setActionError(undefined)
    try {
      const next = await api.selectSite(nextSiteId)
      setBootstrap(next)
    } catch (error) {
      setActionError(toErrorMessage(error))
    }
  }

  const handleSelectAllSources = async () => {
    setActionError(undefined)
    try {
      const next = await api.updatePreferences({ siteSelectionMode: 'all' })
      setBootstrap(next)
    } catch (error) {
      setActionError(toErrorMessage(error))
    }
  }

  const handleSetSpiderEnabled = async (siteId: string, enabled: boolean) => {
    setActionError(undefined)
    try {
      let next = await api.setSpiderEnabled(siteId, enabled)
      if (enabled) next = await api.selectSite(siteId)
      setBootstrap(next)
    } catch (error) {
      setActionError(toErrorMessage(error))
    }
  }

  const handleUpdatePreferences = async (patch: SourceLibraryPreferencesPatch): Promise<AppBootstrap> => {
    try {
      const next = await api.updatePreferences(patch)
      setBootstrap(next)
      return next
    } catch (error) {
      setActionError(toErrorMessage(error))
      throw error
    }
  }

  const handleUpdatePlaybackPreferences = useCallback((patch: PlaybackPreferencesPatch) => {
    const seq = ++playbackSeqRef.current
    void api
      .updatePlaybackPreferences(patch)
      .then((next) => {
        // Ignore a response already superseded by a newer edit so fast changes never show stale state.
        if (seq === playbackSeqRef.current) setBootstrap(next)
      })
      .catch((error) => setActionError(toErrorMessage(error)))
  }, [])

  const handleSaveProgress = useCallback((progress: PlaybackProgressInput) => {
    void api
      .savePlaybackProgress(progress)
      .then((next) => {
        setBootstrap((current) =>
          current ? { ...current, playbackHistory: next.playbackHistory } : next
        )
      })
      .catch((error) => setActionError(toErrorMessage(error)))
  }, [])

  const selectSearchKeyword = (keyword: string) => {
    browse.selectKeyword(keyword)
    setSearchHistoryIndex(-1)
  }

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (effectiveSourceIds.length === 0) return
    browse.commitSearch()
    setSearchHistoryIndex(-1)
  }

  const loadDetail = useCallback(async (
    summary: CMSVideoSummary,
    repositoryId: string,
    resume?: PlaybackHistoryEntry,
    isActive?: () => boolean
  ) => {
    await detailLoader.load(
      { siteId: repositoryId, videoId: summary.id, videoName: summary.name, resume, isActive },
      {
        onStart: () => {
          setSelectedSummary(summary)
          setDetail(null)
          setDetailSiteId(repositoryId)
          setDetailError(undefined)
          setDetailLoading(true)
          setPlayerState(null)
          setPlayerAppChrome(false)
          setView('detail')
        },
        onSuccess: (result) => {
          setDetail(result)
          if (resume) {
            setPlayerState({ sourceIndex: resume.sourceIndex, episodeIndex: resume.episodeIndex })
            setView('player')
          }
        },
        onError: setDetailError,
        onFinish: () => {
          setDetailLoading(false)
          if (resume) setPendingResume(null)
        }
      }
    )
  }, [detailLoader])

  const openDetail = async (summary: CMSVideoSummary, repositoryId = selectedSite?.id) => {
    if (!repositoryId || !bootstrap?.sites.some((site) => site.id === repositoryId)) return
    await loadDetail(summary, repositoryId)
  }

  const handleQuickResume = async (entry: PlaybackHistoryEntry) => {
    setPlaybackHistoryOpen(false)
    setActionError(undefined)
    const site = bootstrap?.sites.find((item) => item.id === entry.siteId)
    if (!site) {
      setActionError(`无法续播：源“${entry.siteName}”已删除或停用。`)
      return
    }
    setPendingResume(entry)
    if (selectedSite?.id === entry.siteId) return
    try {
      const next = await api.selectSite(entry.siteId)
      setBootstrap(next)
    } catch (error) {
      setPendingResume(null)
      setActionError(`无法切换续播源：${toErrorMessage(error)}`)
    }
  }

  useEffect(() => {
    const entry = pendingResume
    if (!entry || !selectedSite || selectedSite.id !== entry.siteId) return
    let cancelled = false
    void loadDetail(
      { id: entry.videoId, name: entry.videoTitle },
      entry.siteId,
      entry,
      () => !cancelled
    )
    return () => {
      cancelled = true
    }
  }, [loadDetail, pendingResume, selectedSite?.id])

  const applyBootstrap = (next: AppBootstrap) => {
    setBootstrap(next)
    setReloadKey((value) => value + 1)
  }

  if (!bootstrap) {
    return (
      <div className="app-shell" data-testid="app-shell">
        <div className="empty-state" style={{ margin: 'auto' }}>
          {bootError ? (
            <div className="banner error">启动失败：{bootError}</div>
          ) : (
            <span className="loading-inline">
              <span className="spinner" /> 正在加载 MacBox…
            </span>
          )}
        </div>
      </div>
    )
  }

  const totalSupported = bootstrap.sites.filter(
    (site) =>
      site.compatibility.kind !== 'unsupported' &&
      (!requiresSpiderAuthorization(site.compatibility) || site.spiderEnabled === true)
  ).length
  const zeroCompatible = bootstrap.sites.length > 0 && totalSupported === 0
  const noEnabledSites = bootstrap.sites.length === 0
  const canSearch = effectiveSourceIds.length > 0
  const searchPlaceholder = !canSearch
    ? customSearchScope && searchSources.length > 0
      ? '请至少选择一个搜索源'
      : '当前配置没有支持搜索的源'
    : customSearchScope
      ? `在已选 ${scopedRepositoryCount} 个源中搜索`
      : '搜索影片'
  const selectedDisplayName = allSourcesSelected ? '全部源' : selectedSite ? selectedSite.name : 'MacBox'
  const cloudLoggedIn = Boolean(cloudAuthStatus?.quark.loggedIn || cloudAuthStatus?.aliyun.loggedIn)
  const cloudLoginLabel = cloudAuthStatus?.quark.loggedIn && cloudAuthStatus?.aliyun.loggedIn
    ? '夸克 / 阿里云盘已登录 · 打开云盘登录'
    : cloudAuthStatus?.quark.loggedIn
      ? '夸克已登录 · 打开云盘登录'
      : cloudAuthStatus?.aliyun.loggedIn
        ? '阿里云盘已登录 · 打开云盘登录'
        : '云盘登录（官方扫码，凭证仅保存在系统安全存储）'
  // In follow mode the scope button does not repeat the source name: the picker on its left already shows it.
  const searchScopeLabel = customSearchScope
    ? effectiveSourceIds.length > 0
      ? `${effectiveSourceIds.length} 个源`
      : '未选择'
    : allSourcesSelected
      ? '全部源'
      : '跟随'

  // While a video plays it gets the whole window (IINA / Infuse style); the player header can bring the chrome back.
  const hideAppChrome = view === 'player' && !playerAppChrome

  return (
    <div className={`app-shell view-${view}${hideAppChrome ? " player-no-chrome" : ""}`} data-testid="app-shell">
      {!hideAppChrome && (
        <Sidebar
          bootstrap={bootstrap}
          selectedSiteId={bootstrap.selectedSiteId}
          onSelectSite={(id) => void handleSelectSite(id)}
          onOpenSettings={openSettings}
          onOpenVersion={() => setVersionOpen(true)}
          onUpdatePreferences={(patch) => {
            void handleUpdatePreferences(patch).catch(() => undefined)
          }}
          onSetSpiderEnabled={(id, enabled) => void handleSetSpiderEnabled(id, enabled)}
        />
      )}

      <main className={`main view-${view}`}>
        {!hideAppChrome && (
        <header className="topbar">
          <form
            className="search-form"
            onSubmit={handleSearchSubmit}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setSearchHistoryOpen(false)
                setSearchHistoryIndex(-1)
                setSearchScopeOpen(false)
                setSourcePickerOpen(false)
              }
            }}
          >
            <button
              type="button"
              className="btn small ghost search-source-picker-button"
              onClick={() => {
                setSourcePickerOpen((open) => !open)
                setSearchScopeOpen(false)
                setSearchHistoryOpen(false)
                setSearchHistoryIndex(-1)
              }}
              aria-label="切换搜索源"
              aria-expanded={sourcePickerOpen}
              data-testid="search-source-picker"
              title={`当前源：${selectedDisplayName}`}
            >
              <span className="search-source-picker-label">{selectedDisplayName}</span>
              <Icon name="chevron-down" size={12} />
            </button>
            {sourcePickerOpen && (
              <div className="history-popover search-source-menu" data-testid="search-source-menu" role="dialog" aria-label="切换搜索源">
                <div className="search-source-menu-header">
                  <h2>切换源</h2>
                  <p>{currentSource ? sourceDisplayName(currentSource) : '当前配置'} · 选择搜索与浏览使用的源</p>
                </div>
                <div className="search-source-menu-options">
                  <button
                    type="button"
                    className={`search-source-option${allSourcesSelected ? ' selected' : ''}`}
                    onClick={() => {
                      setSourcePickerOpen(false)
                      void handleSelectAllSources()
                    }}
                    aria-pressed={allSourcesSelected}
                    data-testid="search-source-all"
                  >
                    <span className="search-source-option-icon" aria-hidden="true"><Icon name="search" size={15} /></span>
                    <span className="search-source-option-copy">
                      <strong>全部源</strong>
                      <span>聚合搜索当前配置的 {searchSources.length} 个可搜索源</span>
                    </span>
                    <span className="search-source-option-check" aria-hidden="true">{allSourcesSelected ? '✓' : ''}</span>
                  </button>
                  {searchSources.length === 0 && <div className="history-empty">当前配置没有支持搜索的源</div>}
                  {searchSources.map((source) => {
                    const selected = !allSourcesSelected && source.id === selectedSite?.id
                    const site = bootstrap.sites.find((item) => item.id === source.id)
                    return (
                      <button
                        type="button"
                        className={`search-source-option${selected ? ' selected' : ''}`}
                        key={source.id}
                        onClick={() => {
                          setSourcePickerOpen(false)
                          void handleSelectSite(source.id)
                        }}
                        aria-pressed={selected}
                        data-testid="search-source-option"
                        data-source-id={source.id}
                      >
                        <span className="search-source-option-copy">
                          <strong title={source.name}>{source.name}</strong>
                          <span>{site ? compatibilityBadgeText(site.compatibility) : '可搜索源'}</span>
                        </span>
                        <span className="search-source-option-check" aria-hidden="true">{selected ? '✓' : ''}</span>
                      </button>
                    )
                  })}
                </div>
                <div className="search-source-menu-footer">右侧“范围”可自定义一次搜索使用哪些源</div>
              </div>
            )}
            <div className="search-field">
              <button
                type="submit"
                className="search-submit-icon"
                aria-label="搜索"
                title="搜索（回车）"
                disabled={!canSearch}
                data-testid="search-button"
              >
                <Icon name="search" size={15} />
              </button>
              <input
                ref={searchInputRef}
                className="search-input"
                value={browse.searchInput}
                onChange={(event) => browse.setSearchInput(event.target.value)}
                onFocus={() => {
                  setSearchHistoryOpen(true)
                  setSearchHistoryIndex(-1)
                  setSourcePickerOpen(false)
                  setSearchScopeOpen(false)
                }}
                onKeyDown={(event) => {
                  const count = bootstrap.searchHistory.length
                  if (event.key === 'ArrowDown' && count > 0) {
                    event.preventDefault()
                    setSearchHistoryOpen(true)
                    setSearchHistoryIndex((index) => (index + 1) % count)
                  } else if (event.key === 'ArrowUp' && count > 0) {
                    event.preventDefault()
                    setSearchHistoryOpen(true)
                    setSearchHistoryIndex((index) => (index <= 0 ? count - 1 : index - 1))
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setSearchHistoryOpen(false)
                    setSearchHistoryIndex(-1)
                  } else if (
                    event.key === 'Enter' &&
                    searchHistoryOpen &&
                    searchHistoryIndex >= 0 &&
                    bootstrap.searchHistory[searchHistoryIndex]
                  ) {
                    event.preventDefault()
                    selectSearchKeyword(bootstrap.searchHistory[searchHistoryIndex].keyword)
                  }
                }}
                placeholder={searchPlaceholder}
                disabled={!canSearch}
                data-testid="search-input"
                aria-label="搜索影片"
                aria-expanded={searchHistoryOpen && bootstrap.searchHistory.length > 0}
                aria-controls="search-history-list"
              />
              {canSearch && <kbd className="search-kbd">⌘K</kbd>}
            </div>
            <button
              type="button"
              className="btn small ghost search-scope-button"
              onClick={() => {
                setSearchScopeOpen((open) => !open)
                setSourcePickerOpen(false)
                setSearchHistoryOpen(false)
              }}
              aria-expanded={searchScopeOpen}
              data-testid="search-scope"
              title={customSearchScope
                ? effectiveSourceIds.length > 0
                  ? `自定义搜索范围：已选择 ${effectiveSourceIds.length} 个源`
                  : '自定义搜索范围：未选择源'
                : allSourcesSelected
                  ? '跟随搜索框左侧：全部源'
                  : `跟随搜索框左侧：${selectedSite?.name ?? '当前源'}`}
            >
              <span>范围</span>
              <span className="search-scope-button-label">{searchScopeLabel}</span>
              <Icon name="chevron-down" size={12} />
            </button>
            {searchScopeOpen && (
              <div className="history-popover search-scope" data-testid="search-scope-popover" role="dialog" aria-label="选择搜索源">
                <div className="search-scope-header">
                  <div>
                    <h2>选择搜索源</h2>
                    <p>{currentSource ? sourceDisplayName(currentSource) : '当前配置'} · {searchSources.length} 个可搜索源</p>
                  </div>
                  <button
                    type="button"
                    className="search-scope-close"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setSearchScopeOpen(false)}
                    aria-label="关闭搜索范围"
                  >
                    <Icon name="close" size={15} />
                  </button>
                </div>
                <div className={`search-scope-mode${customSearchScope ? ' custom' : ''}`}>
                  <span className="search-scope-mode-dot" aria-hidden="true" />
                  <div className="search-scope-mode-copy">
                    <strong>{customSearchScope ? '自定义范围' : '跟随搜索框左侧'}</strong>
                    <span>
                      {customSearchScope
                        ? effectiveSourceIds.length > 0
                          ? '切换源时保留此范围'
                          : '未选择源，选择后即可搜索'
                        : allSourcesSelected
                          ? '当前选择：全部源'
                          : `当前选择：${selectedSite?.name ?? '未选择'}`}
                    </span>
                  </div>
                  {customSearchScope && (
                    <button
                      type="button"
                      className="search-scope-follow"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        void handleUpdatePreferences({ searchScopeMode: 'follow', searchSourceIds: [] }).catch(() => undefined)
                      }}
                      data-testid="search-scope-follow"
                    >
                      恢复跟随
                    </button>
                  )}
                </div>
                <div className="search-scope-toolbar">
                  <span>已选 <strong>{effectiveSourceIds.length}</strong> / {searchSources.length}</span>
                  <div>
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        void handleUpdatePreferences({
                          searchScopeMode: 'custom',
                          searchSourceIds: searchSources.map((source) => source.id)
                        }).catch(() => undefined)
                      }}
                      disabled={searchSources.length === 0 || effectiveSourceIds.length === searchSources.length}
                      data-testid="search-scope-all"
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        void handleUpdatePreferences({ searchScopeMode: 'custom', searchSourceIds: [] }).catch(() => undefined)
                      }}
                      disabled={effectiveSourceIds.length === 0}
                      data-testid="search-scope-none"
                    >
                      全不选
                    </button>
                  </div>
                </div>
                <div className="search-scope-options">
                  {searchSources.length === 0 && <div className="history-empty">当前配置没有支持搜索的源</div>}
                  {searchSources.map((source) => {
                    const checked = effectiveSourceIds.includes(source.id)
                    const site = bootstrap.sites.find((item) => item.id === source.id)
                    return (
                      <label
                        className={`search-scope-row${checked ? ' selected' : ''}`}
                        key={source.id}
                        data-testid="search-scope-option"
                        data-source-id={source.id}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-label={`搜索源 ${source.name}`}
                          onChange={() => {
                            const next = checked
                              ? effectiveSourceIds.filter((id) => id !== source.id)
                              : [...effectiveSourceIds, source.id]
                            void handleUpdatePreferences({ searchScopeMode: 'custom', searchSourceIds: next }).catch(() => undefined)
                          }}
                        />
                        <span className="search-scope-name" title={source.name}>{source.name}</span>
                        {site && <span className="search-scope-kind">{compatibilityBadgeText(site.compatibility)}</span>}
                      </label>
                    )
                  })}
                </div>
                <div className="search-scope-footer">
                  {effectiveSourceIds.length === 0 && searchSources.length > 0
                    ? '至少选择一个源才能开始搜索'
                    : customSearchScope
                      ? '手动范围已保存，可随时恢复跟随'
                      : '搜索范围会随搜索框左侧的源自动更新'}
                </div>
              </div>
            )}
            {searchHistoryOpen && bootstrap.searchHistory.length > 0 && (
              <div className="history-popover search-history" id="search-history-list" data-testid="search-history">
                <div className="history-popover-head">
                  <span>最近搜索</span>
                  <div className="history-popover-actions">
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => openSettings('history')}
                      data-testid="open-search-history-settings"
                    >
                      管理
                    </button>
                    <ConfirmButton
                      label="清空"
                      confirmLabel="确认清空"
                      className="text-danger"
                      onConfirm={() => void api.clearSearchHistory().then(setBootstrap)}
                      testId="clear-search-history"
                    />
                  </div>
                </div>
                {bootstrap.searchHistory.map((entry, index) => (
                  <div className={`history-row${index === searchHistoryIndex ? ' active' : ''}`} key={entry.keyword}>
                    <button
                      type="button"
                      className="history-main"
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setSearchHistoryIndex(index)}
                      onClick={() => selectSearchKeyword(entry.keyword)}
                      role="option"
                      aria-selected={index === searchHistoryIndex}
                    >
                      <Icon name="search" size={13} />
                      <span>{entry.keyword}</span>
                    </button>
                    <button
                      type="button"
                      className="history-delete"
                      aria-label={`删除搜索记录 ${entry.keyword}`}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void api.removeSearchHistory(entry.keyword).then(setBootstrap)}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </form>
          <div
            className="history-anchor"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setPlaybackHistoryOpen(false)
            }}
          >
            <button
              type="button"
              className="btn small ghost recent-playback-button"
              onClick={() => setPlaybackHistoryOpen((open) => !open)}
              aria-expanded={playbackHistoryOpen}
              data-testid="recent-playback"
            >
              <Icon name="play" size={12} />
              最近播放
            </button>
            {playbackHistoryOpen && (
              <div className="history-popover playback-history" data-testid="playback-history">
                <div className="history-popover-head">
                  <span>最近播放</span>
                  <div className="history-popover-actions">
                    <button
                      type="button"
                      onClick={() => openSettings('history')}
                      data-testid="open-playback-history-settings"
                    >
                      管理
                    </button>
                    {visiblePlaybackHistory.length > 0 && (
                      <ConfirmButton
                        label="清空"
                        confirmLabel="确认清空"
                        className="text-danger"
                        onConfirm={() => void api.clearPlaybackHistory().then(setBootstrap)}
                        testId="clear-playback-history"
                      />
                    )}
                  </div>
                </div>
                {visiblePlaybackHistory.length === 0 ? (
                  <div className="history-empty">还没有播放记录</div>
                ) : (
                  visiblePlaybackHistory.map((entry) => {
                    const repository = bootstrap.sites.find((item) => item.id === entry.siteId)
                    const rootSourceId = repository
                      ? sourceIdForRepository(repository.configId, bootstrap.configs)
                      : undefined
                    const rootSource = bootstrap.configs.find((config) => config.id === rootSourceId)
                    const sourceName = rootSource ? sourceDisplayName(rootSource) : '已删除或停用的配置'
                    const repositoryName = repository?.name || entry.siteName
                    const progress = entry.durationSeconds > 0
                      ? Math.min(100, (entry.positionSeconds / entry.durationSeconds) * 100)
                      : 0
                    // The visible text is spread over several lines, so give the whole row one spoken name.
                    const spokenProgress = entry.completed
                      ? '已看完，从头播放'
                      : `已观看 ${formatTime(entry.positionSeconds)}，共 ${formatTime(entry.durationSeconds)}`
                    return (
                      <div className="playback-history-row" key={entry.id} data-testid="playback-history-entry">
                        <button
                          type="button"
                          className="playback-history-main"
                          onClick={() => void handleQuickResume(entry)}
                          data-testid="quick-resume"
                          aria-label={`${entry.videoTitle}，${entry.episodeTitle}，${spokenProgress}`}
                        >
                          <span className="playback-history-title">{entry.videoTitle}</span>
                          <span className="playback-history-meta">
                            {sourceName} · {repositoryName} · {entry.episodeTitle}
                          </span>
                          <span className="playback-history-time">
                            <span>
                              {entry.completed
                                ? '已看完'
                                : `${formatTime(entry.positionSeconds)} / ${formatTime(entry.durationSeconds)}`}
                            </span>
                            <span>
                              {new Date(entry.updatedAt).toLocaleString('zh-CN', {
                                month: 'numeric',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </span>
                          </span>
                          {/* Screen readers announce the progress from these values instead of the bar's width. */}
                          <span
                            className="playback-history-progress"
                            role="progressbar"
                            aria-label="播放进度"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.round(entry.completed ? 100 : progress)}
                            aria-valuetext={spokenProgress}
                          >
                            <span style={{ width: `${entry.completed ? 100 : progress}%` }} />
                          </span>
                        </button>
                        <button
                          type="button"
                          className="history-delete"
                          aria-label={`删除播放记录 ${entry.videoTitle}`}
                          onClick={() => removeHistory(entry)}
                        >
                          <Icon name="close" size={12} />
                        </button>
                      </div>
                    )
                  })
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-button cloud-login-trigger"
            onClick={() => openSettings('cloud')}
            title={cloudLoginLabel}
            aria-label={cloudLoginLabel}
            data-testid="open-cloud-login"
          >
            <Icon name="cloud" size={16} />
            {cloudLoggedIn && <span className="cloud-login-dot on" aria-hidden="true" />}
          </button>
        </header>
        )}
        {pendingHistoryRemoval && createPortal(
          <div className="undo-toast" role="status">
            <span>已删除播放记录「{pendingHistoryRemoval.title}」</span>
            <button type="button" onClick={undoHistoryRemoval} data-testid="undo-remove-playback-history">
              撤销
            </button>
          </div>,
          document.body
        )}

        <div className="content">
          {bootstrap.stateWarning && (
            <div className="banner warn" data-testid="state-warning">
              {bootstrap.stateWarning}
            </div>
          )}
          {zeroCompatible && (
            <div
              className="banner warn"
              data-testid="zero-compatible-warning"
              title="可切换到“全部”查看不支持原因，或在“设置 → 配置管理”中刷新 / 启用其他配置。"
            >
              当前没有兼容源，已暂停自动选择。
            </div>
          )}
          {actionError && <div className="banner error">{actionError}</div>}

          {noEnabledSites && (
            <div className="empty-state" data-testid="no-sites-state">
              暂无启用源。请在“设置 → 配置管理”中添加或启用配置。
            </div>
          )}

          {!selectedSite && !noEnabledSites && (
            <div className="empty-state" data-testid="no-selection-state">
              {zeroCompatible ? '当前没有可选的兼容源。' : '未选择源，请从左侧选择。'}
            </div>
          )}

          {selectedSite && view === 'browse' && (
            <BrowseView
              site={selectedSite}
              categories={browse.categories}
              categoriesError={browse.categoriesError}
              categoriesSupported={browse.categoriesSupported}
              onRetryCategories={browse.retryCategories}
              homeListUnavailable={browse.homeListUnavailable}
              latestSupported={browse.latestSupported}
              canSearchCurrentSite={browse.canSearchCurrentSite}
              searchHistory={bootstrap.searchHistory.map((entry) => entry.keyword)}
              onFocusSearch={() => searchInputRef.current?.focus()}
              onSearch={browse.selectKeyword}
              selectedCategoryId={browse.selectedCategoryId}
              categoryFilterUnsupported={browse.categoryFilterUnsupported}
              onSelectCategory={browse.selectCategory}
              page={browse.listPage}
              keyword={browse.searchKeyword}
              loading={browse.listLoading}
              error={browse.listError}
              onRetryList={browse.retryList}
              onOpenDetail={(summary, repositoryId) => void openDetail(summary, repositoryId)}
              onPageChange={browse.changePage}
              onSetSpiderEnabled={(id, enabled) => void handleSetSpiderEnabled(id, enabled)}
            />
          )}

          {detailSite && view === 'detail' && selectedSummary && (
            <DetailView
              site={detailSite}
              summary={selectedSummary}
              detail={detail}
              currentEpisode={playerState}
              loading={detailLoading}
              error={detailError}
              playbackHistory={bootstrap.playbackHistory}
              onBack={() => setView('browse')}
              onPlayEpisode={(sourceIndex, episodeIndex) => {
                setPlayerState({ sourceIndex, episodeIndex })
                setView('player')
              }}
            />
          )}

          {detailSite && view === 'player' && detail && playerState && (
            <PlayerView
              site={detailSite}
              detail={detail}
              sourceIndex={playerState.sourceIndex}
              episodeIndex={playerState.episodeIndex}
              playbackPreferences={bootstrap.playbackPreferences}
              playbackHistory={bootstrap.playbackHistory}
              onSaveProgress={handleSaveProgress}
              onUpdatePlaybackPreferences={handleUpdatePlaybackPreferences}
              onBack={() => setView('detail')}
              onNavigate={(sourceIndex, episodeIndex) =>
                setPlayerState({ sourceIndex, episodeIndex })
              }
              appChromeVisible={playerAppChrome}
              onToggleAppChrome={() => setPlayerAppChrome((visible) => !visible)}
            />
          )}
        </div>
      </main>

      {versionOpen && <VersionModal version={appVersion} onClose={() => setVersionOpen(false)} />}

      {settingsCategory !== null && (
        <SettingsCenter
          bootstrap={bootstrap}
          category={settingsCategory}
          onCategoryChange={setSettingsCategory}
          onClose={closeSettings}
          onImportLocal={async () => {
            const next = await api.importLocalConfig()
            applyBootstrap(next)
            return next
          }}
          onRefresh={async () => {
            const next = await api.refreshConfigs()
            applyBootstrap(next)
            return next
          }}
          onRefreshOne={async (configId) => {
            const next = await api.refreshConfig(configId)
            applyBootstrap(next)
            return next
          }}
          onSetEnabled={async (configId, enabled) => {
            const next = await api.setConfigEnabled(configId, enabled)
            applyBootstrap(next)
            return next
          }}
          onAddRemote={async (url, alias) => {
            const next = await api.addRemoteConfig(url, alias)
            applyBootstrap(next)
            return next
          }}
          onRemove={async (configId) => {
            const next = await api.removeConfig(configId)
            applyBootstrap(next)
            return next
          }}
          onUpdatePreferences={handleUpdatePreferences}
          onUpdatePlaybackPreferences={handleUpdatePlaybackPreferences}
          onClearSearchHistory={() => api.clearSearchHistory().then((next) => {
            setBootstrap(next)
            return next
          })}
          onClearPlaybackHistory={() => api.clearPlaybackHistory().then((next) => {
            setBootstrap(next)
            return next
          })}
          onCloudStatusChange={setCloudAuthStatus}
        />
      )}
    </div>
  )
}
