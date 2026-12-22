import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { AppBootstrap, CloudAuthStatusView, SiteView } from '../../shared/ipc'
import type { SourceLibraryPreferencesPatch } from '../../core/sourceLibrary'
import type {
  PlaybackHistoryEntry,
  PlaybackPreferencesPatch,
  PlaybackProgressInput
} from '../../core/playbackHistory'
import type { CMSCategory, CMSVideoDetail, CMSPage, CMSVideoSummary } from '../../core/cmsModels'
import {
  buildSearchSources,
  effectiveSearchSourceIds,
  sourceDisplayName,
  sourceIdForRepository,
  type ScopedSearchResult,
  type ScopedSearchVideo
} from '../../core/scopedSearch'
import { Sidebar } from './components/Sidebar'
import { BrowseView } from './components/BrowseView'
import { DetailView } from './components/DetailView'
import { PlayerView } from './components/PlayerView'
import { SettingsCenter } from './components/SettingsCenter'
import { Icon } from './components/Icon'
import type { SettingsCategory } from '../../shared/settingsCenter'
import { formatTime, toErrorMessage } from './utils'
import { compatibilityBadgeText } from '../../core/tvbox'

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
  const [playerState, setPlayerState] = useState<{ sourceIndex: number; episodeIndex: number } | null>(null)

  const [categories, setCategories] = useState<CMSCategory[]>([])
  const [selectedCategoryId, setSelectedCategoryId] = useState('')
  const [unsupportedCategorySiteIds, setUnsupportedCategorySiteIds] = useState<Set<string>>(() => new Set())
  const [searchInput, setSearchInput] = useState('')
  const [searchKeyword, setSearchKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [listPage, setListPage] = useState<CMSPage<CMSVideoSummary | ScopedSearchVideo> | null>(null)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | undefined>()
  const [searchWarning, setSearchWarning] = useState<string | undefined>()
  const [searchScopeOpen, setSearchScopeOpen] = useState(false)
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false)
  // Single settings state: one center, one active category (null = closed).
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory | null>(null)
  const [cloudAuthStatus, setCloudAuthStatus] = useState<CloudAuthStatusView | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [searchHistoryOpen, setSearchHistoryOpen] = useState(false)
  const [searchHistoryIndex, setSearchHistoryIndex] = useState(-1)
  const [playbackHistoryOpen, setPlaybackHistoryOpen] = useState(false)
  const [pendingResume, setPendingResume] = useState<PlaybackHistoryEntry | null>(null)

  const listSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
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
        // The native Huya adapter implements public room search itself, so the
        // rule's own `searchable` flag (the drpy2 rule has no search) does not hide it.
        searchable: site.searchable || site.compatibility.kind === 'huyaLive',
        isSupported:
          site.compatibility.kind !== 'unsupported' &&
          (site.compatibility.kind !== 'jsSpider' || site.spiderEnabled === true)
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

  // Reset browsing state whenever the active site changes.
  useEffect(() => {
    setView('browse')
    setSelectedSummary(null)
    setDetail(null)
    setDetailSiteId(undefined)
    setDetailError(undefined)
    setPlayerState(null)
    setCategories([])
    setSelectedCategoryId('')
    setSearchInput('')
    setSearchKeyword('')
    setPage(1)
    setListPage(null)
    setListError(undefined)
    setSearchWarning(undefined)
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

  // Debounced search (550 ms); Enter submits immediately.
  useEffect(() => {
    const trimmed = searchInput.trim()
    if (trimmed === searchKeyword) return
    const timer = setTimeout(() => {
      setSearchKeyword(trimmed)
      setPage(1)
      setView('browse')
      setSearchHistoryOpen(false)
      void recordSearch(trimmed)
    }, 550)
    return () => clearTimeout(timer)
  }, [searchInput, searchKeyword, recordSearch])

  const siteId = selectedSite?.id
  const siteKind = selectedSite?.compatibility.kind
  const siteBaseURL =
    selectedSite?.compatibility.kind === 'appleCMSJSON' ? selectedSite.compatibility.baseURL : ''

  const canBrowse =
    siteKind === 'appleCMSJSON' ||
    siteKind === 'huyaLive' ||
    (siteKind === 'jsSpider' && selectedSite?.spiderEnabled === true)
  useEffect(() => {
    if (!siteId || !canBrowse) {
      setCategories([])
      return
    }
    let cancelled = false
    api
      .cmsCategories(siteId)
      .then((items) => {
        if (!cancelled) setCategories(items)
      })
      .catch(() => {
        if (!cancelled) setCategories([])
      })
    return () => {
      cancelled = true
    }
  }, [siteId, canBrowse, siteBaseURL, reloadKey])

  // Browse the current source, or aggregate eligible sources in the current warehouse.
  useEffect(() => {
    const isSearch = searchKeyword !== ''
    if (!siteId || (!isSearch && !canBrowse) || (isSearch && effectiveSourceIds.length === 0)) {
      setListPage(null)
      setListLoading(false)
      setListError(
        isSearch && siteId
          ? searchSources.length > 0
            ? '请至少选择一个搜索源。'
            : '当前仓没有支持搜索的源。'
          : undefined
      )
      setSearchWarning(undefined)
      return
    }
    let cancelled = false
    const seq = ++listSeqRef.current
    setListLoading(true)
    setListError(undefined)
    setSearchWarning(undefined)
    const run = async () => {
      try {
        if (isSearch) {
          const result: ScopedSearchResult = await api.cmsSearchScoped({
            sourceIds: effectiveSourceIds,
            keyword: searchKeyword,
            page
          })
          if (cancelled || seq !== listSeqRef.current) return
          setListPage(result)
          const failureCount = result.failures.length
          if (failureCount === result.searchedRepositoryCount && failureCount > 0) {
            setListError(`全部 ${failureCount} 个源搜索失败，请稍后重试或调整搜索范围。`)
          } else if (failureCount > 0) {
            setSearchWarning(`${failureCount} / ${result.searchedRepositoryCount} 个源搜索失败，已显示其他源的结果。`)
          }
        } else {
          const result = await api.cmsVideos({ siteId, categoryId: selectedCategoryId || undefined, page })
          if (cancelled || seq !== listSeqRef.current) return
          setListPage(result)
          if (result.categoryFilterUnsupported) {
            setUnsupportedCategorySiteIds((current) => {
              if (current.has(siteId)) return current
              const next = new Set(current)
              next.add(siteId)
              return next
            })
            setSelectedCategoryId('')
            setPage(1)
          }
        }
      } catch (error) {
        if (cancelled || seq !== listSeqRef.current) return
        setListError(toErrorMessage(error))
        setListPage(null)
      } finally {
        if (!cancelled && seq === listSeqRef.current) setListLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
      if (isSearch) void api.cancelScopedSearch().catch(() => undefined)
    }
  }, [siteId, siteKind, canBrowse, siteBaseURL, searchKeyword, selectedCategoryId, page, reloadKey, effectiveSourceKey])

  useEffect(() => {
    setSelectedCategoryId('')
    setPage(1)
  }, [searchKeyword])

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
    if (
      enabled &&
      !window.confirm(
        '启用后，MacBox 才会下载并在主进程 QuickJS/WASM 沙箱中运行此源的远程 JS。脚本可经受限网络桥访问公开 HTTP(S) 地址；仅当播放规则返回 parse/jx 时，播放页才会在临时隔离网页中解析。两者都没有文件、进程、Shell、Node 或云盘凭证权限。请仅启用你信任的源。'
      )
    ) return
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
    setSearchInput(keyword)
    setSearchKeyword(keyword)
    setPage(1)
    setView('browse')
    setSearchHistoryOpen(false)
    setSearchHistoryIndex(-1)
    void recordSearch(keyword)
  }

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (effectiveSourceIds.length === 0) return
    const keyword = searchInput.trim()
    setSearchKeyword(keyword)
    setPage(1)
    setView('browse')
    setSearchHistoryOpen(false)
    setSearchHistoryIndex(-1)
    void recordSearch(keyword)
  }

  const openDetail = async (summary: CMSVideoSummary, repositoryId = selectedSite?.id) => {
    if (!repositoryId || !bootstrap?.sites.some((site) => site.id === repositoryId)) return
    const seq = ++detailSeqRef.current
    setSelectedSummary(summary)
    setDetail(null)
    setDetailSiteId(repositoryId)
    setDetailError(undefined)
    setDetailLoading(true)
    setPlayerState(null)
    setView('detail')
    try {
      const result = await api.cmsDetail({ siteId: repositoryId, videoId: summary.id })
      if (seq !== detailSeqRef.current) return
      setDetail(result)
    } catch (error) {
      if (seq !== detailSeqRef.current) return
      setDetailError(toErrorMessage(error))
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false)
    }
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
    const seq = ++detailSeqRef.current
    let cancelled = false
    setSelectedSummary({ id: entry.videoId, name: entry.videoTitle })
    setDetail(null)
    setDetailSiteId(entry.siteId)
    setDetailError(undefined)
    setDetailLoading(true)
    setPlayerState(null)
    setView('detail')
    const run = async () => {
      try {
        const result = await api.cmsDetail({ siteId: entry.siteId, videoId: entry.videoId })
        if (cancelled || seq !== detailSeqRef.current) return
        const source = result.playSources[entry.sourceIndex]
        if (!source || source.name.trim() !== entry.sourceName.trim()) {
          throw new Error(`原线路“${entry.sourceName}”已变化，未播放其他线路。`)
        }
        const episode = source.episodes[entry.episodeIndex]
        if (!episode || episode.title.trim() !== entry.episodeTitle.trim()) {
          throw new Error(`原选集“${entry.episodeTitle}”已变化或下线，未播放其他选集。`)
        }
        setDetail(result)
        setPlayerState({ sourceIndex: entry.sourceIndex, episodeIndex: entry.episodeIndex })
        setView('player')
      } catch (error) {
        if (!cancelled && seq === detailSeqRef.current) {
          setDetailError(`无法快速续播：${toErrorMessage(error)}`)
        }
      } finally {
        if (!cancelled && seq === detailSeqRef.current) {
          setDetailLoading(false)
          setPendingResume(null)
        }
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [pendingResume, selectedSite?.id])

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
      (site.compatibility.kind !== 'jsSpider' || site.spiderEnabled === true)
  ).length
  const zeroCompatible = bootstrap.sites.length > 0 && totalSupported === 0
  const noEnabledSites = bootstrap.sites.length === 0
  const canSearch = effectiveSourceIds.length > 0
  const searchPlaceholder = !canSearch
    ? customSearchScope && searchSources.length > 0
      ? '请至少选择一个搜索源'
      : '当前仓没有支持搜索的源'
    : customSearchScope
      ? `在已选 ${scopedRepositoryCount} 个源中搜索`
      : allSourcesSelected
        ? `搜索当前仓 ${scopedRepositoryCount} 个源`
        : `搜索 ${selectedSite?.name ?? '当前源'}`
  const selectedDisplayName = allSourcesSelected ? '全部源' : selectedSite ? selectedSite.name : 'MacBox'
  const searchScopeLabel = customSearchScope
    ? effectiveSourceIds.length > 0
      ? `${effectiveSourceIds.length} 个源`
      : '未选择'
    : allSourcesSelected
      ? '全部源'
      : selectedSite?.name ?? '当前源'

  return (
    <div className="app-shell" data-testid="app-shell">
      <Sidebar
        bootstrap={bootstrap}
        selectedSiteId={bootstrap.selectedSiteId}
        onSelectSite={(id) => void handleSelectSite(id)}
        onOpenSettings={openSettings}
        onUpdatePreferences={(patch) => {
          void handleUpdatePreferences(patch).catch(() => undefined)
        }}
        onSetSpiderEnabled={(id, enabled) => void handleSetSpiderEnabled(id, enabled)}
      />

      <main className={`main view-${view}`}>
        <header className="topbar">
          <div className="topbar-heading">
            <div className="topbar-title" title={allSourcesSelected ? '全部源' : selectedSite?.name}>
              {selectedDisplayName}
            </div>
            <div className="topbar-sub">{allSourcesSelected ? '当前仓 · 聚合搜索' : selectedSite ? '媒体库' : 'MacBox'}</div>
          </div>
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
              <span className="search-source-picker-prefix">源</span>
              <span className="search-source-picker-label">{selectedDisplayName}</span>
              <Icon name="chevron-down" size={12} />
            </button>
            {sourcePickerOpen && (
              <div className="history-popover search-source-menu" data-testid="search-source-menu" role="dialog" aria-label="切换搜索源">
                <div className="search-source-menu-header">
                  <h2>切换源</h2>
                  <p>{currentSource ? sourceDisplayName(currentSource) : '当前仓'} · 选择搜索与浏览使用的源</p>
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
                      <span>聚合搜索当前仓 {searchSources.length} 个可搜索源</span>
                    </span>
                    <span className="search-source-option-check" aria-hidden="true">{allSourcesSelected ? '✓' : ''}</span>
                  </button>
                  {searchSources.length === 0 && <div className="history-empty">当前仓没有支持搜索的源</div>}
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
              <Icon name="search" size={15} />
              <input
                ref={searchInputRef}
                className="search-input"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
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
            <button type="submit" className="btn primary search-submit" disabled={!canSearch} data-testid="search-button">
              搜索
            </button>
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
                    <p>{currentSource ? sourceDisplayName(currentSource) : '当前仓'} · {searchSources.length} 个可搜索源</p>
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
                  {searchSources.length === 0 && <div className="history-empty">当前仓没有支持搜索的源</div>}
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
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void api.clearSearchHistory().then(setBootstrap)}
                      data-testid="clear-search-history"
                    >
                      清空
                    </button>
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
                    {bootstrap.playbackHistory.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void api.clearPlaybackHistory().then(setBootstrap)}
                        data-testid="clear-playback-history"
                      >
                        清空
                      </button>
                    )}
                  </div>
                </div>
                {bootstrap.playbackHistory.length === 0 ? (
                  <div className="history-empty">还没有播放记录</div>
                ) : (
                  bootstrap.playbackHistory.map((entry) => {
                    const repository = bootstrap.sites.find((item) => item.id === entry.siteId)
                    const rootSourceId = repository
                      ? sourceIdForRepository(repository.configId, bootstrap.configs)
                      : undefined
                    const rootSource = bootstrap.configs.find((config) => config.id === rootSourceId)
                    const sourceName = rootSource ? sourceDisplayName(rootSource) : '已删除或停用的仓'
                    const repositoryName = repository?.name || entry.siteName
                    const progress = entry.durationSeconds > 0
                      ? Math.min(100, (entry.positionSeconds / entry.durationSeconds) * 100)
                      : 0
                    return (
                      <div className="playback-history-row" key={entry.id} data-testid="playback-history-entry">
                        <button
                          type="button"
                          className="playback-history-main"
                          onClick={() => void handleQuickResume(entry)}
                          data-testid="quick-resume"
                        >
                          <span className="playback-history-title">{entry.videoTitle}</span>
                          <span className="playback-history-meta">
                            {sourceName} / {repositoryName} · {entry.sourceName} · {entry.episodeTitle}
                          </span>
                          <span className="playback-history-time">
                            {entry.completed
                              ? '已看完 · 从头播放'
                              : `${formatTime(entry.positionSeconds)} / ${formatTime(entry.durationSeconds)}`}
                            {' · '}
                            {new Date(entry.updatedAt).toLocaleString('zh-CN', {
                              month: 'numeric',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </span>
                          <span className="playback-history-progress">
                            <span style={{ width: `${entry.completed ? 100 : progress}%` }} />
                          </span>
                        </button>
                        <button
                          type="button"
                          className="history-delete"
                          aria-label={`删除播放记录 ${entry.videoTitle}`}
                          onClick={() => void api.removePlaybackHistory(entry.id).then(setBootstrap)}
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
            className="btn small cloud-login-trigger"
            onClick={() => openSettings('cloud')}
            title="云盘官方扫码登录（凭证仅保存在系统安全存储）"
            aria-label="打开云盘官方扫码登录"
            data-testid="open-cloud-login"
          >
            <span
              className={`cloud-login-dot${cloudAuthStatus?.quark.loggedIn || cloudAuthStatus?.aliyun.loggedIn ? ' on' : ''}`}
              aria-hidden="true"
            />
            {cloudAuthStatus?.quark.loggedIn && cloudAuthStatus?.aliyun.loggedIn
              ? '夸克 / 阿里云盘已登录'
              : cloudAuthStatus?.quark.loggedIn
                ? '夸克已登录'
                : cloudAuthStatus?.aliyun.loggedIn
                  ? '阿里云盘已登录'
                  : '云盘登录'}
          </button>
        </header>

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
              title="可切换到“全部”查看不支持原因，或在“设置 → 仓管理”中刷新 / 启用其他仓。"
            >
              当前没有兼容源，已暂停自动选择。
            </div>
          )}
          {actionError && <div className="banner error">{actionError}</div>}

          {noEnabledSites && (
            <div className="empty-state" data-testid="no-sites-state">
              暂无启用源。请在“设置 → 仓管理”中添加或启用仓。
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
              categories={categories}
              selectedCategoryId={selectedCategoryId}
              categoryFilterUnsupported={siteId !== undefined && unsupportedCategorySiteIds.has(siteId)}
              onSelectCategory={(categoryId) => {
                setSelectedCategoryId(categoryId)
                setSearchInput('')
                setSearchKeyword('')
                setPage(1)
                setView('browse')
              }}
              page={listPage}
              keyword={searchKeyword}
              loading={listLoading}
              error={listError}
              searchWarning={searchWarning}
              onOpenDetail={(summary, repositoryId) => void openDetail(summary, repositoryId)}
              onPageChange={(nextPage) => setPage(nextPage)}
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
            />
          )}
        </div>
      </main>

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
