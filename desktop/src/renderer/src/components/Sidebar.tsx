import { useId, useMemo, useState, type CSSProperties, type FocusEvent, type JSX, type MouseEvent } from 'react'
import { version as appVersion } from '../../../../package.json'
import { createPortal } from 'react-dom'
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
  siteBadgeClass,
  sourceHost,
  siteStatus,
  sidebarFilterCounts
} from '../../../core/sourceLibrary'
import { compatibilityBadgeText, compatibilitySummaryText } from '../../../core/tvbox'
import type { SettingsCategory } from '../../../shared/settingsCenter'
import { Icon } from './Icon'

interface SidebarProps {
  bootstrap: AppBootstrap
  selectedSiteId?: string
  onSelectSite: (siteId: string) => void
  /** Every settings entry point opens the same settings center at one category. */
  onOpenSettings: (category: SettingsCategory) => void
  onOpenVersion: () => void
  onUpdatePreferences: (patch: SourceLibraryPreferencesPatch) => void
  onSetSpiderEnabled: (siteId: string, enabled: boolean) => void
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

function siteStatusLabel(site: SiteView): string {
  if (!site.runtimeSupport.supported) return site.runtimeSupport.reason ?? '当前平台不支持'
  switch (siteStatus(site)) {
    case 'ok':
      return '稳定'
    case 'testing':
      return '测试中'
    case 'unsupported':
      return '不支持'
  }
}

function siteBadgeText(site: SiteView): string {
  if (!site.runtimeSupport.supported) {
    return site.compatibility.kind === 'pythonSpider' ? '仅 macOS' : '当前平台不支持'
  }
  if (site.compatibility.kind === 'jsSpider' && !site.spiderEnabled) return 'JS 待启用'
  if (site.compatibility.kind === 'pythonSpider' && !site.spiderEnabled) return 'Python 待启用'
  return compatibilityBadgeText(site.compatibility)
}

export function SiteKindHelp({ site }: { site: Pick<SiteView, 'key' | 'name' | 'compatibility'> }): JSX.Element {
  const label = compatibilityBadgeText(site.compatibility)
  const summary = compatibilitySummaryText(site.compatibility)
  const tooltip = `源类型：${label}\n${summary}`
  const tooltipId = useId()
  const [tooltipStyle, setTooltipStyle] = useState<CSSProperties>()

  const showTooltip = (event: MouseEvent<HTMLButtonElement> | FocusEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const width = 220
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    const showBelow = rect.bottom + 120 < window.innerHeight
    setTooltipStyle({
      left,
      top: showBelow ? rect.bottom + 6 : undefined,
      bottom: showBelow ? undefined : window.innerHeight - rect.top + 6
    })
  }

  return (
    <button
      type="button"
      className="site-kind-help"
      aria-label={tooltip}
      aria-describedby={tooltipStyle ? tooltipId : undefined}
      data-testid={`site-kind-help-${site.key || site.name}`}
      data-source-kind={site.compatibility.kind}
      onMouseEnter={showTooltip}
      onMouseLeave={() => setTooltipStyle(undefined)}
      onFocus={showTooltip}
      onBlur={() => setTooltipStyle(undefined)}
    >
      <Icon name="help" size={12} />
      {tooltipStyle && createPortal(
        <span id={tooltipId} className="site-kind-tooltip" role="tooltip" style={tooltipStyle} data-testid="site-kind-tooltip">
          <strong>{label}</strong>
          <span>{summary}</span>
        </span>,
        document.body
      )}
    </button>
  )
}

// "可用" covers both stable and testing sources. When a config has both, name them separately so the
// total does not read as if every source were stable.
function groupCountText(group: SidebarSiteGroup): string {
  if (group.totalTesting === 0) return `${group.totalStable} 可用`
  return [
    group.totalStable > 0 ? `${group.totalStable} 稳定` : '',
    `${group.totalTesting} 测试中`,
    group.totalUnsupported > 0 ? `${group.totalUnsupported} 不支持` : ''
  ]
    .filter((part) => part !== '')
    .join(' · ')
}

function groupVisibleKey(group: SidebarSiteGroup): string {
  return group.configName.trim() === '' ? group.configId.slice(0, 10) : group.configName
}

export function Sidebar({
  bootstrap,
  selectedSiteId,
  onSelectSite,
  onOpenSettings,
  onOpenVersion,
  onUpdatePreferences,
  onSetSpiderEnabled
}: SidebarProps): JSX.Element {
  const prefs = bootstrap.preferences
  const [queryInput, setQueryInput] = useState('')
  // Filter and sort chips stay out of the way until asked for, unless a non-default choice is active
  // (then they stay visible so the list never looks filtered for no visible reason).
  const [filtersOpen, setFiltersOpen] = useState(false)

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
        isSupported: site.compatibility.kind !== 'unsupported' && site.runtimeSupport.supported,
        status: site.runtimeSupport.supported ? siteStatus(site) : 'unsupported'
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
        lastError: config.lastError,
        ...(config.url ? { url: config.url } : {}),
        ...(config.fileName ? { fileName: config.fileName } : {})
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

  const restoreAllHidden = () => {
    onUpdatePreferences({ hiddenSiteIds: [], hiddenRepoIds: [] })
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

  const hiddenRepos = useMemo(() => {
    if (effectiveFilter !== 'hidden') return []
    const byRepo = new Map<string, { repoId: string; name: string; sourceHint?: string; siteCount: number }>()
    for (const group of groups) {
      if (!group.isHiddenRepo || !group.hiddenByRepoId) continue
      const count = group.totalSupported + group.totalUnsupported
      const sourceHint = group.hiddenRepoSourceHint
      const existing = byRepo.get(group.hiddenByRepoId)
      if (existing) {
        existing.siteCount += count
        if (!existing.sourceHint && sourceHint) existing.sourceHint = sourceHint
      } else {
        byRepo.set(group.hiddenByRepoId, {
          repoId: group.hiddenByRepoId,
          name: group.hiddenRepoName ?? group.configName,
          ...(sourceHint ? { sourceHint } : {}),
          siteCount: count
        })
      }
    }
    return [...byRepo.values()]
  }, [effectiveFilter, groups])

  const hiddenSites = useMemo(() => {
    if (effectiveFilter !== 'hidden') return []
    return groups.flatMap((group) =>
      group.isHiddenRepo
        ? []
        : group.entries.map((entry) => ({
            entry,
            configName: group.configName,
            configHint: group.configNameDuplicate ? group.configSourceHint : undefined
          }))
    )
  }, [effectiveFilter, groups])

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
            <Icon name="expand" />
          </button>
          <div className="brand-mark" aria-hidden="true">
            <Icon name="brand" size={18} />
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={() => onOpenSettings('sources')}
            title="设置"
            aria-label="打开设置"
            data-testid="open-settings-collapsed"
          >
            <Icon name="settings" />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => onOpenSettings('appearance')}
            title="外观设置"
            aria-label="外观设置"
            data-testid="appearance-button-collapsed"
          >
            <Icon name="appearance" />
          </button>
        </div>
      </aside>
    )
  }

  const hiddenCount = hiddenRepos.length + hiddenSites.length
  const filtersVisible = filtersOpen || effectiveFilter !== 'available' || prefs.sortMode !== 'availability'
  const allSourcesSelected = prefs.siteSelectionMode === 'all'

  return (
    <aside className="sidebar" data-testid="sidebar">
      <div className="sidebar-header">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <Icon name="brand" size={18} />
          </div>
          <div className="brand-text">
            <div className="brand-name">MacBox</div>
          </div>
          <div className="brand-actions">
            <button
              type="button"
              className="icon-button"
              onClick={() => onOpenSettings('sources')}
              title="设置"
              aria-label="打开设置"
              data-testid="open-settings"
            >
              <Icon name="settings" />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => onOpenSettings('appearance')}
              title="外观与主题色"
              aria-label="外观与主题色"
              data-testid="appearance-button"
            >
              <Icon name="appearance" />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => onUpdatePreferences({ sidebarCollapsed: true })}
              title="折叠侧栏"
              aria-label="折叠侧栏"
              data-testid="sidebar-collapse"
            >
              <Icon name="collapse" />
            </button>
          </div>
        </div>
      </div>

      <div className="sidebar-section-title">
        <span>配置与源</span>
        <button type="button" onClick={() => onOpenSettings('sources')} data-testid="open-config" title="配置管理">
          <span>配置管理</span>
        </button>
      </div>

      <div className="sidebar-controls">
        <div className="filter-field">
          <Icon name="search" size={13} />
          <input
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder="筛选源"
            title="按源名、key、域名或地址筛选"
            aria-label="筛选源（支持源名、key 或域名）"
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
        <button
          type="button"
          className={`filter-toggle${filtersVisible ? ' active' : ''}`}
          onClick={() => setFiltersOpen((open) => !open)}
          aria-expanded={filtersVisible}
          title="筛选与排序"
          aria-label="筛选与排序"
          data-testid="site-filter-toggle"
        >
          <Icon name="filter" size={14} />
        </button>
      </div>
      {filtersVisible && (
        <div className="sidebar-filters">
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
        </div>
      )}
        {effectiveFilter !== prefs.siteFilterMode && (
          <div className="filter-fallback-hint" data-testid="site-filter-fallback-hint" title="当前配置没有协议兼容源，已自动显示全部源">
            无兼容源，已显示全部
          </div>
        )}
      </div>

      <div className="site-list" data-testid="site-list">
        {effectiveFilter === 'hidden' ? (
          hiddenCount === 0 ? (
            <div className="empty-state small">没有已隐藏的源或配置。</div>
          ) : (
            <div className="hidden-restore" data-testid="hidden-restore-list">
              <div className="hidden-restore-head">
                <span>已隐藏 {hiddenCount} 项</span>
                <button type="button" className="text-button" onClick={restoreAllHidden} data-testid="hidden-restore-all">
                  全部恢复
                </button>
              </div>
              {hiddenRepos.map((item) => (
                <div className="hidden-row" key={`repo-${item.repoId}`} data-testid={`hidden-repo-${item.repoId}`}>
                  <div className="hidden-row-copy">
                    <span className="hidden-row-name">{item.name}</span>
                    <span className="hidden-row-meta">
                      配置{item.sourceHint ? ` · ${item.sourceHint}` : ''} · {item.siteCount} 个源
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() => restoreRepo(item.repoId)}
                    data-testid={`repo-restore-${item.repoId}`}
                  >
                    恢复
                  </button>
                </div>
              ))}
              {hiddenSites.map(({ entry, configName, configHint }) => {
                const site = siteById.get(entry.id)
                if (!site) return null
                const displayName = site.name
                return (
                  <div className="hidden-row" key={entry.id} data-testid={`hidden-site-${site.key || site.name}`}>
                    <div className="hidden-row-copy">
                      <span className="hidden-row-name">{displayName}</span>
                      <span className="hidden-row-meta">
                        {configName}
                        {configHint ? ` · ${configHint}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn small ghost"
                      onClick={() => restoreSite(site.id)}
                      title="恢复源"
                      aria-label={`恢复源 ${displayName}`}
                      data-testid={`site-restore-${site.key || site.name}`}
                    >
                      恢复
                    </button>
                  </div>
                )
              })}
            </div>
          )
        ) : bootstrap.configs.length === 0 ? (
          <div className="empty-state small">还没有配置。打开“设置 → 配置管理”添加或导入。</div>
        ) : bootstrap.sites.length === 0 ? (
          <div className="empty-state small">暂无启用源。请在“设置 → 配置管理”中启用配置。</div>
        ) : groups.length === 0 ? (
          <div className="empty-state small">
            {queryInput.trim() !== ''
              ? `没有匹配「${queryInput.trim()}」的源`
              : effectiveFilter === 'available'
                ? '没有未隐藏的可用源'
                : effectiveFilter === 'unsupported'
                  ? '没有不支持的源'
                  : '当前没有可显示的源'}
          </div>
        ) : (
          groups.map((group) => {
            const visibleIds = group.entries.map((entry) => entry.id)
            const token = group.configId
            const label = groupVisibleKey(group)
            const duplicateHint = group.configNameDuplicate ? group.configSourceHint : undefined
            const groupTooltip = [
              group.configName,
              group.configAlias && group.originalConfigName !== group.configName
                ? `原名：${group.originalConfigName}`
                : '',
              group.configSourceHint ? `类型：${group.configSourceHint}` : '',
              group.isMultiRepoChild && group.rootName ? `来自多仓：${group.rootName}` : ''
            ]
              .filter((line) => line !== '')
              .join('\n')
            return (
              <section className="repo-group" key={group.configId} data-testid={`repo-group-${token}`}>
                <div className="repo-group-head">
                  {group.isHiddenRepo ? (
                    <div className="repo-group-title repo-group-title-static" title={groupTooltip}>
                      <span className="repo-group-name">{group.configName || label}</span>
                      <span className="repo-group-meta">
                        {group.isMultiRepoChild && group.rootName ? `${group.rootName} · ` : ''}
                        {duplicateHint ? `${duplicateHint} · ` : ''}
                        {groupCountText(group)}
                      </span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="repo-group-toggle"
                      onClick={() => toggleRepoCollapsed(group.configId)}
                      aria-label={group.isCollapsed ? `展开配置 ${group.configName}` : `折叠配置 ${group.configName}`}
                      aria-expanded={!group.isCollapsed}
                      title={group.isCollapsed ? `展开配置：${group.configName}` : `折叠配置：${group.configName}`}
                      data-testid={`repo-collapse-${token}`}
                    >
                      <span className="repo-collapse-toggle" aria-hidden="true">
                        <Icon name={group.isCollapsed ? 'chevron-right' : 'chevron-down'} size={12} />
                      </span>
                      <span className="repo-group-title" title={groupTooltip}>
                        <span className="repo-group-name">{group.configName || label}</span>
                        <span className="repo-group-meta">
                          {group.isMultiRepoChild && group.rootName ? `${group.rootName} · ` : ''}
                          {duplicateHint ? `${duplicateHint} · ` : ''}
                          {groupCountText(group)}
                        </span>
                      </span>
                    </button>
                  )}
                  {group.isHiddenRepo && group.hiddenByRepoId ? (
                    <button
                      type="button"
                      className="repo-action"
                      onClick={() => restoreRepo(group.hiddenByRepoId!)}
                      title="恢复配置"
                      aria-label={`恢复配置 ${group.hiddenRepoName ?? group.configName}`}
                      data-testid={`repo-restore-${token}`}
                    >
                      <Icon name="eye" size={13} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="repo-action"
                      onClick={() => hideRepo(group.configId)}
                      title="隐藏此配置的全部源"
                      aria-label={`隐藏配置 ${group.configName}`}
                      data-testid={`repo-hide-${token}`}
                    >
                      <Icon name="eye-off" size={13} />
                    </button>
                  )}
                </div>
                {group.lastError && (
                  <div className="repo-error" title={group.lastError} data-testid={`repo-error-${token}`}>
                    加载失败：{group.lastError}
                  </div>
                )}
                {group.isHiddenRepo ? (
                  <div className="repo-hidden-note">
                    已隐藏配置{group.hiddenRepoName ? `「${group.hiddenRepoName}」` : ''}
                    {group.hiddenRepoSourceHint ? ` · ${group.hiddenRepoSourceHint}` : ''}
                  </div>
                ) : group.isCollapsed ? null : (
                  <div className="site-rows">
                    {group.entries.map((entry, index) => {
                      const site = siteById.get(entry.id)
                      if (!site) return null
                      const active = !allSourcesSelected && site.id === selectedSiteId
                      const displayName = site.name
                      const tooltip = [
                        site.name,
                        `状态：${siteStatusLabel(site)}`,
                        `类型：${compatibilityBadgeText(site.compatibility)}`,
                        // The full address can carry keys or tokens, so the tooltip only names the host.
                        sourceHost(site.api) ? `域名：${sourceHost(site.api)}` : '',
                        site.key ? `key：${site.key}` : ''
                      ]
                        .filter((line) => line !== '')
                        .join('\n')
                      return (
                        <div className="site-row" key={site.id}>
                          <button
                            type="button"
                            className={`site-item${active ? ' active' : ''}${site.compatibility.kind === 'unsupported' || !site.runtimeSupport.supported ? ' unsupported' : ''}`}
                            onClick={() => onSelectSite(site.id)}
                            data-testid={`site-${site.key || site.name}`}
                            title={tooltip}
                            aria-label={`${displayName}，${siteStatusLabel(site)}`}
                          >
                            <span className="site-name">{displayName}</span>
                            <span
                              className={`${siteBadgeClass(site)} site-badge`}
                              title={siteStatusLabel(site)}
                              aria-label={siteStatusLabel(site)}
                            >
                              {siteBadgeText(site)}
                            </span>
                          </button>
                          <SiteKindHelp site={site} />
                          <div className="site-row-actions">
                            {(site.compatibility.kind === 'jsSpider' || site.compatibility.kind === 'pythonSpider')
                              && site.runtimeSupport.supported && (
                              <button
                                type="button"
                                className="site-action"
                                onClick={() => onSetSpiderEnabled(site.id, !site.spiderEnabled)}
                                title={
                                  site.compatibility.kind === 'pythonSpider'
                                    ? site.spiderEnabled ? '停用此源的远程 Python 脚本' : '明确启用此源的远程 Python 脚本'
                                    : site.spiderEnabled ? '停用此源的远程 JS' : '明确启用此源的远程 JS'
                                }
                                aria-label={`${site.spiderEnabled ? '停用' : '启用'} ${site.compatibility.kind === 'pythonSpider' ? 'Python' : 'JS'} Spider ${displayName}`}
                                data-testid={`site-spider-toggle-${site.key || site.name}`}
                                style={{ fontSize: 11, fontWeight: 650 }}
                              >
                                {site.spiderEnabled ? '停' : '启'}
                              </button>
                            )}
                            <button
                              type="button"
                              className="site-action"
                              onClick={() => hideSite(site.id)}
                              title="隐藏源"
                              aria-label={`隐藏源 ${displayName}`}
                              data-testid={`site-hide-${site.key || site.name}`}
                            >
                              <Icon name="eye-off" size={13} />
                            </button>
                            {prefs.sortMode === 'manual' && (
                              <>
                                <button
                                  type="button"
                                  className="site-action"
                                  disabled={index === 0}
                                  onClick={() => moveSite(group.configId, site.id, 'up', visibleIds)}
                                  title="上移"
                                  aria-label={`上移源 ${displayName}`}
                                  data-testid={`site-move-up-${site.key || site.name}`}
                                >
                                  <Icon name="arrow-up" size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="site-action"
                                  disabled={index === group.entries.length - 1}
                                  onClick={() => moveSite(group.configId, site.id, 'down', visibleIds)}
                                  title="下移"
                                  aria-label={`下移源 ${displayName}`}
                                  data-testid={`site-move-down-${site.key || site.name}`}
                                >
                                  <Icon name="arrow-down" size={13} />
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

      <footer className="sidebar-footer">
        <button
          type="button"
          className="sidebar-version"
          onClick={onOpenVersion}
          title="查看版本与更新说明"
          data-testid="open-version"
        >
          <Icon name="info" size={13} />
          <span>版本 {appVersion}</span>
        </button>
      </footer>
    </aside>
  )
}
