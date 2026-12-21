/**
 * Pure source-library presentation helpers ported from MacBoxCore/SourceLibrary.swift.
 * This module has no Electron, React or filesystem dependencies so the same
 * rules can be unit-tested and reused by any UI shell.
 */

export type SiteFilterMode = 'available' | 'all' | 'unsupported' | 'hidden'
export type SiteSortMode = 'manual' | 'name' | 'availability'
export type SiteMoveDirection = 'up' | 'down'
export type AppAppearanceMode = 'system' | 'light' | 'dark'
export type AppAccentTheme = 'blue' | 'violet' | 'teal' | 'amber'

export const SITE_ALIAS_MAX_LENGTH = 80

export interface SourceLibraryPreferences {
  sidebarCollapsed: boolean
  hiddenSiteIds: string[]
  hiddenRepoIds: string[]
  collapsedRepoIds: string[]
  sortMode: SiteSortMode
  /** Manual site order per leaf configuration (`configId` -> ordered site IDs). */
  siteOrderByRepo: Record<string, string[]>
  appearanceMode: AppAppearanceMode
  accentTheme: AppAccentTheme
  siteFilterMode: SiteFilterMode
  /** Search scope stores whole-configuration source IDs; empty follows the current source. */
  searchSourceIds: string[]
  /** Editable display aliases keyed by repository (site) ID. */
  siteAliases: Record<string, string>
}

export type SourceLibraryPreferencesPatch = Partial<SourceLibraryPreferences>

export function defaultSourceLibraryPreferences(): SourceLibraryPreferences {
  return {
    sidebarCollapsed: false,
    hiddenSiteIds: [],
    hiddenRepoIds: [],
    collapsedRepoIds: [],
    sortMode: 'manual',
    siteOrderByRepo: {},
    appearanceMode: 'system',
    accentTheme: 'blue',
    siteFilterMode: 'available',
    searchSourceIds: [],
    siteAliases: {}
  }
}

const FILTER_MODES: SiteFilterMode[] = ['available', 'all', 'unsupported', 'hidden']
const SORT_MODES: SiteSortMode[] = ['manual', 'name', 'availability']
const APPEARANCE_MODES: AppAppearanceMode[] = ['system', 'light', 'dark']
const ACCENT_THEMES: AppAccentTheme[] = ['blue', 'violet', 'teal', 'amber']

function stringArray(value: unknown, maxItems = 5000): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
    if (result.length >= maxItems) break
  }
  return result
}

function stringRecord(value: unknown): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.trim()
    if (normalizedKey === '') continue
    const ids = stringArray(entry)
    if (ids.length > 0) result[normalizedKey] = ids
  }
  return result
}

function aliasRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  let count = 0
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.trim()
    if (normalizedKey === '' || normalizedKey.length > 1024) continue
    if (typeof entry !== 'string') continue
    const alias = entry.trim().slice(0, SITE_ALIAS_MAX_LENGTH)
    if (alias === '') continue
    result[normalizedKey] = alias
    count += 1
    if (count >= 10000) break
  }
  return result
}

function pickEnum<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  return typeof value === 'string' && (allowed as string[]).includes(value) ? (value as T) : fallback
}

/** Tolerant decoder for persisted preferences (missing/corrupt fields fall back to defaults). */
export function normalizeSourceLibraryPreferences(raw: unknown): SourceLibraryPreferences {
  const defaults = defaultSourceLibraryPreferences()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults
  const record = raw as Record<string, unknown>
  return {
    sidebarCollapsed: typeof record.sidebarCollapsed === 'boolean' ? record.sidebarCollapsed : defaults.sidebarCollapsed,
    hiddenSiteIds: stringArray(record.hiddenSiteIds),
    hiddenRepoIds: stringArray(record.hiddenRepoIds),
    collapsedRepoIds: stringArray(record.collapsedRepoIds),
    sortMode: pickEnum(record.sortMode, SORT_MODES, defaults.sortMode),
    siteOrderByRepo: stringRecord(record.siteOrderByRepo),
    appearanceMode: pickEnum(record.appearanceMode, APPEARANCE_MODES, defaults.appearanceMode),
    accentTheme: pickEnum(record.accentTheme, ACCENT_THEMES, defaults.accentTheme),
    siteFilterMode: pickEnum(record.siteFilterMode, FILTER_MODES, defaults.siteFilterMode),
    searchSourceIds: stringArray(record.searchSourceIds, 100),
    siteAliases: aliasRecord(record.siteAliases)
  }
}

