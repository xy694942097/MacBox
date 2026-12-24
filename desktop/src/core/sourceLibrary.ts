import { parseSpiderProxy, type SpiderProxy } from './spiderProxy'
import { type SiteCompatibility } from './tvbox'

/**
 * Pure source-library presentation helpers. This module has no Electron, React
 * or filesystem dependencies so the same rules can be unit-tested and reused
 * by any UI shell.
 */

export type SiteFilterMode = 'available' | 'all' | 'unsupported' | 'hidden'
export type SiteSortMode = 'manual' | 'name' | 'availability'
export type SiteMoveDirection = 'up' | 'down'
export type AppAppearanceMode = 'system' | 'light' | 'dark'
export type AppAccentTheme = 'blue' | 'violet' | 'teal' | 'amber'
export type SearchScopeMode = 'follow' | 'custom'
export type SiteSelectionMode = 'single' | 'all'

export type SiteStatus = 'ok' | 'testing' | 'unsupported'

/** Stable sources are green, experimental sources are yellow, and unsupported sources are gray. */
export function siteStatus(site: { compatibility: SiteCompatibility }): SiteStatus {
  switch (site.compatibility.kind) {
    case 'appleCMSJSON':
    case 'huyaLive':
      return 'ok'
    case 'androidSpider':
    case 'jsSpider':
    case 'pythonSpider':
    case 'woggCloud':
      return 'testing'
    case 'unsupported':
      return 'unsupported'
  }
}

/** Compatibility helper for callers that only need to distinguish stable/OK sources. */
export function isSiteStatusOk(site: { compatibility: SiteCompatibility; spiderEnabled?: boolean }): boolean {
  return siteStatus(site) === 'ok'
}

export function siteBadgeClass(site: { compatibility: SiteCompatibility }): string {
  switch (siteStatus(site)) {
    case 'ok':
      return 'badge ok'
    case 'testing':
      return 'badge warn'
    case 'unsupported':
      return 'badge bad'
  }
}

export const CONFIG_ALIAS_MAX_LENGTH = 80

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
  /** Follow the sidebar selection, or use the explicit source IDs below (including none). */
  searchScopeMode: SearchScopeMode
  /** Selected source (TVBox site) IDs used by custom search scope. */
  searchSourceIds: string[]
  /** Sidebar selection: one source for browsing, or all eligible sources for search. */
  siteSelectionMode: SiteSelectionMode
  /** Explicitly authorized remote Spider site IDs. Empty means no remote rule code may execute. */
  enabledSpiderSiteIds: string[]
  spiderProxy: SpiderProxy
  /** Editable display aliases keyed by stable config ID. Empty/blank falls back to the original config name or hostname. */
  configAliases: Record<string, string>
}

export type SourceLibraryPreferencesPatch = Partial<SourceLibraryPreferences>

export function defaultSourceLibraryPreferences(): SourceLibraryPreferences {
  return {
    sidebarCollapsed: false,
    hiddenSiteIds: [],
    hiddenRepoIds: [],
    collapsedRepoIds: [],
    sortMode: 'availability',
    siteOrderByRepo: {},
    appearanceMode: 'system',
    accentTheme: 'blue',
    siteFilterMode: 'available',
    searchScopeMode: 'follow',
    searchSourceIds: [],
    siteSelectionMode: 'single',
    enabledSpiderSiteIds: [],
    spiderProxy: { mode: 'auto' },
    configAliases: {}
  }
}

const FILTER_MODES: SiteFilterMode[] = ['available', 'all', 'unsupported', 'hidden']
const SORT_MODES: SiteSortMode[] = ['manual', 'name', 'availability']
const APPEARANCE_MODES: AppAppearanceMode[] = ['system', 'light', 'dark']
const ACCENT_THEMES: AppAccentTheme[] = ['blue', 'violet', 'teal', 'amber']
const SEARCH_SCOPE_MODES: SearchScopeMode[] = ['follow', 'custom']
const SITE_SELECTION_MODES: SiteSelectionMode[] = ['single', 'all']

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

