import {  useMemo, useState , type JSX } from 'react'
import type { AppBootstrap, SiteView } from '../../../shared/ipc'
import type {
  LibraryConfigMeta,
  LibrarySiteDescriptor,
  SidebarSiteGroup,
  SiteFilterMode,
  SiteSortMode,
  SourceLibraryPreferencesPatch
} from '../../../core/sourceLibrary'
import {
  SourceLibraryQuery,
  buildSidebarGroups,
  effectiveSiteFilter,
  sidebarFilterCounts
} from '../../../core/sourceLibrary'
import { compatibilityBadgeText, compatibilitySummaryText } from '../../../core/tvbox'

interface SidebarProps {
  bootstrap: AppBootstrap
  selectedSiteId?: string
  onSelectSite: (siteId: string) => void
  onOpenConfig: () => void
  onUpdatePreferences: (patch: SourceLibraryPreferencesPatch) => void
}

const FILTER_OPTIONS: Array<{ mode: SiteFilterMode; label: string; countKey: 'available' | 'all' | 'unsupported' | 'hidden' }> = [
  { mode: 'available', label: '可用', countKey: 'available' },
  { mode: 'all', label: '全部', countKey: 'all' },
  { mode: 'unsupported', label: '不支持', countKey: 'unsupported' },
  { mode: 'hidden', label: '已隐藏', countKey: 'hidden' }
]

const SORT_OPTIONS: Array<{ mode: SiteSortMode; label: string }> = [
  { mode: 'manual', label: '手动' },
  { mode: 'name', label: '名称' },
  { mode: 'availability', label: '可用' }
]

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

function siteBadgeClass(site: SiteView): string {
  if (site.compatibility.kind === 'appleCMSJSON') return 'badge ok'
  if (site.compatibility.kind === 'woggCloud') return 'badge warn'
  return 'badge bad'
}

function groupVisibleKey(group: SidebarSiteGroup): string {
  return group.configName.trim() === '' ? group.configId.slice(0, 10) : group.configName
}