export function applySourceLibraryPreferencesPatch(
  current: SourceLibraryPreferences,
  patch: SourceLibraryPreferencesPatch
): SourceLibraryPreferences {
  if (!patch || typeof patch !== 'object') return current
  const merged: SourceLibraryPreferences = {
    sidebarCollapsed:
      typeof patch.sidebarCollapsed === 'boolean' ? patch.sidebarCollapsed : current.sidebarCollapsed,
    hiddenSiteIds: patch.hiddenSiteIds !== undefined ? stringArray(patch.hiddenSiteIds) : current.hiddenSiteIds,
    hiddenRepoIds: patch.hiddenRepoIds !== undefined ? stringArray(patch.hiddenRepoIds) : current.hiddenRepoIds,
    collapsedRepoIds:
      patch.collapsedRepoIds !== undefined ? stringArray(patch.collapsedRepoIds) : current.collapsedRepoIds,
    sortMode: patch.sortMode !== undefined ? pickEnum(patch.sortMode, SORT_MODES, current.sortMode) : current.sortMode,
    siteOrderByRepo:
      patch.siteOrderByRepo !== undefined ? stringRecord(patch.siteOrderByRepo) : current.siteOrderByRepo,
    appearanceMode:
      patch.appearanceMode !== undefined
        ? pickEnum(patch.appearanceMode, APPEARANCE_MODES, current.appearanceMode)
        : current.appearanceMode,
    accentTheme:
      patch.accentTheme !== undefined
        ? pickEnum(patch.accentTheme, ACCENT_THEMES, current.accentTheme)
        : current.accentTheme,
    siteFilterMode:
      patch.siteFilterMode !== undefined
        ? pickEnum(patch.siteFilterMode, FILTER_MODES, current.siteFilterMode)
        : current.siteFilterMode,
    searchSourceIds:
      patch.searchSourceIds !== undefined ? stringArray(patch.searchSourceIds, 100) : current.searchSourceIds,
    siteAliases: patch.siteAliases !== undefined ? aliasRecord(patch.siteAliases) : current.siteAliases
  }
  return merged
}

export interface LibraryConfigMeta {
  id: string
  name: string
  parentId?: string
  enabled: boolean
  /** True when the configuration is a multi-repo container with child configs. */
  isRepository?: boolean
  lastError?: string
}

export interface LibrarySiteDescriptor {
  id: string
  configId: string
  configName: string
  name: string
  /** Optional user-entered alias; the original name/key/api stay untouched. */
  alias?: string
  key: string
  api: string
  isSupported: boolean
}

/** Sidebar/sort/query-facing name: trimmed alias when present, otherwise the original name. */
export function siteDisplayName(descriptor: Pick<LibrarySiteDescriptor, 'name' | 'alias'>): string {
  const alias = typeof descriptor.alias === 'string' ? descriptor.alias.trim() : ''
  return alias === '' ? descriptor.name : alias
}

export interface SelectionCandidate {
  id: string
  isSupported: boolean
  isHidden: boolean
}

export interface SidebarFilterCounts {
  all: number
  available: number
  unsupported: number
  hidden: number
}