export function normalizeConfigAlias(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, CONFIG_ALIAS_MAX_LENGTH) : ''
}

function aliasRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  let count = 0
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.trim()
    if (normalizedKey === '' || normalizedKey.length > 1024) continue
    if (typeof entry !== 'string') continue
    const alias = normalizeConfigAlias(entry)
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
  const persistedSearchSourceIds = stringArray(record.searchSourceIds, 100)
  const legacyScopeMode: SearchScopeMode = persistedSearchSourceIds.length > 0 ? 'custom' : 'follow'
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
    searchScopeMode: pickEnum(record.searchScopeMode, SEARCH_SCOPE_MODES, legacyScopeMode),
    searchSourceIds: persistedSearchSourceIds,
    siteSelectionMode: pickEnum(record.siteSelectionMode, SITE_SELECTION_MODES, defaults.siteSelectionMode),
    enabledSpiderSiteIds: stringArray(record.enabledSpiderSiteIds, 1000),
    spiderProxy: parseSpiderProxy(record.spiderProxy) ?? defaults.spiderProxy,
    configAliases: aliasRecord(record.configAliases)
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
    searchScopeMode:
      patch.searchScopeMode !== undefined
        ? pickEnum(patch.searchScopeMode, SEARCH_SCOPE_MODES, current.searchScopeMode)
        : current.searchScopeMode,
    searchSourceIds:
      patch.searchSourceIds !== undefined ? stringArray(patch.searchSourceIds, 100) : current.searchSourceIds,
    siteSelectionMode:
      patch.siteSelectionMode !== undefined
        ? pickEnum(patch.siteSelectionMode, SITE_SELECTION_MODES, current.siteSelectionMode)
        : current.siteSelectionMode,
    enabledSpiderSiteIds:
      patch.enabledSpiderSiteIds !== undefined
        ? stringArray(patch.enabledSpiderSiteIds, 1000)
        : current.enabledSpiderSiteIds,
    spiderProxy: parseSpiderProxy(patch.spiderProxy) ?? current.spiderProxy,
    configAliases: patch.configAliases !== undefined ? aliasRecord(patch.configAliases) : current.configAliases
  }
  return merged
}

export interface ConfigDisplaySource {
  id: string
  name: string
  parentId?: string
  url?: string
  fileName?: string
}

export interface LibraryConfigMeta extends ConfigDisplaySource {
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
  key: string
  api: string
  isSupported: boolean
  /** Three-state display status shared by badge styling and availability sorting. */
  status?: SiteStatus
  /** Legacy green/OK display status; false supported descriptors fall back to testing. */
  statusOk?: boolean
  /** False for a recognized JS/Android Spider until the user explicitly enables that source. */
  isSelectable?: boolean
}

function configURLHost(url?: string): string {
  const trimmed = url?.trim() ?? ''
  if (trimmed === '') return ''
  try {
    return new URL(trimmed).host
  } catch {
    return ''
  }
}

/** Fallback config label: original config name, otherwise remote hostname or local file name. */
export function configFallbackName(config: Pick<ConfigDisplaySource, 'name' | 'url' | 'fileName'>): string {
  const name = config.name.trim()
  if (name !== '') return name
  const host = configURLHost(config.url)
  if (host !== '') return host
  const fileName = config.fileName?.trim() ?? ''
  if (fileName !== '') return fileName
  return '未命名配置'
}

export function configAliasFor(configId: string, aliases: Record<string, string> | undefined): string {
  return normalizeConfigAlias(aliases?.[configId])
}

/** Display name for a whole configuration (alias when set, otherwise fallback name). */
export function configDisplayName(
  config: Pick<ConfigDisplaySource, 'id' | 'name' | 'url' | 'fileName'>,
  aliases: Record<string, string> | undefined
): string {
  const alias = configAliasFor(config.id, aliases)
  return alias !== '' ? alias : configFallbackName(config)
}

