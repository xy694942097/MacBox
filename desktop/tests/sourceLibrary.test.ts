import { describe, expect, it } from 'vitest'
import {
  CONFIG_ALIAS_MAX_LENGTH,
  SiteSelectionResolver,
  SourceLibraryQuery,
  applySourceLibraryPreferencesPatch,
  buildConfigDisplayInfo,
  buildSidebarGroups,
  configAliasFor,
  configDisplayName,
  configFallbackName,
  configSourceLabel,
  defaultSourceLibraryPreferences,
  effectiveSiteFilter,
  normalizeConfigAlias,
  normalizeSourceLibraryPreferences,
  selectionCandidates,
  sidebarFilterCounts,
  sourceHost,
  type LibraryConfigMeta,
  type LibrarySiteDescriptor,
  type SourceLibraryPreferences
} from '../src/core/sourceLibrary'

const configs: LibraryConfigMeta[] = [
  { id: 'preset', name: '预置仓', enabled: true },
  { id: 'repo-root', name: '多仓总入口', enabled: true, isRepository: true },
  { id: 'child-a', name: '甲仓', parentId: 'repo-root', enabled: true },
  { id: 'child-b', name: '乙仓', parentId: 'repo-root', enabled: true },
  { id: 'local', name: '本地配置', enabled: true },
  { id: 'disabled', name: '停用配置', enabled: false }
]

const sites: LibrarySiteDescriptor[] = [
  { id: 's1', configId: 'preset', configName: '预置仓', name: '360采集', key: '360zy', api: 'https://360.example.com/api.php/provide/vod', isSupported: true },
  { id: 's2', configId: 'preset', configName: '预置仓', name: '玩偶哥哥', key: 'wogg', api: 'https://www.wogg.net/', isSupported: true },
  { id: 's3', configId: 'child-a', configName: '甲仓', name: 'CMS 站 A', key: 'a-key', api: 'https://alpha.example.com/api', isSupported: true },
  { id: 's4', configId: 'child-a', configName: '甲仓', name: '坏站点', key: 'bad', api: 'https://bad.example.com/api', isSupported: false },
  { id: 's5', configId: 'child-b', configName: '乙仓', name: 'CMS 站 B', key: 'b-key', api: 'https://beta.example.com/api', isSupported: true },
  { id: 's6', configId: 'local', configName: '本地配置', name: '本地站点', key: 'local-key', api: 'https://local.example.com/api', isSupported: true },
  { id: 's7', configId: 'disabled', configName: '停用配置', name: '停用站点', key: 'off', api: 'https://off.example.com/', isSupported: true }
]

function prefs(overrides: Partial<SourceLibraryPreferences> = {}): SourceLibraryPreferences {
  return { ...defaultSourceLibraryPreferences(), ...overrides }
}

