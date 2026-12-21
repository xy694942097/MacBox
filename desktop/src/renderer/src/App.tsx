import {  useEffect, useMemo, useRef, useState , type JSX } from 'react'
import type { AppBootstrap, CloudAuthStatusView, SiteView } from '../../shared/ipc'
import type { SourceLibraryPreferencesPatch } from '../../core/sourceLibrary'
import type { CMSCategory, CMSVideoDetail, CMSPage, CMSVideoSummary } from '../../core/cmsModels'
import { Sidebar } from './components/Sidebar'
import { BrowseView } from './components/BrowseView'
import { DetailView } from './components/DetailView'
import { PlayerView } from './components/PlayerView'
import { ConfigModal } from './components/ConfigModal'
import { Icon } from './components/Icon'
import { CloudLoginModal } from './components/CloudLoginModal'
import { toErrorMessage } from './utils'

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
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | undefined>()
  const [playerState, setPlayerState] = useState<{ sourceIndex: number; episodeIndex: number } | null>(null)

  const [categories, setCategories] = useState<CMSCategory[]>([])
  const [selectedCategoryId, setSelectedCategoryId] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [searchKeyword, setSearchKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [listPage, setListPage] = useState<CMSPage | null>(null)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | undefined>()
  const [configOpen, setConfigOpen] = useState(false)
  const [cloudLoginOpen, setCloudLoginOpen] = useState(false)
  const [cloudAuthStatus, setCloudAuthStatus] = useState<CloudAuthStatusView | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const listSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const selectedSite: SiteView | undefined = useMemo(() => {
    if (!bootstrap) return undefined
    return bootstrap.sites.find((site) => site.id === bootstrap.selectedSiteId)
  }, [bootstrap])

  // Expose platform for native window chrome spacing.
  useEffect(() => {
    document.documentElement.dataset.platform = api.platform
  }, [])

  // ⌘K / Ctrl+K focuses the library search field (IINA-style quick access).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        const input = searchInputRef.current
        if (!input || input.disabled) return
        event.preventDefault()
        input.focus()
        input.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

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
    setDetailError(undefined)
    setPlayerState(null)
    setCategories([])
    setSelectedCategoryId('')
    setSearchInput('')
    setSearchKeyword('')
    setPage(1)
    setListPage(null)
    setListError(undefined)
    setActionError(undefined)
  }, [bootstrap?.selectedSiteId])

  // Debounced search (550 ms); Enter submits immediately.
  useEffect(() => {
    const trimmed = searchInput.trim()
    if (trimmed === searchKeyword) return
    const timer = setTimeout(() => {
      setSearchKeyword(trimmed)
      setPage(1)
      setView('browse')
    }, 550)
    return () => clearTimeout(timer)
  }, [searchInput, searchKeyword])

  const siteId = selectedSite?.id
  const siteKind = selectedSite?.compatibility.kind
  const siteBaseURL =
    selectedSite?.compatibility.kind === 'appleCMSJSON' ? selectedSite.compatibility.baseURL : ''

  // Load categories for the current Apple CMS site.
  useEffect(() => {
    if (!siteId || siteKind !== 'appleCMSJSON') {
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
  }, [siteId, siteKind, siteBaseURL, reloadKey])

  // Load browse list or search results. Wogg only supports search, not category browsing.
  useEffect(() => {
    const isAppleCMS = siteKind === 'appleCMSJSON'
    const isWoggSearch = siteKind === 'woggCloud' && searchKeyword !== ''
    if (!siteId || (!isAppleCMS && !isWoggSearch)) {
      setListPage(null)
      setListLoading(false)
      setListError(undefined)
      return
    }
    let cancelled = false
    const seq = ++listSeqRef.current
    setListLoading(true)
    setListError(undefined)
    const run = async () => {
      try {
        const result = isWoggSearch
          ? await api.cmsSearch({ siteId, keyword: searchKeyword, page: 1 })
          : searchKeyword !== ''
            ? await api.cmsSearch({ siteId, keyword: searchKeyword, page })
            : await api.cmsVideos({ siteId, categoryId: selectedCategoryId || undefined, page })
        if (cancelled || seq !== listSeqRef.current) return
        setListPage(result)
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
    }
  }, [siteId, siteKind, siteBaseURL, searchKeyword, selectedCategoryId, page, reloadKey])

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

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    setSearchKeyword(searchInput.trim())
    setPage(1)
    setView('browse')
  }

  const openDetail = async (summary: CMSVideoSummary) => {
    if (!selectedSite) return
    const seq = ++detailSeqRef.current
    setSelectedSummary(summary)
    setDetail(null)
    setDetailError(undefined)
    setDetailLoading(true)
    setPlayerState(null)
    setView('detail')
    try {
      const result = await api.cmsDetail({ siteId: selectedSite.id, videoId: summary.id })
      if (seq !== detailSeqRef.current) return
      setDetail(result)
    } catch (error) {
      if (seq !== detailSeqRef.current) return
      setDetailError(toErrorMessage(error))
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false)
    }
  }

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
    (site) => site.compatibility.kind !== 'unsupported'
  ).length
  const zeroCompatible = bootstrap.sites.length > 0 && totalSupported === 0
  const noEnabledSites = bootstrap.sites.length === 0
  const canSearch =
    selectedSite?.compatibility.kind === 'appleCMSJSON' ||
    selectedSite?.compatibility.kind === 'woggCloud'
  const searchPlaceholder = canSearch ? '搜索影片' : '当前站点不支持搜索'
  const selectedDisplayName = selectedSite ? selectedSite.name : 'MacBox'

  return (
    <div className="app-shell" data-testid="app-shell">
      <Sidebar
        bootstrap={bootstrap}
        selectedSiteId={bootstrap.selectedSiteId}
        onSelectSite={(id) => void handleSelectSite(id)}
        onOpenConfig={() => setConfigOpen(true)}
        onUpdatePreferences={(patch) => {
          void handleUpdatePreferences(patch).catch(() => undefined)
        }}
      />

      <main className={`main view-${view}`}>
        <header className="topbar">
          <div className="topbar-heading">
            <div className="topbar-title" title={selectedSite?.name}>
              {selectedDisplayName}
            </div>
            <div className="topbar-sub">{selectedSite ? '媒体库' : 'MacBox'}</div>
          </div>
          <form className="search-form" onSubmit={handleSearchSubmit}>
            <div className="search-field">
              <Icon name="search" size={15} />
              <input
                ref={searchInputRef}
                className="search-input"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder={searchPlaceholder}
                disabled={!canSearch}
                data-testid="search-input"
                aria-label="搜索影片"
              />
              {canSearch && <kbd className="search-kbd">⌘K</kbd>}
            </div>
            <button type="submit" className="btn primary search-submit" disabled={!canSearch} data-testid="search-button">
              搜索
            </button>
          </form>
          <button
            type="button"
            className="btn small cloud-login-trigger"
            onClick={() => setCloudLoginOpen(true)}
            title="云盘官方扫码登录（凭证仅保存在系统安全存储）"
            aria-label="打开云盘官方扫码登录"
            data-testid="open-cloud-login"
          >
            <span
              className={`cloud-login-dot${cloudAuthStatus?.quark.loggedIn ? ' on' : ''}`}
              aria-hidden="true"
            />
            {cloudAuthStatus?.quark.loggedIn ? '夸克已登录' : '云盘登录'}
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
              title="可切换到“全部”查看不支持原因，或在配置管理中刷新 / 启用其他配置。"
            >
              当前没有兼容站点，已暂停自动选择。
            </div>
          )}
          {actionError && <div className="banner error">{actionError}</div>}

          {noEnabledSites && (
            <div className="empty-state" data-testid="no-sites-state">
              暂无启用站点。请在配置管理中添加或启用配置。
            </div>
          )}

          {!selectedSite && !noEnabledSites && (
            <div className="empty-state" data-testid="no-selection-state">
              {zeroCompatible ? '当前没有可选的兼容站点。' : '未选择站点，请从左侧选择。'}
            </div>
          )}

          {selectedSite && view === 'browse' && (
            <BrowseView
              site={selectedSite}
              categories={categories}
              selectedCategoryId={selectedCategoryId}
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
              onOpenDetail={(summary) => void openDetail(summary)}
              onPageChange={(nextPage) => setPage(nextPage)}
            />
          )}

          {selectedSite && view === 'detail' && selectedSummary && (
            <DetailView
              site={selectedSite}
              summary={selectedSummary}
              detail={detail}
              loading={detailLoading}
              error={detailError}
              onBack={() => setView('browse')}
              onPlayEpisode={(sourceIndex, episodeIndex) => {
                setPlayerState({ sourceIndex, episodeIndex })
                setView('player')
              }}
            />
          )}

          {selectedSite && view === 'player' && detail && playerState && (
            <PlayerView
              site={selectedSite}
              detail={detail}
              sourceIndex={playerState.sourceIndex}
              episodeIndex={playerState.episodeIndex}
              onBack={() => setView('detail')}
              onNavigate={(sourceIndex, episodeIndex) =>
                setPlayerState({ sourceIndex, episodeIndex })
              }
            />
          )}
        </div>
      </main>

      {cloudLoginOpen && (
        <CloudLoginModal
          onClose={() => setCloudLoginOpen(false)}
          onStatusChange={setCloudAuthStatus}
        />
      )}

      {configOpen && (
        <ConfigModal
          bootstrap={bootstrap}
          onClose={() => setConfigOpen(false)}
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
        />
      )}
    </div>
  )
}