/** Concise source identity (host + path for remote URLs, or local file name). */
export function configSourceLabel(config: Pick<ConfigDisplaySource, 'url' | 'fileName'>): string {
  const rawURL = config.url?.trim() ?? ''
  if (rawURL !== '') {
    try {
      const parsed = new URL(rawURL)
      const pathname = parsed.pathname === '/' ? '' : parsed.pathname
      return `${parsed.host}${pathname}`
    } catch {
      return rawURL
    }
  }
  return config.fileName?.trim() ?? ''
}

export interface ConfigDisplayInfo {
  id: string
  displayName: string
  originalName: string
  fallbackName: string
  alias: string
  sourceLabel: string
  /** True when another configuration resolves to the same display name. */
  duplicate: boolean
}

export function buildConfigDisplayInfo(
  configs: ConfigDisplaySource[],
  preferences: Pick<SourceLibraryPreferences, 'configAliases'>
): Map<string, ConfigDisplayInfo> {
  const aliases = preferences.configAliases
  const base = configs.map((config) => {
    const alias = configAliasFor(config.id, aliases)
    const fallbackName = configFallbackName(config)
    const originalName = config.name.trim() !== '' ? config.name.trim() : fallbackName
    return {
      id: config.id,
      displayName: alias !== '' ? alias : fallbackName,
      originalName,
      fallbackName,
      alias,
      sourceLabel: configSourceLabel(config)
    }
  })
  const counts = new Map<string, number>()
  for (const item of base) {
    const key = item.displayName.toLocaleLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const result = new Map<string, ConfigDisplayInfo>()
  for (const item of base) {
    result.set(item.id, {
      ...item,
      duplicate: (counts.get(item.displayName.toLocaleLowerCase()) ?? 0) > 1
    })
  }
  return result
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
  /** Sidebar config display name: alias when set, otherwise original config name/hostname. */
  configName: string
  /** Stored original config name, retained so aliases stay identifiable. */
  originalConfigName: string
  configAlias?: string
  configSourceHint?: string
  configNameDuplicate: boolean
  entries: LibrarySiteDescriptor[]
  hiddenByRepoId?: string
  hiddenRepoName?: string
  hiddenRepoSourceHint?: string
  isHiddenRepo: boolean
  isCollapsed: boolean
  totalSupported: number
  totalUnsupported: number
  /** Supported sources that use a protocol the app plays natively. */
  totalStable: number
  /** Supported sources that depend on a Spider or a cloud drive. */
  totalTesting: number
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

const SITE_STATUS_RANK: Record<SiteStatus, number> = { ok: 0, testing: 1, unsupported: 2 }

function descriptorStatus(descriptor: LibrarySiteDescriptor): SiteStatus {
  if (descriptor.status !== undefined) return descriptor.status
  if (descriptor.statusOk !== undefined) {
    if (descriptor.statusOk) return 'ok'
    return descriptor.isSupported ? 'testing' : 'unsupported'
  }
  return descriptor.isSupported ? 'ok' : 'unsupported'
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
        if (lhs.name !== rhs.name) return compareNames(lhs.name, rhs.name)
        return lhs.id < rhs.id ? -1 : lhs.id > rhs.id ? 1 : 0
      })
    case 'availability':
      return [...descriptors].sort((lhs, rhs) => {
        const statusDifference = SITE_STATUS_RANK[descriptorStatus(lhs)] - SITE_STATUS_RANK[descriptorStatus(rhs)]
        if (statusDifference !== 0) return statusDifference
        if (lhs.name !== rhs.name) return compareNames(lhs.name, rhs.name)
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

function rootConfigName(
  config: LibraryConfigMeta,
  byId: Map<string, LibraryConfigMeta>,
  displays: Map<string, ConfigDisplayInfo>
): string | undefined {
  const visited = new Set<string>()
  let current: LibraryConfigMeta | undefined = config
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    if (!current.parentId) {
      return displays.get(current.id)?.displayName ?? configFallbackName(current)
    }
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
  const byId = new Map(configs.map((config) => [config.id, config]))
  const displays = buildConfigDisplayInfo(configs, {
    configAliases: preferences.configAliases
  })
  const trimmedQuery = query.trim()
  const trimmedQueryLower = trimmedQuery.toLowerCase()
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
    const totalStable = descriptors.filter((site) => site.isSupported && descriptorStatus(site) === 'ok').length
    const totalTesting = totalSupported - totalStable
    const hiddenRepoId = hidingRepoId(config.id, preferences, parentMap)
    const isMultiRepoChild = config.parentId !== undefined
    const display = displays.get(config.id)
    const configName = display?.displayName ?? configFallbackName(config)
    const originalConfigName = display?.originalName ?? config.name
    const configAlias = display?.alias ?? ''
    const configSourceHint = display?.sourceLabel ?? ''
    const rootName = isMultiRepoChild ? rootConfigName(config, byId, displays) : undefined
    const base = {
      configId: config.id,
      configName,
      originalConfigName,
      ...(configAlias !== '' ? { configAlias } : {}),
      ...(configSourceHint !== '' ? { configSourceHint } : {}),
      configNameDuplicate: display?.duplicate ?? false,
      entries: [] as LibrarySiteDescriptor[],
      isHiddenRepo: false,
      isCollapsed: false,
      totalSupported,
      totalUnsupported,
      totalStable,
      totalTesting,
      isMultiRepoChild,
      ...(rootName !== undefined ? { rootName } : {}),
      ...(config.lastError !== undefined ? { lastError: config.lastError } : {})
    }

    if (filter === 'hidden') {
      if (hiddenRepoId) {
        const hiddenDisplay = displays.get(hiddenRepoId)
        const hiddenConfig = byId.get(hiddenRepoId)
        const hiddenRepoName =
          hiddenDisplay?.displayName ?? (hiddenConfig ? configFallbackName(hiddenConfig) : undefined)
        const hiddenRepoSourceHint = hiddenDisplay?.sourceLabel
        const queryMatches =
          trimmedQueryLower === '' ||
          configName.toLowerCase().includes(trimmedQueryLower) ||
          originalConfigName.toLowerCase().includes(trimmedQueryLower) ||
          (configSourceHint !== '' && configSourceHint.toLowerCase().includes(trimmedQueryLower)) ||
          (rootName !== undefined && rootName.toLowerCase().includes(trimmedQueryLower)) ||
          (hiddenRepoName !== undefined && hiddenRepoName.toLowerCase().includes(trimmedQueryLower)) ||
          (hiddenDisplay !== undefined &&
            hiddenDisplay.originalName.toLowerCase().includes(trimmedQueryLower)) ||
          (hiddenRepoSourceHint !== undefined &&
            hiddenRepoSourceHint.toLowerCase().includes(trimmedQueryLower)) ||
          descriptors.some((site) => siteMatchesQuery(site, trimmedQuery))
        if (queryMatches) {
          groups.push({
            ...base,
            isHiddenRepo: true,
            hiddenByRepoId: hiddenRepoId,
            ...(hiddenRepoName !== undefined ? { hiddenRepoName } : {}),
            ...(hiddenRepoSourceHint !== undefined && hiddenRepoSourceHint !== ''
              ? { hiddenRepoSourceHint }
              : {})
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
        isSupported: site.isSupported && site.isSelectable !== false,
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

/** The host a source address points at, for display. Returns undefined when the address has no host. */
export function sourceHost(api: string): string | undefined {
  try {
    return new URL(api).host || undefined
  } catch {
    return undefined
  }
}