describe('SourceLibraryPreferences', () => {
  it('defaults fresh preferences to availability and respects persisted sort modes', () => {
    expect(defaultSourceLibraryPreferences().sortMode).toBe('availability')
    expect(normalizeSourceLibraryPreferences({ sortMode: 'manual' }).sortMode).toBe('manual')
    expect(normalizeSourceLibraryPreferences({ sortMode: 'name' }).sortMode).toBe('name')
  })

  it('persists follow/custom scope and all-source selection, migrating legacy explicit IDs to custom', () => {
    expect(defaultSourceLibraryPreferences().searchScopeMode).toBe('follow')
    expect(defaultSourceLibraryPreferences().siteSelectionMode).toBe('single')
    expect(normalizeSourceLibraryPreferences({ searchSourceIds: ['s2'] }).searchScopeMode).toBe('custom')
    expect(normalizeSourceLibraryPreferences({ searchSourceIds: [] }).searchScopeMode).toBe('follow')
    const normalized = normalizeSourceLibraryPreferences({
      searchScopeMode: 'custom',
      searchSourceIds: [],
      siteSelectionMode: 'all'
    })
    expect(normalized.searchScopeMode).toBe('custom')
    expect(normalized.searchSourceIds).toEqual([])
    expect(normalized.siteSelectionMode).toBe('all')
    expect(applySourceLibraryPreferencesPatch(normalized, {
      searchScopeMode: 'follow',
      siteSelectionMode: 'single'
    })).toMatchObject({ searchScopeMode: 'follow', siteSelectionMode: 'single' })
  })

  it('falls back to defaults for missing or invalid persisted values', () => {
    expect(normalizeSourceLibraryPreferences(undefined)).toEqual(defaultSourceLibraryPreferences())
    const normalized = normalizeSourceLibraryPreferences({
      sidebarCollapsed: 'yes',
      hiddenSiteIds: ['s1', 's1', 3, '  '],
      hiddenRepoIds: ['child-a', null],
      collapsedRepoIds: 'nope',
      sortMode: 'bogus',
      siteOrderByRepo: { preset: ['s2', 's1', 4], bad: 'x' },
      appearanceMode: 'blue',
      accentTheme: 'pink',
      siteFilterMode: 'hidden',
      configAliases: { 'remote-a': '  老刘贝  ', 'remote-b': '   ', 'remote-c': 42, '  ': 'bad' },
      siteAliases: { s1: '旧的逐站别名应被忽略' }
    })
    expect(normalized.hiddenSiteIds).toEqual(['s1'])
    expect(normalized.hiddenRepoIds).toEqual(['child-a'])
    expect(normalized.collapsedRepoIds).toEqual([])
    expect(normalized.sortMode).toBe('availability')
    expect(normalized.siteOrderByRepo).toEqual({ preset: ['s2', 's1'] })
    expect(normalized.appearanceMode).toBe('system')
    expect(normalized.accentTheme).toBe('blue')
    expect(normalized.siteFilterMode).toBe('hidden')
    expect(normalized.configAliases).toEqual({ 'remote-a': '老刘贝' })
    expect('siteAliases' in normalized).toBe(false)
    expect(normalized.enabledSpiderSiteIds).toEqual([])
    const authorized = normalizeSourceLibraryPreferences({
      enabledSpiderSiteIds: ['js-a', 'js-a', 42, '  ', 'js-b']
    })
    expect(authorized.enabledSpiderSiteIds).toEqual(['js-a', 'js-b'])
    expect(applySourceLibraryPreferencesPatch(authorized, {
      enabledSpiderSiteIds: ['js-b']
    }).enabledSpiderSiteIds).toEqual(['js-b'])
  })

  it('applies partial patches including appearance and accent themes', () => {
    const base = prefs()
    const patched = applySourceLibraryPreferencesPatch(base, {
      appearanceMode: 'dark',
      accentTheme: 'teal',
      hiddenSiteIds: ['s1'],
      sortMode: 'name'
    })
    expect(patched.appearanceMode).toBe('dark')
    expect(patched.accentTheme).toBe('teal')
    expect(patched.hiddenSiteIds).toEqual(['s1'])
    expect(patched.sortMode).toBe('name')
    expect(patched.siteFilterMode).toBe('available')
    const withAliases = applySourceLibraryPreferencesPatch(base, {
      configAliases: { 'remote-a': '  老刘贝  ', 'remote-b': '', 'remote-c': '   ' }
    })
    expect(withAliases.configAliases).toEqual({ 'remote-a': '老刘贝' })
    const cleared = applySourceLibraryPreferencesPatch(withAliases, { configAliases: {} })
    expect(cleared.configAliases).toEqual({})
    expect(applySourceLibraryPreferencesPatch(cleared, { sortMode: 'name' }).configAliases).toEqual({})
  })
})