export interface SidebarSiteGroup {
  configId: string
  configName: string
  entries: LibrarySiteDescriptor[]
  hiddenByRepoId?: string
  hiddenRepoName?: string
  isHiddenRepo: boolean
  isCollapsed: boolean
  totalSupported: number
  totalUnsupported: number
  isMultiRepoChild: boolean
  rootName?: string
  lastError?: string
}

export interface SourceLibraryQuery {
  normalized: (text: string) => string
  matches: (descriptor: LibrarySiteDescriptor, query: string) => boolean
  hidingRepoId: (
    configId: string,
    preferences: SourceLibraryPreferences,
    parentMap: Record<string, string | undefined>
  ) => string | undefined
  isRepoHidden: (
    configId: string,
    preferences: SourceLibraryPreferences,
    parentMap: Record<string, string | undefined>
  ) => boolean
  isSiteHidden: (
    descriptor: LibrarySiteDescriptor,
    preferences: SourceLibraryPreferences,
    parentMap: Record<string, string | undefined>
  ) => boolean
  manualOrdered: (
    descriptors: LibrarySiteDescriptor[],
    configurationId: string,
    preferences: SourceLibraryPreferences
  ) => LibrarySiteDescriptor[]
  ordered: (
    descriptors: LibrarySiteDescriptor[],
    configurationId: string,
    preferences: SourceLibraryPreferences
  ) => LibrarySiteDescriptor[]
  filtered: (
    descriptors: LibrarySiteDescriptor[],
    configurationId: string,
    preferences: SourceLibraryPreferences,
    parentMap: Record<string, string | undefined>,
    filter: SiteFilterMode,
    query: string
  ) => LibrarySiteDescriptor[]
  reorderedIds: (
    movingId: string,
    direction: SiteMoveDirection,
    visibleIds: string[],
    currentManualIds: string[]
  ) => string[] | undefined
  manualIds: (
    descriptors: LibrarySiteDescriptor[],
    configurationId: string,
    preferences: SourceLibraryPreferences
  ) => string[]
}

function normalized(text: string): string {
  return text.trim().toLowerCase()
}

