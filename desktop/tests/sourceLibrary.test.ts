import { describe, expect, it } from 'vitest'
import {
  SiteSelectionResolver,
  SourceLibraryQuery,
  applySourceLibraryPreferencesPatch,
  buildSidebarGroups,
  defaultSourceLibraryPreferences,
  effectiveSiteFilter,
  normalizeSourceLibraryPreferences,
  selectionCandidates,
  sidebarFilterCounts,
  siteDisplayName,
  type LibraryConfigMeta,
  type LibrarySiteDescriptor,
  type SourceLibraryPreferences
} from '../src/core/sourceLibrary'

const configs: LibraryConfigMeta[] = [
  { id: 'preset', name: '预置真实源', enabled: true },
  { id: 'repo-root', name: '多仓总入口', enabled: true, isRepository: true },
  { id: 'child-a', name: '甲仓', parentId: 'repo-root', enabled: true },
  { id: 'child-b', name: '乙仓', parentId: 'repo-root', enabled: true },
  { id: 'local', name: '本地配置', enabled: true },
  { id: 'disabled', name: '停用配置', enabled: false }
]

const sites: LibrarySiteDescriptor[] = [
  { id: 's1', configId: 'preset', configName: '预置真实源', name: '360采集', key: '360zy', api: 'https://360.example.com/api.php/provide/vod', isSupported: true },
  { id: 's2', configId: 'preset', configName: '预置真实源', name: '玩偶哥哥', key: 'wogg', api: 'https://www.wogg.net/', isSupported: true },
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
      siteAliases: { s1: '  我的主站  ', s2: '   ', s3: 42, '  ': 'bad' }
    })
    expect(normalized.hiddenSiteIds).toEqual(['s1'])
    expect(normalized.hiddenRepoIds).toEqual(['child-a'])
    expect(normalized.collapsedRepoIds).toEqual([])
    expect(normalized.sortMode).toBe('manual')
    expect(normalized.siteOrderByRepo).toEqual({ preset: ['s2', 's1'] })
    expect(normalized.appearanceMode).toBe('system')
    expect(normalized.accentTheme).toBe('blue')
    expect(normalized.siteFilterMode).toBe('hidden')
    expect(normalized.siteAliases).toEqual({ s1: '我的主站' })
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
      siteAliases: { s1: '  主站别名  ', s2: '', s3: '   ' }
    })
    expect(withAliases.siteAliases).toEqual({ s1: '主站别名' })
    const cleared = applySourceLibraryPreferencesPatch(withAliases, { siteAliases: {} })
    expect(cleared.siteAliases).toEqual({})
    expect(applySourceLibraryPreferencesPatch(cleared, { sortMode: 'name' }).siteAliases).toEqual({})
  })

  it('uses trimmed alias for display and falls back to the original name when blank', () => {
    expect(siteDisplayName({ name: '原始站点', alias: '  别名站点  ' })).toBe('别名站点')
    expect(siteDisplayName({ name: '原始站点', alias: '' })).toBe('原始站点')
    expect(siteDisplayName({ name: '原始站点', alias: '   ' })).toBe('原始站点')
    expect(siteDisplayName({ name: '原始站点' })).toBe('原始站点')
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

  it('matches aliases while keeping original name, key and api searchable', () => {
    const aliased = { ...sites[0], alias: '客厅主源' }
    expect(SourceLibraryQuery.matches(aliased, '客厅')).toBe(true)
    expect(SourceLibraryQuery.matches(aliased, '360采集')).toBe(true)
    expect(SourceLibraryQuery.matches(aliased, '360zy')).toBe(true)
    expect(SourceLibraryQuery.matches(aliased, '360.example.com')).toBe(true)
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
    const aliasOrder: LibrarySiteDescriptor[] = [
      { id: 'a', configId: 'preset', configName: '预置', name: 'Beta', alias: 'Zulu', key: 'b', api: '', isSupported: false },
      { id: 'b', configId: 'preset', configName: '预置', name: 'Alpha', alias: '   ', key: 'a', api: '', isSupported: true }
    ]
    expect(
      SourceLibraryQuery.ordered(aliasOrder, 'preset', prefs({ sortMode: 'name' })).map(siteDisplayName)
    ).toEqual(['Alpha', 'Zulu'])
    expect(
      SourceLibraryQuery.ordered(aliasOrder, 'preset', prefs({ sortMode: 'availability' })).map(siteDisplayName)
    ).toEqual(['Alpha', 'Zulu'])
    const availabilityAlias: LibrarySiteDescriptor[] = [
      { id: 'a', configId: 'preset', configName: '预置', name: 'Beta', alias: 'Zulu', key: 'b', api: '', isSupported: true },
      { id: 'b', configId: 'preset', configName: '预置', name: 'Alpha', alias: '', key: 'a', api: '', isSupported: false }
    ]
    expect(
      SourceLibraryQuery.ordered(availabilityAlias, 'preset', prefs({ sortMode: 'availability' })).map(siteDisplayName)
    ).toEqual(['Zulu', 'Alpha'])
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