describe('configuration aliases', () => {
  it('normalizes alias input and falls back to original config name or hostname', () => {
    expect(normalizeConfigAlias('  老刘贝  ')).toBe('老刘贝')
    expect(normalizeConfigAlias('   ')).toBe('')
    expect(normalizeConfigAlias(42)).toBe('')
    expect(normalizeConfigAlias('x'.repeat(CONFIG_ALIAS_MAX_LENGTH + 20))).toHaveLength(CONFIG_ALIAS_MAX_LENGTH)
    const raw = {
      id: 'remote-a',
      name: '单文件远程配置',
      url: 'https://raw.liucn.cc/box/m.json'
    }
    expect(configFallbackName(raw)).toBe('单文件远程配置')
    expect(configDisplayName(raw, { 'remote-a': '  老刘贝  ' })).toBe('老刘贝')
    expect(configAliasFor('remote-a', { 'remote-a': ' 老刘贝 ' })).toBe('老刘贝')
    // Alias is keyed by stable config ID, so refresh/rename keeps it.
    expect(configDisplayName({ ...raw, name: '刷新后的配置名' }, { 'remote-a': '老刘贝' })).toBe('老刘贝')
    // Blank/whitespace alias falls back to the original name.
    expect(configDisplayName(raw, { 'remote-a': '   ' })).toBe('单文件远程配置')
    expect(configDisplayName(raw, {})).toBe('单文件远程配置')
    // Missing/blank original name falls back to hostname, then local file name.
    expect(
      configDisplayName({ id: 'remote-host', name: '   ', url: 'https://raw.liucn.cc/box/m.json' }, {})
    ).toBe('raw.liucn.cc')
    expect(
      configDisplayName({ id: 'local-a', name: '', fileName: 'my-config.json' }, {})
    ).toBe('my-config.json')
    expect(configDisplayName({ id: 'empty', name: '' }, {})).toBe('未命名配置')
    expect(configSourceLabel(raw)).toBe('raw.liucn.cc/box/m.json')
    expect(configSourceLabel({ url: 'https://example.com/', fileName: 'ignored.json' })).toBe('example.com')
    expect(configSourceLabel({ fileName: 'local.json' })).toBe('local.json')
  })

  it('selects sidebar config display names by stable config ID with fallback and duplicate hints', () => {
    const aliasConfigs: LibraryConfigMeta[] = [
      {
        id: 'remote-a',
        name: '单文件远程配置',
        url: 'https://raw.liucn.cc/box/m.json',
        enabled: true
      },
      {
        id: 'remote-b',
        name: '另一个远程配置',
        url: 'https://other.example.com/box/other.json',
        enabled: true
      },
      {
        id: 'remote-host',
        name: '   ',
        url: 'https://host-only.example.com/config.json',
        enabled: true
      },
      {
        id: 'repo-root',
        name: '多仓总入口',
        url: 'https://repo.example.com/list.json',
        enabled: true,
        isRepository: true
      },
      {
        id: 'child-a',
        name: '甲仓',
        parentId: 'repo-root',
        url: 'https://repo.example.com/a.json',
        enabled: true
      }
    ]
    const aliasSites: LibrarySiteDescriptor[] = [
      { id: 'ra', configId: 'remote-a', configName: '单文件远程配置', name: '站点 A', key: 'a', api: '', isSupported: true },
      { id: 'rb', configId: 'remote-b', configName: '另一个远程配置', name: '站点 B', key: 'b', api: '', isSupported: true },
      { id: 'rh', configId: 'remote-host', configName: '   ', name: '主机站点', key: 'h', api: '', isSupported: true },
      { id: 'ca', configId: 'child-a', configName: '甲仓', name: '子仓站点', key: 'c', api: '', isSupported: true }
    ]
    const aliased = buildSidebarGroups(
      aliasSites,
      aliasConfigs,
      prefs({ configAliases: { 'remote-a': '老刘贝', 'repo-root': '我的多仓' } }),
      'available',
      ''
    )
    const remoteA = aliased.find((group) => group.configId === 'remote-a')!
    expect(remoteA.configName).toBe('老刘贝')
    expect(remoteA.originalConfigName).toBe('单文件远程配置')
    expect(remoteA.configAlias).toBe('老刘贝')
    expect(remoteA.configSourceHint).toBe('raw.liucn.cc/box/m.json')
    expect(remoteA.configNameDuplicate).toBe(false)
    expect(remoteA.entries[0].name).toBe('站点 A')

    const remoteB = aliased.find((group) => group.configId === 'remote-b')!
    expect(remoteB.configName).toBe('另一个远程配置')
    expect(remoteB.originalConfigName).toBe('另一个远程配置')
    expect(remoteB.configAlias).toBeUndefined()

    const hostOnly = aliased.find((group) => group.configId === 'remote-host')!
    expect(hostOnly.configName).toBe('host-only.example.com')

    const childA = aliased.find((group) => group.configId === 'child-a')!
    expect(childA.configName).toBe('甲仓')
    expect(childA.rootName).toBe('我的多仓')
    expect(childA.entries[0].name).toBe('子仓站点')

    // A child alias changes only that config entry; root alias stays available for multi-repo context.
    const childAliased = buildSidebarGroups(
      aliasSites,
      aliasConfigs,
      prefs({ configAliases: { 'child-a': '甲仓别名', 'repo-root': '我的多仓' } }),
      'available',
      ''
    )
    const childAliasGroup = childAliased.find((group) => group.configId === 'child-a')!
    expect(childAliasGroup.configName).toBe('甲仓别名')
    expect(childAliasGroup.originalConfigName).toBe('甲仓')
    expect(childAliasGroup.rootName).toBe('我的多仓')

    // Blank/whitespace aliases fall back rather than hiding the config's fallback name.
    const blankAlias = buildSidebarGroups(
      aliasSites,
      aliasConfigs,
      prefs({ configAliases: { 'remote-a': '   ', 'remote-host': '' } }),
      'available',
      ''
    )
    expect(blankAlias.find((group) => group.configId === 'remote-a')!.configName).toBe('单文件远程配置')
    expect(blankAlias.find((group) => group.configId === 'remote-host')!.configName).toBe('host-only.example.com')

    // Duplicate aliases are allowed and each entry carries a distinct source hint.
    const duplicatePrefs = prefs({
      configAliases: { 'remote-a': '老刘贝', 'remote-b': ' 老刘贝 ', 'child-a': '老刘贝' }
    })
    const duplicateGroups = buildSidebarGroups(aliasSites, aliasConfigs, duplicatePrefs, 'available', '')
    const duplicateA = duplicateGroups.find((group) => group.configId === 'remote-a')!
    const duplicateB = duplicateGroups.find((group) => group.configId === 'remote-b')!
    const duplicateChild = duplicateGroups.find((group) => group.configId === 'child-a')!
    expect(duplicateA.configName).toBe('老刘贝')
    expect(duplicateB.configName).toBe('老刘贝')
    expect(duplicateChild.configName).toBe('老刘贝')
    expect(duplicateA.configNameDuplicate).toBe(true)
    expect(duplicateB.configNameDuplicate).toBe(true)
    expect(duplicateChild.configNameDuplicate).toBe(true)
    expect(duplicateA.configSourceHint).toBe('raw.liucn.cc/box/m.json')
    expect(duplicateB.configSourceHint).toBe('other.example.com/box/other.json')
    expect(duplicateChild.configSourceHint).toBe('repo.example.com/a.json')
    expect(configFallbackName(aliasConfigs[2])).toBe('host-only.example.com')

    const info = buildConfigDisplayInfo(aliasConfigs, duplicatePrefs)
    expect(info.get('remote-a')?.duplicate).toBe(true)
    expect(info.get('remote-host')?.duplicate).toBe(false)
  })

  it('keeps hidden repo restore labels aliased without breaking hidden filtering', () => {
    const hiddenConfigs: LibraryConfigMeta[] = [
      { id: 'repo-root', name: '多仓总入口', url: 'https://repo.example.com/list.json', enabled: true, isRepository: true },
      { id: 'child-a', name: '甲仓', parentId: 'repo-root', url: 'https://repo.example.com/a.json', enabled: true }
    ]
    const hiddenSites: LibrarySiteDescriptor[] = [
      { id: 'ca', configId: 'child-a', configName: '甲仓', name: '子仓站点', key: 'c', api: '', isSupported: true }
    ]
    const groups = buildSidebarGroups(
      hiddenSites,
      hiddenConfigs,
      prefs({ hiddenRepoIds: ['repo-root'], configAliases: { 'repo-root': '我的多仓' } }),
      'hidden',
      ''
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].isHiddenRepo).toBe(true)
    expect(groups[0].hiddenRepoName).toBe('我的多仓')
    expect(groups[0].hiddenRepoSourceHint).toBe('repo.example.com/list.json')
    // Hidden repo search matches the alias, original name, and source hint.
    for (const query of ['我的多仓', '总入口', 'repo.example.com/list.json']) {
      expect(
        buildSidebarGroups(
          hiddenSites,
          hiddenConfigs,
          prefs({ hiddenRepoIds: ['repo-root'], configAliases: { 'repo-root': '我的多仓' } }),
          'hidden',
          query
        )
      ).toHaveLength(1)
    }
    expect(
      buildSidebarGroups(
        hiddenSites,
        hiddenConfigs,
        prefs({ hiddenRepoIds: ['repo-root'], configAliases: { 'repo-root': '我的多仓' } }),
        'hidden',
        '不存在的配置'
      )
    ).toHaveLength(0)
  })
})