function apiHost(api: string): string {
  try {
    return new URL(api).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function siteMatchesQuery(descriptor: LibrarySiteDescriptor, query: string): boolean {
  const q = normalized(query)
  if (q === '') return true
  if (siteDisplayName(descriptor).toLowerCase().includes(q)) return true
  if (descriptor.name.toLowerCase().includes(q)) return true
  if (descriptor.key !== '' && descriptor.key.toLowerCase().includes(q)) return true
  if (descriptor.api.toLowerCase().includes(q)) return true
  const host = apiHost(descriptor.api)
  if (host !== '' && host.includes(q)) return true
  return false
}

function hidingRepoId(
  configId: string,
  preferences: SourceLibraryPreferences,
  parentMap: Record<string, string | undefined>
): string | undefined {
  const hidden = new Set(preferences.hiddenRepoIds)
  const visited = new Set<string>()
  let current: string | undefined = configId
  while (current && !visited.has(current)) {
    visited.add(current)
    if (hidden.has(current)) return current
    current = parentMap[current]
  }
  return undefined
}

function isRepoHidden(
  configId: string,
  preferences: SourceLibraryPreferences,
  parentMap: Record<string, string | undefined>
): boolean {
  return hidingRepoId(configId, preferences, parentMap) !== undefined
}

function isSiteHidden(
  descriptor: LibrarySiteDescriptor,
  preferences: SourceLibraryPreferences,
  parentMap: Record<string, string | undefined>
): boolean {
  if (preferences.hiddenSiteIds.includes(descriptor.id)) return true
  return hidingRepoId(descriptor.configId, preferences, parentMap) !== undefined
}

function compareNames(lhs: string, rhs: string): number {
  const result = lhs.localeCompare(rhs, 'zh-CN', {
    numeric: true,
    sensitivity: 'base',
    ignorePunctuation: false
  })
  if (result !== 0) return result
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0
}

function manualOrdered(
  descriptors: LibrarySiteDescriptor[],
  configurationId: string,
  preferences: SourceLibraryPreferences
): LibrarySiteDescriptor[] {
  const stored = preferences.siteOrderByRepo[configurationId] ?? []
  if (stored.length === 0) return descriptors
  const byId = new Map(descriptors.map((item) => [item.id, item]))
  const seen = new Set<string>()
  const result: LibrarySiteDescriptor[] = []
  for (const id of stored) {
    const item = byId.get(id)
    if (item && !seen.has(id)) {
      seen.add(id)
      result.push(item)
    }
  }
  for (const item of descriptors) {
    if (!seen.has(item.id)) {
      seen.add(item.id)
      result.push(item)
    }
  }
  return result
}

function ordered(
  descriptors: LibrarySiteDescriptor[],
  configurationId: string,
  preferences: SourceLibraryPreferences
): LibrarySiteDescriptor[] {
  switch (preferences.sortMode) {
    case 'manual':
      return manualOrdered(descriptors, configurationId, preferences)
    case 'name':
      return [...descriptors].sort((lhs, rhs) => {
        const lhsName = siteDisplayName(lhs)
        const rhsName = siteDisplayName(rhs)
        if (lhsName !== rhsName) return compareNames(lhsName, rhsName)
        return lhs.id < rhs.id ? -1 : lhs.id > rhs.id ? 1 : 0
      })
    case 'availability':
      return [...descriptors].sort((lhs, rhs) => {
        if (lhs.isSupported !== rhs.isSupported) return lhs.isSupported ? -1 : 1
        const lhsName = siteDisplayName(lhs)
        const rhsName = siteDisplayName(rhs)
        if (lhsName !== rhsName) return compareNames(lhsName, rhsName)
        return lhs.id < rhs.id ? -1 : lhs.id > rhs.id ? 1 : 0
      })
  }
}

function filtered(
  descriptors: LibrarySiteDescriptor[],
  configurationId: string,
  preferences: SourceLibraryPreferences,
  parentMap: Record<string, string | undefined>,
  filter: SiteFilterMode,
  query: string
): LibrarySiteDescriptor[] {
  const hiddenRepo = isRepoHidden(configurationId, preferences, parentMap)
  const orderedSites = ordered(descriptors, configurationId, preferences)
  switch (filter) {
    case 'hidden':
      if (hiddenRepo) return []
      return orderedSites.filter(
        (site) => preferences.hiddenSiteIds.includes(site.id) && siteMatchesQuery(site, query)
      )
    case 'available':
      if (hiddenRepo) return []
      return orderedSites.filter(
        (site) =>
          site.isSupported && !preferences.hiddenSiteIds.includes(site.id) && siteMatchesQuery(site, query)
      )
    case 'unsupported':
      if (hiddenRepo) return []
      return orderedSites.filter(
        (site) =>
          !site.isSupported && !preferences.hiddenSiteIds.includes(site.id) && siteMatchesQuery(site, query)
      )
    case 'all':
      if (hiddenRepo) return []
      return orderedSites.filter(
        (site) => !preferences.hiddenSiteIds.includes(site.id) && siteMatchesQuery(site, query)
      )
  }
}

function reorderedIds(
  movingId: string,
  direction: SiteMoveDirection,
  visibleIds: string[],
  currentManualIds: string[]
): string[] | undefined {
  const index = visibleIds.indexOf(movingId)
  if (index < 0) return undefined
  const neighborIndex = direction === 'up' ? index - 1 : index + 1
  if (neighborIndex < 0 || neighborIndex >= visibleIds.length) return undefined
  const neighborId = visibleIds[neighborIndex]
  const order = currentManualIds.filter((id) => id !== movingId)
  const neighborPosition = order.indexOf(neighborId)
  if (neighborPosition < 0) return undefined
  const insertion = direction === 'up' ? neighborPosition : neighborPosition + 1
  order.splice(Math.min(Math.max(insertion, 0), order.length), 0, movingId)
  return order
}

function manualIds(
  descriptors: LibrarySiteDescriptor[],
  configurationId: string,
  preferences: SourceLibraryPreferences
): string[] {
  return manualOrdered(descriptors, configurationId, preferences).map((item) => item.id)
}

export const SourceLibraryQuery: SourceLibraryQuery = {
  normalized,
  matches: siteMatchesQuery,
  hidingRepoId,
  isRepoHidden,
  isSiteHidden,
  manualOrdered,
  ordered,
  filtered,
  reorderedIds,
  manualIds
}

export function configParentMap(configs: LibraryConfigMeta[]): Record<string, string | undefined> {
  const map: Record<string, string | undefined> = {}
  for (const config of configs) map[config.id] = config.parentId
  return map
}

function rootConfigName(config: LibraryConfigMeta, byId: Map<string, LibraryConfigMeta>): string | undefined {
  const visited = new Set<string>()
  let current: LibraryConfigMeta | undefined = config
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    if (!current.parentId) return current.name
    current = byId.get(current.parentId)
  }
  return undefined
}

export function sidebarFilterCounts(
  sites: LibrarySiteDescriptor[],
  configs: LibraryConfigMeta[],
  preferences: SourceLibraryPreferences
): SidebarFilterCounts {
  const parentMap = configParentMap(configs)
  const byId = new Map(configs.map((config) => [config.id, config]))
  const counts: SidebarFilterCounts = { all: 0, available: 0, unsupported: 0, hidden: 0 }
  for (const site of sites) {
    const config = byId.get(site.configId)
    if (!config || !config.enabled || config.isRepository) continue
    if (isSiteHidden(site, preferences, parentMap)) {
      counts.hidden += 1
    } else {
      counts.all += 1
      if (site.isSupported) counts.available += 1
      else counts.unsupported += 1
    }
  }
  return counts
}

export function effectiveSiteFilter(
  requested: SiteFilterMode,
  counts: SidebarFilterCounts
): SiteFilterMode {
  if (requested === 'available' && counts.available === 0 && counts.unsupported > 0) {
    return 'all'
  }
  return requested
}

export function buildSidebarGroups(
  sites: LibrarySiteDescriptor[],
  configs: LibraryConfigMeta[],
  preferences: SourceLibraryPreferences,
  filter: SiteFilterMode,
  query: string
): SidebarSiteGroup[] {
  const groups: SidebarSiteGroup[] = []
  const parentMap = configParentMap(configs)
  const byConfigId = new Map(configs.map((config) => [config.id, config]))
  const byId = new Map(configs.map((config) => [config.id, config]))
  const trimmedQuery = query.trim()
  const sitesByConfig = new Map<string, LibrarySiteDescriptor[]>()
  for (const site of sites) {
    const list = sitesByConfig.get(site.configId) ?? []
    list.push(site)
    sitesByConfig.set(site.configId, list)
  }

  for (const config of configs) {
    if (config.isRepository || !config.enabled) continue
    const descriptors = sitesByConfig.get(config.id) ?? []
    const totalSupported = descriptors.filter((site) => site.isSupported).length
    const totalUnsupported = descriptors.length - totalSupported
    const hiddenRepoId = hidingRepoId(config.id, preferences, parentMap)
    const isMultiRepoChild = config.parentId !== undefined
    const rootName = isMultiRepoChild ? rootConfigName(config, byId) : undefined
    const base = {
      configId: config.id,
      configName: config.name,
      entries: [] as LibrarySiteDescriptor[],
      isHiddenRepo: false,
      isCollapsed: false,
      totalSupported,
      totalUnsupported,
      isMultiRepoChild,
      ...(rootName !== undefined ? { rootName } : {}),
      ...(config.lastError !== undefined ? { lastError: config.lastError } : {})
    }

    if (filter === 'hidden') {
      if (hiddenRepoId) {
        const hiddenRepoName = byConfigId.get(hiddenRepoId)?.name
        const queryMatches =
          trimmedQuery === '' ||
          config.name.toLowerCase().includes(trimmedQuery.toLowerCase()) ||
          descriptors.some((site) => siteMatchesQuery(site, trimmedQuery))
        if (queryMatches) {
          groups.push({
            ...base,
            isHiddenRepo: true,
            hiddenByRepoId: hiddenRepoId,
            ...(hiddenRepoName !== undefined ? { hiddenRepoName } : {})
          })
        }
      } else {
        const entries = filtered(descriptors, config.id, preferences, parentMap, 'hidden', trimmedQuery)
        if (entries.length > 0) groups.push({ ...base, entries })
      }
      continue
    }

    if (hiddenRepoId) continue
    const entries = filtered(descriptors, config.id, preferences, parentMap, filter, trimmedQuery)
    if (entries.length === 0) {
      if (config.lastError !== undefined && trimmedQuery === '') groups.push(base)
      continue
    }
    groups.push({
      ...base,
      entries,
      isCollapsed: preferences.collapsedRepoIds.includes(config.id)
    })
  }
  return groups
}

/** Candidates in display order (respecting configuration order, sort mode and manual order). */
export function selectionCandidates(
  sites: LibrarySiteDescriptor[],
  configs: LibraryConfigMeta[],
  preferences: SourceLibraryPreferences
): SelectionCandidate[] {
  const parentMap = configParentMap(configs)
  const sitesByConfig = new Map<string, LibrarySiteDescriptor[]>()
  for (const site of sites) {
    const list = sitesByConfig.get(site.configId) ?? []
    list.push(site)
    sitesByConfig.set(site.configId, list)
  }
  const result: SelectionCandidate[] = []
  for (const config of configs) {
    if (config.isRepository || !config.enabled) continue
    const descriptors = ordered(sitesByConfig.get(config.id) ?? [], config.id, preferences)
    for (const site of descriptors) {
      result.push({
        id: site.id,
        isSupported: site.isSupported,
        isHidden: isSiteHidden(site, preferences, parentMap)
      })
    }
  }
  return result
}

export const SiteSelectionResolver = {
  initial(savedId: string | undefined, candidates: SelectionCandidate[]): string | undefined {
    if (savedId) {
      const saved = candidates.find((item) => item.id === savedId)
      if (saved && saved.isSupported && !saved.isHidden) return savedId
    }
    return candidates.find((item) => item.isSupported && !item.isHidden)?.id
  },
  reconcile(
    currentId: string | undefined,
    savedId: string | undefined,
    candidates: SelectionCandidate[]
  ): string | undefined {
    const hasSelectableSupported = candidates.some((item) => item.isSupported && !item.isHidden)
    if (currentId) {
      const current = candidates.find((item) => item.id === currentId)
      if (current && !current.isHidden && (current.isSupported || !hasSelectableSupported)) {
        return currentId
      }
    }
    if (savedId) {
      const saved = candidates.find((item) => item.id === savedId)
      if (saved && saved.isSupported && !saved.isHidden) return savedId
    }
    return candidates.find((item) => item.isSupported && !item.isHidden)?.id
  },
  nextCompatible(afterId: string | undefined, candidates: SelectionCandidate[]): string | undefined {
    const usable = candidates.filter((item) => item.isSupported && !item.isHidden)
    if (usable.length === 0) return undefined
    if (afterId) {
      const index = candidates.findIndex((item) => item.id === afterId)
      if (index >= 0) {
        for (let i = index + 1; i < candidates.length; i += 1) {
          const item = candidates[i]
          if (item.isSupported && !item.isHidden) return item.id
        }
      }
    }
    return usable[0]?.id
  }
}
