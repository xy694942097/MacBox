import { useMemo, useState, type JSX } from 'react'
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
import { Icon } from './Icon'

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
  if (site.compatibility.kind === 'appleCMSJSON' || site.compatibility.kind === 'huyaLive') return 'badge ok'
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
            onClick={onOpenConfig}
            title="配置管理"
            aria-label="配置管理"
            data-testid="open-config-collapsed"
          >
            <Icon name="settings" />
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
            <Icon name="appearance" />
          </button>
        </div>
      </aside>
    )
  }

  const hiddenCount = hiddenRepos.length + hiddenSites.length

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
              className={`icon-button${appearanceOpen ? ' active' : ''}`}
              onClick={() => setAppearanceOpen((value) => !value)}
              title="外观与主题色"
              aria-label="外观与主题色"
              aria-expanded={appearanceOpen}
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
        <span>站点</span>
        <button type="button" onClick={onOpenConfig} data-testid="open-config" title="配置管理">
          <Icon name="settings" size={12} />
          <span>配置管理</span>
        </button>
      </div>

      <div className="sidebar-controls">
        <div className="filter-field">
          <Icon name="search" size={13} />
          <input
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder="筛选站点"
            title="按站点名、key、域名或地址筛选"
            aria-label="筛选站点（支持站点名、key 或域名）"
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
          <div className="filter-fallback-hint" data-testid="site-filter-fallback-hint" title="当前配置没有协议兼容站点，已自动显示全部站点">
            无兼容站点，已显示全部
          </div>
        )}
      </div>

      <div className="site-list" data-testid="site-list">
        {effectiveFilter === 'hidden' ? (
          hiddenCount === 0 ? (
            <div className="empty-state small">没有已隐藏的站点。</div>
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
                      仓库{item.sourceHint ? ` · ${item.sourceHint}` : ''} · {item.siteCount} 个站点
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
                      title="恢复站点"
                      aria-label={`恢复站点 ${displayName}`}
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
          <div className="empty-state small">暂无配置。打开“配置管理”添加或导入。</div>
        ) : bootstrap.sites.length === 0 ? (
          <div className="empty-state small">暂无启用站点。请在配置管理中启用配置。</div>
        ) : groups.length === 0 ? (
          <div className="empty-state small">
            {queryInput.trim() !== ''
              ? `没有匹配「${queryInput.trim()}」的站点`
              : effectiveFilter === 'available'
                ? '没有未隐藏的可用站点'
                : effectiveFilter === 'unsupported'
                  ? '没有不支持的站点'
                  : '当前没有可显示的站点'}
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
              group.configSourceHint ? `来源：${group.configSourceHint}` : '',
              group.isMultiRepoChild && group.rootName ? `来自多仓：${group.rootName}` : ''
            ]
              .filter((line) => line !== '')
              .join('\n')
            return (
              <section className="repo-group" key={group.configId} data-testid={`repo-group-${token}`}>
                <div className="repo-group-head">
                  {!group.isHiddenRepo && (
                    <button
                      type="button"
                      className="repo-collapse-toggle"
                      onClick={() => toggleRepoCollapsed(group.configId)}
                      aria-label={group.isCollapsed ? '展开分组' : '折叠分组'}
                      aria-expanded={!group.isCollapsed}
                      title={group.isCollapsed ? '展开分组' : '折叠分组'}
                      data-testid={`repo-collapse-${token}`}
                    >
                      <Icon name={group.isCollapsed ? 'chevron-right' : 'chevron-down'} size={12} />
                    </button>
                  )}
                  <div className="repo-group-title" title={groupTooltip}>
                    <span className="repo-group-name">{group.configName || label}</span>
                    <span className="repo-group-meta">
                      {group.isMultiRepoChild && group.rootName ? `${group.rootName} · ` : ''}
                      {duplicateHint ? `${duplicateHint} · ` : ''}
                      {group.totalSupported} 可用
                      {group.totalUnsupported > 0 ? ` / ${group.totalUnsupported} 不支持` : ''}
                    </span>
                  </div>
                  {group.isHiddenRepo && group.hiddenByRepoId ? (
                    <button
                      type="button"
                      className="repo-action"
                      onClick={() => restoreRepo(group.hiddenByRepoId!)}
                      title="恢复仓库"
                      aria-label={`恢复仓库 ${group.hiddenRepoName ?? group.configName}`}
                      data-testid={`repo-restore-${token}`}
                    >
                      <Icon name="eye" size={13} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="repo-action"
                      onClick={() => hideRepo(group.configId)}
                      title="隐藏此仓库的全部站点"
                      aria-label={`隐藏仓库 ${group.configName}`}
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
                    已隐藏仓库{group.hiddenRepoName ? `「${group.hiddenRepoName}」` : ''}
                    {group.hiddenRepoSourceHint ? ` · ${group.hiddenRepoSourceHint}` : ''}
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
                      const displayName = site.name
                      const tooltip = [
                        site.name,
                        compatibilitySummaryText(site.compatibility),
                        site.key ? `key：${site.key}` : '',
                        site.api
                      ]
                        .filter((line) => line !== '')
                        .join('\n')
                      return (
                        <div className="site-row" key={site.id}>
                          <button
                            type="button"
                            className={`site-item${active ? ' active' : ''}${site.compatibility.kind === 'unsupported' ? ' unsupported' : ''}`}
                            onClick={() => onSelectSite(site.id)}
                            data-testid={`site-${site.key || site.name}`}
                            title={tooltip}
                          >
                            <span className="site-name">{displayName}</span>
                            <span className={`${siteBadgeClass(site)} site-badge`}>
                              {compatibilityBadgeText(site.compatibility)}
                            </span>
                          </button>
                          <div className="site-row-actions">
                            <button
                              type="button"
                              className="site-action"
                              onClick={() => hideSite(site.id)}
                              title="隐藏站点"
                              aria-label={`隐藏站点 ${displayName}`}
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
                                  aria-label={`上移站点 ${displayName}`}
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
                                  aria-label={`下移站点 ${displayName}`}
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
        <details className="sidebar-help">
          <summary>
            <Icon name="help" size={13} />
            <span>关于与格式支持</span>
          </summary>
          <div className="sidebar-help-body">
            预置真实源自动加载；支持远程 / 本地 TVBox 与 FongMi 多仓配置及失败缓存恢复。支持夸克官方扫码登录（凭证仅存系统安全存储）；不转存、不写入或删除云盘文件；播放器为 HTML5 + hls.js（MP4/M3U8），MKV/ASS 等不支持。
          </div>
        </details>
      </footer>
    </aside>
  )
}