describe('SourceLibraryQuery', () => {
  it('matches site name, key, full api and hostname', () => {
    expect(SourceLibraryQuery.matches(sites[0], '采集')).toBe(true)
    expect(SourceLibraryQuery.matches(sites[0], '360ZY')).toBe(true)
    expect(SourceLibraryQuery.matches(sites[2], 'alpha.example.com')).toBe(true)
    expect(SourceLibraryQuery.matches(sites[2], 'alpha.example.com/api')).toBe(true)
    expect(SourceLibraryQuery.matches(sites[2], 'nope')).toBe(false)
    expect(SourceLibraryQuery.matches(sites[2], '   ')).toBe(true)
  })

  it('hides a config when itself or an ancestor repository is hidden', () => {
    const parentMap = { 'repo-root': undefined, 'child-a': 'repo-root', 'child-b': 'repo-root', preset: undefined }
    const hiddenRoot = prefs({ hiddenRepoIds: ['repo-root'] })
    expect(SourceLibraryQuery.hidingRepoId('child-a', hiddenRoot, parentMap)).toBe('repo-root')
    expect(SourceLibraryQuery.isSiteHidden(sites[2], hiddenRoot, parentMap)).toBe(true)
    const hiddenSite = prefs({ hiddenSiteIds: ['s3'] })
    expect(SourceLibraryQuery.isSiteHidden(sites[2], hiddenSite, parentMap)).toBe(true)
    expect(SourceLibraryQuery.isSiteHidden(sites[4], hiddenSite, parentMap)).toBe(false)
  })

  it('orders manually, by name, and by availability with manual fallback', () => {
    const presetSites = sites.filter((site) => site.configId === 'preset')
    const orderSites: LibrarySiteDescriptor[] = [
      { id: 'a', configId: 'preset', configName: '预置', name: 'Beta', key: 'b', api: '', isSupported: false },
      { id: 'b', configId: 'preset', configName: '预置', name: 'Alpha', key: 'a', api: '', isSupported: true }
    ]
    expect(
      SourceLibraryQuery.ordered(orderSites, 'preset', prefs({ sortMode: 'name' })).map((site) => site.name)
    ).toEqual(['Alpha', 'Beta'])
    expect(
      SourceLibraryQuery.ordered(orderSites, 'preset', prefs({ sortMode: 'availability' })).map((site) => site.name)
    ).toEqual(['Alpha', 'Beta'])
    const availabilitySites: LibrarySiteDescriptor[] = [
      { id: 'a', configId: 'preset', configName: '预置', name: 'Beta', key: 'b', api: '', isSupported: true },
      { id: 'b', configId: 'preset', configName: '预置', name: 'Alpha', key: 'a', api: '', isSupported: false }
    ]
    expect(
      SourceLibraryQuery.ordered(availabilitySites, 'preset', prefs({ sortMode: 'availability' })).map((site) => site.name)
    ).toEqual(['Beta', 'Alpha'])
    const manual = SourceLibraryQuery.ordered(
      presetSites,
      'preset',
      prefs({ sortMode: 'manual', siteOrderByRepo: { preset: ['s2'] } })
    )
    expect(manual.map((site) => site.id)).toEqual(['s2', 's1'])
    const byName = SourceLibraryQuery.ordered(presetSites, 'preset', prefs({ sortMode: 'name' }))
    expect(byName.map((site) => site.name)).toEqual(['360采集', '玩偶哥哥'])
    const byAvailability = SourceLibraryQuery.ordered(
      sites.filter((site) => site.configId === 'child-a'),
      'child-a',
      prefs({ sortMode: 'availability' })
    )
    expect(byAvailability.map((site) => site.isSupported)).toEqual([true, false])
  })

  it('sorts green OK, yellow testing and gray unsupported statuses in order', () => {
    const statusSites: LibrarySiteDescriptor[] = [
      { id: 'unsupported', configId: 'preset', configName: '预置', name: 'Unsupported', key: '', api: '', isSupported: false, status: 'unsupported' },
      { id: 'disabled-js', configId: 'preset', configName: '预置', name: 'Disabled JS', key: '', api: '', isSupported: true, status: 'testing' },
      { id: 'cloud', configId: 'preset', configName: '预置', name: 'Cloud', key: '', api: '', isSupported: true, status: 'testing' },
      { id: 'huya', configId: 'preset', configName: '预置', name: 'Huya', key: '', api: '', isSupported: true, status: 'ok' },
      { id: 'js', configId: 'preset', configName: '预置', name: 'JS', key: '', api: '', isSupported: true, status: 'testing' },
      { id: 'cms', configId: 'preset', configName: '预置', name: 'CMS', key: '', api: '', isSupported: true, status: 'ok' }
    ]
    expect(
      SourceLibraryQuery.ordered(statusSites, 'preset', prefs({ sortMode: 'availability' })).map((site) => site.id)
    ).toEqual(['cms', 'huya', 'cloud', 'disabled-js', 'js', 'unsupported'])
  })

  it('maps legacy descriptors to three-state availability sorting', () => {
    const legacySites: LibrarySiteDescriptor[] = [
      { id: 'legacy-unsupported', configId: 'preset', configName: '预置', name: 'Unsupported', key: '', api: '', isSupported: false },
      { id: 'legacy-disabled', configId: 'preset', configName: '预置', name: 'Disabled', key: '', api: '', isSupported: true, statusOk: false },
      { id: 'legacy-stable', configId: 'preset', configName: '预置', name: 'Stable', key: '', api: '', isSupported: true, statusOk: true },
      { id: 'legacy-supported', configId: 'preset', configName: '预置', name: 'Supported', key: '', api: '', isSupported: true }
    ]
    expect(
      SourceLibraryQuery.ordered(legacySites, 'preset', prefs({ sortMode: 'availability' })).map((site) => site.id)
    ).toEqual(['legacy-stable', 'legacy-supported', 'legacy-disabled', 'legacy-unsupported'])
  })

  it('moves a visible site relative to its visible neighbor without disturbing filtered sites', () => {
    const visible = ['s2', 's1']
    expect(SourceLibraryQuery.reorderedIds('s1', 'up', visible, ['s1', 's2'])).toEqual(['s1', 's2'])
    expect(SourceLibraryQuery.reorderedIds('s2', 'down', visible, ['s1', 's2'])).toEqual(['s1', 's2'])
    expect(SourceLibraryQuery.reorderedIds('s2', 'up', visible, ['s1', 's2'])).toBeUndefined()
    expect(SourceLibraryQuery.reorderedIds('s1', 'down', visible, ['s2', 's1'])).toBeUndefined()
    const moved = SourceLibraryQuery.reorderedIds('s4', 'up', ['s3', 's4'], ['s1', 's2', 's3', 's4'])
    expect(moved).toEqual(['s1', 's2', 's4', 's3'])
  })
})