export function Sidebar({
  bootstrap,
  selectedSiteId,
  onSelectSite,
  onOpenConfig,
  onUpdatePreferences
}: SidebarProps): JSX.Element {
  const prefs = bootstrap.preferences
  const [queryInput, setQueryInput] = useState('')
  const [appearanceOpen, setAppearanceOpen] = useState(false)

  const siteById = useMemo(() => new Map(bootstrap.sites.map((site) => [site.id, site])), [bootstrap.sites])

  const descriptors = useMemo<LibrarySiteDescriptor[]>(
    () =>
      bootstrap.sites.map((site) => ({
        id: site.id,
        configId: site.configId,
        configName: site.configName,
        name: site.name,
        key: site.key,
        api: site.api,
        isSupported: site.compatibility.kind !== 'unsupported'
      })),
    [bootstrap.sites]
  )

  const configMetas = useMemo<LibraryConfigMeta[]>(
    () =>
      bootstrap.configs.map((config) => ({
        id: config.id,
        name: config.name,
        parentId: config.parentId,
        enabled: config.enabled,
        isRepository: config.kind === 'repository',
        lastError: config.lastError
      })),
    [bootstrap.configs]
  )

  const counts = useMemo(
    () => sidebarFilterCounts(descriptors, configMetas, prefs),
    [descriptors, configMetas, prefs]
  )
  const effectiveFilter = effectiveSiteFilter(prefs.siteFilterMode, counts)
  const groups = useMemo(
    () => buildSidebarGroups(descriptors, configMetas, prefs, effectiveFilter, queryInput),
    [descriptors, configMetas, prefs, effectiveFilter, queryInput]
  )

  const enabledLeafConfigs = bootstrap.configs.filter(
    (config) => config.kind !== 'repository' && config.enabled
  )
  const supportedCount = counts.available
  const unsupportedCount = counts.unsupported

  const hideSite = (siteId: string) => {
    if (prefs.hiddenSiteIds.includes(siteId)) return
    onUpdatePreferences({ hiddenSiteIds: [...prefs.hiddenSiteIds, siteId] })
  }

  const restoreSite = (siteId: string) => {
    onUpdatePreferences({ hiddenSiteIds: prefs.hiddenSiteIds.filter((id) => id !== siteId) })
  }

  const hideRepo = (configId: string) => {
    if (prefs.hiddenRepoIds.includes(configId)) return
    onUpdatePreferences({ hiddenRepoIds: [...prefs.hiddenRepoIds, configId] })
  }

  const restoreRepo = (repoId: string) => {
    onUpdatePreferences({ hiddenRepoIds: prefs.hiddenRepoIds.filter((id) => id !== repoId) })
  }

  const toggleRepoCollapsed = (configId: string) => {
    const next = prefs.collapsedRepoIds.includes(configId)
      ? prefs.collapsedRepoIds.filter((id) => id !== configId)
      : [...prefs.collapsedRepoIds, configId]
    onUpdatePreferences({ collapsedRepoIds: next })
  }

  const moveSite = (configId: string, movingSiteId: string, direction: 'up' | 'down', visibleIds: string[]) => {
    if (prefs.sortMode !== 'manual') return
    const allForConfig = descriptors.filter((site) => site.configId === configId)
    const currentManualIds = SourceLibraryQuery.manualIds(allForConfig, configId, prefs)
    const newOrder = SourceLibraryQuery.reorderedIds(movingSiteId, direction, visibleIds, currentManualIds)
    if (!newOrder) return
    onUpdatePreferences({
      siteOrderByRepo: { ...prefs.siteOrderByRepo, [configId]: newOrder }
    })
  }

  if (prefs.sidebarCollapsed) {
    return (
      <aside className="sidebar collapsed" data-testid="collapsed-sidebar">
        <div className="collapsed-rail">
          <button
            type="button"
            className="icon-button"
            onClick={() => onUpdatePreferences({ sidebarCollapsed: false })}
            title="展开侧栏"
            aria-label="展开侧栏"
            data-testid="sidebar-expand"
          >
            »
          </button>
          <div className="brand-mark">M</div>
          <button
            type="button"
            className="icon-button"
            onClick={onOpenConfig}
            title="配置管理"
            aria-label="配置管理"
            data-testid="open-config-collapsed"
          >
            配
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => {
              onUpdatePreferences({ sidebarCollapsed: false })
              setAppearanceOpen(true)
            }}
            title="外观设置"
            aria-label="外观设置"
            data-testid="appearance-button-collapsed"
          >
            色
          </button>
        </div>
      </aside>
    )
  }

  return (
    <aside className="sidebar" data-testid="sidebar">
      <div className="sidebar-header">
        <div className="brand">
          <div className="brand-mark">M</div>
          <div className="brand-text">
            <div className="brand-name">MacBox</div>
            <div className="brand-sub">Electron 桌面版 · 第三阶段</div>
          </div>
          <div className="brand-actions">
            <button
              type="button"
              className={`icon-button${appearanceOpen ? ' active' : ''}`}
              onClick={() => setAppearanceOpen((value) => !value)}
              title="外观与主题色"
              aria-label="外观与主题色"
              data-testid="appearance-button"
            >
              外
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => onUpdatePreferences({ sidebarCollapsed: true })}
              title="折叠侧栏"
              aria-label="折叠侧栏"
              data-testid="sidebar-collapse"
            >
              «
            </button>
          </div>
        </div>
        {appearanceOpen && (
          <div className="appearance-panel" data-testid="appearance-panel">
            <div className="appearance-row">
              <span className="appearance-label">外观</span>
              <div className="chip-row">
                {APPEARANCE_MODES.map((item) => (
                  <button
                    key={item.mode}
                    type="button"
                    className={`mini-chip${prefs.appearanceMode === item.mode ? ' active' : ''}`}
                    onClick={() => onUpdatePreferences({ appearanceMode: item.mode })}
                    data-testid={`appearance-mode-${item.mode}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="appearance-row">
              <span className="appearance-label">主题色</span>
              <div className="chip-row">
                {ACCENT_THEMES.map((item) => (
                  <button
                    key={item.accent}
                    type="button"
                    className={`accent-chip${prefs.accentTheme === item.accent ? ' active' : ''}`}
                    onClick={() => onUpdatePreferences({ accentTheme: item.accent })}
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
        )}
      </div>

      <div className="sidebar-section-title">
        <span>站点列表</span>
        <button type="button" onClick={onOpenConfig} data-testid="open-config">
          配置管理
        </button>
      </div>
      <div className="config-name" title={bootstrap.configs.map((config) => config.name).join(' / ')}>
        {enabledLeafConfigs.length} 个启用配置 · {supportedCount} 个可用
        {unsupportedCount > 0 ? ` · ${unsupportedCount} 个不支持` : ''}
        {counts.hidden > 0 ? ` · ${counts.hidden} 个已隐藏` : ''}
      </div>

      <div className="sidebar-controls">
        <div className="filter-field">
          <input
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder="筛选站点名称、key 或域名"
            aria-label="筛选站点名称或域名"
            data-testid="site-filter-input"
          />
          {queryInput !== '' && (
            <button
              type="button"
              className="filter-clear"
              onClick={() => setQueryInput('')}
              aria-label="清空筛选"
              data-testid="site-filter-clear"
            >
              ×
            </button>
          )}
        </div>
        <div className="chip-row filter-chips">
          {FILTER_OPTIONS.map((item) => (
            <button
              key={item.mode}
              type="button"
              className={`mini-chip${effectiveFilter === item.mode ? ' active' : ''}`}
              onClick={() => onUpdatePreferences({ siteFilterMode: item.mode })}
              data-testid={`site-filter-${item.mode}`}
              title={`筛选：${item.label}（${counts[item.countKey]}）`}
            >
              {item.label} {counts[item.countKey]}
            </button>
          ))}
        </div>
        <div className="chip-row sort-chips">
          <span className="sort-label">排序</span>
          {SORT_OPTIONS.map((item) => (
            <button
              key={item.mode}
              type="button"
              className={`mini-chip${prefs.sortMode === item.mode ? ' active' : ''}`}
              onClick={() => onUpdatePreferences({ sortMode: item.mode })}
              data-testid={`site-sort-${item.mode}`}
            >
              {item.label}
            </button>
          ))}
        </div>
        {effectiveFilter !== prefs.siteFilterMode && (
          <div className="filter-fallback-hint" data-testid="site-filter-fallback-hint">
            当前配置没有协议兼容站点，已显示全部站点
          </div>
        )}
      </div>

      <div className="site-list" data-testid="site-list">
        {bootstrap.configs.length === 0 ? (
          <div className="empty-state small">
            还没有配置文件。打开“配置管理”添加远程配置或导入本地 JSON 后，站点会出现在这里。
          </div>
        ) : bootstrap.sites.length === 0 ? (
          <div className="empty-state small">当前没有启用的站点。请在配置管理中启用配置，或检查配置是否包含站点。</div>
        ) : groups.length === 0 ? (
          <div className="empty-state small">
            {queryInput.trim() !== ''
              ? `没有匹配「${queryInput.trim()}」的站点。可以清空筛选或切换到“全部”。`
              : effectiveFilter === 'available'
                ? '当前没有未隐藏的可用站点。可切换到“全部”或“已隐藏”查看。'
                : effectiveFilter === 'unsupported'
                  ? '没有不支持的站点。'
                  : effectiveFilter === 'hidden'
                    ? '没有已隐藏的站点或仓库。'
                    : '当前没有可显示的站点。'}
          </div>
        ) : (
          groups.map((group) => {
            const visibleIds = group.entries.map((entry) => entry.id)
            const token = group.configId
            const label = groupVisibleKey(group)
            return (
              <section className="repo-group" key={group.configId} data-testid={`repo-group-${token}`}>
                <div className="repo-group-head">
                  {!group.isHiddenRepo && (
                    <button
                      type="button"
                      className="repo-collapse-toggle"
                      onClick={() => toggleRepoCollapsed(group.configId)}
                      aria-label={group.isCollapsed ? '展开分组' : '折叠分组'}
                      data-testid={`repo-collapse-${token}`}
                    >
                      {group.isCollapsed ? '▸' : '▾'}
                    </button>
                  )}
                  <div className="repo-group-title" title={group.rootName ? `${group.configName} · 来自多仓 ${group.rootName}` : group.configName}>
                    <span className="repo-group-name">{group.configName || label}</span>
                    <span className="repo-group-meta">
                      {group.isMultiRepoChild && group.rootName ? `${group.rootName} · ` : ''}
                      {group.totalSupported} 可用
                      {group.totalUnsupported > 0 ? ` / ${group.totalUnsupported} 不支持` : ''}
                    </span>
                  </div>
                  {group.isHiddenRepo && group.hiddenByRepoId ? (
                    <button
                      type="button"
                      className="repo-action"
                      onClick={() => restoreRepo(group.hiddenByRepoId!)}
                      data-testid={`repo-restore-${token}`}
                    >
                      恢复
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="repo-action"
                      onClick={() => hideRepo(group.configId)}
                      title="隐藏此仓库的全部站点"
                      data-testid={`repo-hide-${token}`}
                    >
                      隐藏
                    </button>
                  )}
                </div>
                {group.lastError && (
                  <div className="repo-error" data-testid={`repo-error-${token}`}>
                    加载/刷新失败：{group.lastError}（已保留缓存配置）
                  </div>
                )}
                {group.isHiddenRepo ? (
                  <div className="repo-hidden-note">
                    已隐藏仓库{group.hiddenRepoName ? `「${group.hiddenRepoName}」` : ''}，点击“恢复”重新显示。
                  </div>
                ) : group.isCollapsed ? (
                  <div className="repo-collapsed-note" data-testid={`repo-collapsed-${token}`}>
                    已折叠 · {group.entries.length} 个站点
                  </div>
                ) : (
                  <div className="site-rows">
                    {group.entries.map((entry, index) => {
                      const site = siteById.get(entry.id)
                      if (!site) return null
                      const active = site.id === selectedSiteId
                      const isHiddenView = effectiveFilter === 'hidden'
                      return (
                        <div className="site-row" key={site.id}>
                          <button
                            type="button"
                            className={`site-item${active ? ' active' : ''}`}
                            onClick={() => onSelectSite(site.id)}
                            data-testid={`site-${site.key || site.name}`}
                            title={`${site.name}\n${site.api}`}
                          >
                            <div className="site-item-top">
                              <span className="site-name">{site.name}</span>
                              <span className={siteBadgeClass(site)}>{compatibilityBadgeText(site.compatibility)}</span>
                            </div>
                            <div className="site-summary">{compatibilitySummaryText(site.compatibility)}</div>
                          </button>
                          <div className="site-row-actions">
                            {isHiddenView ? (
                              <button
                                type="button"
                                className="site-action"
                                onClick={() => restoreSite(site.id)}
                                title="恢复站点"
                                aria-label={`恢复站点 ${site.name}`}
                                data-testid={`site-restore-${site.key || site.name}`}
                              >
                                恢复
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="site-action"
                                onClick={() => hideSite(site.id)}
                                title="隐藏站点"
                                aria-label={`隐藏站点 ${site.name}`}
                                data-testid={`site-hide-${site.key || site.name}`}
                              >
                                隐藏
                              </button>
                            )}
                            {prefs.sortMode === 'manual' && !isHiddenView && (
                              <>
                                <button
                                  type="button"
                                  className="site-action"
                                  disabled={index === 0}
                                  onClick={() => moveSite(group.configId, site.id, 'up', visibleIds)}
                                  title="上移"
                                  aria-label={`上移站点 ${site.name}`}
                                  data-testid={`site-move-up-${site.key || site.name}`}
                                >
                                  ↑
                                </button>
                                <button
                                  type="button"
                                  className="site-action"
                                  disabled={index === group.entries.length - 1}
                                  onClick={() => moveSite(group.configId, site.id, 'down', visibleIds)}
                                  title="下移"
                                  aria-label={`下移站点 ${site.name}`}
                                  data-testid={`site-move-down-${site.key || site.name}`}
                                >
                                  ↓
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })
        )}
      </div>

      <div className="sidebar-footer">
        预置真实源自动加载；支持远程 / 本地 TVBox 配置、FongMi 多仓与失败缓存恢复。不登录、不转存、不写入或删除云盘文件；播放器仍为 HTML5 +
        hls.js（MP4/M3U8），MKV/ASS 等明确不支持。
      </div>
    </aside>
  )
}