describe('sidebar grouping, counts and filters', () => {
  it('counts only enabled leaf config sites and excludes hidden items from available/all', () => {
    const counts = sidebarFilterCounts(
      sites,
      configs,
      prefs({ hiddenSiteIds: ['s2'], hiddenRepoIds: ['child-b'] })
    )
    expect(counts).toEqual({ all: 4, available: 3, unsupported: 1, hidden: 2 })
  })

  it('falls back from available to all when zero compatible sites exist', () => {
    expect(effectiveSiteFilter('available', { all: 2, available: 0, unsupported: 2, hidden: 0 })).toBe('all')
    expect(effectiveSiteFilter('available', { all: 3, available: 1, unsupported: 2, hidden: 0 })).toBe('available')
    expect(effectiveSiteFilter('unsupported', { all: 2, available: 0, unsupported: 2, hidden: 0 })).toBe('unsupported')
  })

  it('groups multi-repo children, shows collapsed/hidden rows and error-only configs', () => {
    const withError: LibraryConfigMeta[] = [
      ...configs,
      { id: 'failed', name: '失败配置', enabled: true, lastError: 'HTTP 500' }
    ]
    const groups = buildSidebarGroups(
      sites,
      withError,
      prefs({ collapsedRepoIds: ['child-a'] }),
      'available',
      ''
    )
    expect(groups.map((group) => group.configId)).toEqual(['preset', 'child-a', 'child-b', 'local', 'failed'])
    const childA = groups.find((group) => group.configId === 'child-a')!
    expect(childA.isMultiRepoChild).toBe(true)
    expect(childA.rootName).toBe('多仓总入口')
    expect(childA.isCollapsed).toBe(true)
    expect(childA.entries.map((site) => site.id)).toEqual(['s3'])
    const failed = groups.find((group) => group.configId === 'failed')!
    expect(failed.entries).toEqual([])
    expect(failed.lastError).toBe('HTTP 500')

    const hiddenGroups = buildSidebarGroups(
      sites,
      configs,
      prefs({ hiddenRepoIds: ['repo-root'], hiddenSiteIds: ['s1'] }),
      'hidden',
      ''
    )
    expect(hiddenGroups.filter((group) => group.isHiddenRepo).map((group) => group.configId)).toEqual([
      'child-a',
      'child-b'
    ])
    expect(hiddenGroups.find((group) => group.configId === 'preset')!.entries.map((site) => site.id)).toEqual(['s1'])
    const nameFiltered = buildSidebarGroups(sites, configs, prefs(), 'all', 'beta.example')
    expect(nameFiltered.map((group) => group.configId)).toEqual(['child-b'])
  })
})

describe('SiteSelectionResolver', () => {
  const candidates = selectionCandidates(sites, configs, prefs())
  it('includes only enabled leaf config sites in display order', () => {
    expect(candidates.map((item) => item.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6'])
  })

  it('restores last supported visible site or falls back to first compatible', () => {
    expect(SiteSelectionResolver.initial('s3', candidates)).toBe('s3')
    expect(SiteSelectionResolver.initial('s4', candidates)).toBe('s1')
    expect(SiteSelectionResolver.initial('s7', candidates)).toBe('s1')
    expect(SiteSelectionResolver.initial(undefined, candidates)).toBe('s1')
  })

  it('does not automatically select a supported but unauthorized JS Spider', () => {
    const gated = sites.map((item) => item.id === 's1' ? { ...item, isSelectable: false } : item)
    const gatedCandidates = selectionCandidates(gated, configs, prefs())
    expect(gatedCandidates.find((item) => item.id === 's1')).toMatchObject({
      isSupported: false,
      isHidden: false
    })
    expect(SiteSelectionResolver.initial('s1', gatedCandidates)).toBe('s2')
    expect(SiteSelectionResolver.initial(undefined, gatedCandidates)).toBe('s2')
    expect(SiteSelectionResolver.initial(undefined, [
      { id: 'only-js', isSupported: false, isHidden: false }
    ])).toBeUndefined()
  })

  it('never auto-selects unsupported when no compatible site is visible', () => {
    const onlyUnsupported = [
      { id: 'u1', isSupported: false, isHidden: false },
      { id: 'u2', isSupported: false, isHidden: true }
    ]
    expect(SiteSelectionResolver.initial('u1', onlyUnsupported)).toBeUndefined()
    const allHidden = [
      { id: 's1', isSupported: true, isHidden: true },
      { id: 's2', isSupported: true, isHidden: false }
    ]
    expect(SiteSelectionResolver.initial('s1', allHidden)).toBe('s2')
  })

  it('reconciles current selection and advances after hiding/wrapping', () => {
    expect(SiteSelectionResolver.reconcile('s6', 's1', candidates)).toBe('s6')
    const hiddenS6 = candidates.map((item) => (item.id === 's6' ? { ...item, isHidden: true } : item))
    expect(SiteSelectionResolver.reconcile('s6', 's1', hiddenS6)).toBe('s1')
    expect(SiteSelectionResolver.nextCompatible('s3', candidates)).toBe('s5')
    expect(SiteSelectionResolver.nextCompatible('s6', candidates)).toBe('s1')
    const noSupported = candidates.map((item) => ({ ...item, isSupported: false }))
    expect(SiteSelectionResolver.reconcile('s1', 's1', noSupported)).toBe('s1')
    expect(SiteSelectionResolver.nextCompatible('s1', noSupported)).toBeUndefined()
  })
})

describe('config summary counts', () => {
  const descriptor = (id: string, status: 'ok' | 'testing' | 'unsupported'): LibrarySiteDescriptor => ({
    id,
    configId: 'cfg',
    configName: '配置',
    name: id,
    api: '',
    key: '',
    isSupported: status !== 'unsupported',
    status
  })

  it('counts stable and testing sources separately from unsupported ones', () => {
    const sites = [descriptor('a', 'ok'), descriptor('b', 'testing'), descriptor('c', 'testing'), descriptor('d', 'unsupported')]
    const [group] = buildSidebarGroups(sites, [{ id: 'cfg', name: '配置', enabled: true }], defaultSourceLibraryPreferences(), 'all', '')
    expect([group.totalStable, group.totalTesting, group.totalUnsupported]).toEqual([1, 2, 1])
  })

  it('names only the host of a source address', () => {
    expect(sourceHost('https://example.com:8443/api.php/provide/vod/?key=secret')).toBe('example.com:8443')
    expect(sourceHost('not a url')).toBeUndefined()
  })
})
