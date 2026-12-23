/**
 * Electron main-process state store. Persists TVBox configs, parsed sites,
 * selected site and source-library/appearance preferences to
 * `MACBOX_STATE_DIR` or `~/.macbox`. Lives in main only so
 * the renderer never touches the filesystem.
 */

import { app } from 'electron'
import { constants as fsConstants } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AppBootstrap, ConfigView, PlaybackCapabilities, SiteView } from '../shared/ipc'
import {
  DEFAULT_SOURCES_RAW,
  HttpClient,
  LoadedRepoNode,
  LibraryConfigMeta,
  LibrarySiteDescriptor,
  MultiRepoLoader,
  PlaybackHistoryEntry,
  PlaybackPreferences,
  PlaybackPreferencesPatch,
  PlaybackProgressInput,
  SearchHistoryEntry,
  SearchRepositoryInput,
  SearchSourceInput,
  SiteSelectionResolver,
  SourceLibraryPreferences,
  SourceLibraryPreferencesPatch,
  TVBoxConfig,
  TVBoxSite,
  applySourceLibraryPreferencesPatch,
  applyPlaybackPreferencesPatch,
  classifySite,
  configParentMap,
  createFetchHttpClient,
  defaultPlaybackPreferences,
  isSupportedSite,
  normalizeConfigAlias,
  normalizePlaybackHistory,
  normalizePlaybackPreferences,
  normalizeSearchHistory,
  normalizeSourceLibraryPreferences,
  parseDefaultSources,
  parseMultiRepoString,
  parseTVBoxConfigText,
  recordSearchHistory,
  removePlaybackHistoryEntry,
  removeSearchHistoryEntry,
  requiresSpiderAuthorization,
  selectionCandidates,
  siteIdentity,
  sourceIdForRepository,
  upsertPlaybackProgress
} from '../core'

export type ConfigOrigin = 'preset' | 'remote' | 'local'

export interface StoredConfig {
  id: string
  name: string
  author?: string
  kind: ConfigOrigin
  /** `repository` containers have no sites of their own; child configs point to them via parentId. */
  role: 'config' | 'repository'
  enabled: boolean
  parentId?: string
  url?: string
  fileName?: string
  /** Local absolute source path. Main-process only; never sent to the renderer. */
  sourcePath?: string
  rawContent: string
  sites: TVBoxSite[]
  parseCount: number
  warnings: string[]
  fetchedAt: string
  lastError?: string
}

export interface PersistedState {
  version: 1
  configs: StoredConfig[]
  selectedSiteId?: string
  preferences?: SourceLibraryPreferences
  playbackPreferences: PlaybackPreferences
  searchHistory: SearchHistoryEntry[]
  playbackHistory: PlaybackHistoryEntry[]
}

const PRESET_CONFIG_ID = 'preset-default'
const BUILTIN_CONFIG_NAME = '内置'
const LEGACY_BUILTIN_CONFIG_NAME = /^(?:默认真实源|默认仓)(?:（.*）)?$/
const MAX_LOCAL_CONFIG_BYTES = 8 * 1024 * 1024

function emptyPersistedState(): PersistedState {
  return {
    version: 1,
    configs: [],
    preferences: normalizeSourceLibraryPreferences(undefined),
    playbackPreferences: defaultPlaybackPreferences(),
    searchHistory: [],
    playbackHistory: []
  }
}

export const PLAYBACK_CAPABILITIES: PlaybackCapabilities = {
  html5: {
    available: true,
    hlsJs: true,
    formats: ['mp4', 'm3u8', 'flv', 'mkv-remux']
  },
  libmpv: {
    available: false,
    planned: true,
    reason:
      '当前使用 HTML5 + hls.js + mpegts.js，并支持夸克 MKV 的 H.264/AAC 无损转封装；libmpv 原生嵌入入口已预留，ASS/SSA 字幕和其他编码尚未接入。'
  }
}

function stableHash(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function canonicalURL(urlString: string): string {
  try {
    const url = new URL(urlString)
    url.hash = ''
    url.protocol = url.protocol.toLowerCase()
    url.hostname = url.hostname.toLowerCase()
    return url.toString()
  } catch {
    return urlString
  }
}

function sameRemoteUrl(lhs: string | undefined, rhs: string | undefined): boolean {
  if (!lhs || !rhs) return false
  return lhs === rhs || canonicalURL(lhs) === canonicalURL(rhs)
}

function sourceKeyOf(config: StoredConfig): string | undefined {
  if (config.sourcePath) return `file:${path.normalize(config.sourcePath)}`
  if (config.url) return `url:${canonicalURL(config.url)}`
  return undefined
}

function siteEntryId(configId: string, index: number, site: TVBoxSite): string {
  return `${configId}::${index}::${siteIdentity(site)}`
}

function errorMessage(error: unknown, fallback = '未知错误'): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim() !== '') return error
  return fallback
}

function cloneSiteArray(sites: TVBoxSite[]): TVBoxSite[] {
  return sites.map((site) => ({
    ...site,
    compatibility: { ...site.compatibility } as TVBoxSite['compatibility']
  }))
}

function isStoredConfigCandidate(value: unknown): value is Partial<StoredConfig> & { id: string } {
  return Boolean(value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string')
}

function normalizeStoredConfig(raw: Partial<StoredConfig> & { id: string }): StoredConfig {
  const kind: ConfigOrigin =
    raw.kind === 'preset' || raw.kind === 'local' || raw.kind === 'remote' ? raw.kind : 'remote'
  const role: StoredConfig['role'] = raw.role === 'repository' ? 'repository' : 'config'
  const sites = Array.isArray(raw.sites) ? cloneSiteArray(raw.sites as TVBoxSite[]) : []
  // Reclassify older type=3 records and recover inherited root spider data.
  let reparsedSites: TVBoxSite[] | undefined
  if (sites.some((site) => site.type === '3') && typeof raw.rawContent === 'string' && raw.rawContent !== '') {
    try {
      reparsedSites = parseTVBoxConfigText(raw.rawContent).sites
    } catch {
      reparsedSites = undefined
    }
  }
  sites.forEach((site, index) => {
    if (site.type === '3' && (site.compatibility.kind === 'unsupported' || site.compatibility.kind === 'huyaLive')) {
      const reparsed = reparsedSites?.[index]
      if (reparsed && reparsed.key === site.key && reparsed.api === site.api) {
        site.compatibility = reparsed.compatibility
        site.spider = reparsed.spider
      } else {
        site.compatibility = classifySite(site.key, site.type, site.api, site.jar, site.ext, site.spider)
      }
    }
  })
  const stored: StoredConfig = {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name : '未命名配置',
    kind,
    role,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    rawContent: typeof raw.rawContent === 'string' ? raw.rawContent : '',
    sites: role === 'repository' ? [] : sites,
    parseCount: typeof raw.parseCount === 'number' && Number.isFinite(raw.parseCount) ? raw.parseCount : sites.length,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((item): item is string => typeof item === 'string') : [],
    fetchedAt:
      typeof raw.fetchedAt === 'string' && raw.fetchedAt !== '' ? raw.fetchedAt : new Date().toISOString()
  }
  if (typeof raw.author === 'string') stored.author = raw.author
  if (typeof raw.parentId === 'string' && raw.parentId !== '') stored.parentId = raw.parentId
  if (typeof raw.url === 'string' && raw.url !== '') stored.url = raw.url
  if (typeof raw.fileName === 'string' && raw.fileName !== '') stored.fileName = raw.fileName
  if (typeof raw.sourcePath === 'string' && raw.sourcePath !== '') stored.sourcePath = raw.sourcePath
  if (typeof raw.lastError === 'string' && raw.lastError !== '') stored.lastError = raw.lastError
  return stored
}

function migrateLegacyBuiltinConfigName(config: StoredConfig): void {
  if (config.id !== PRESET_CONFIG_ID) return
  if (LEGACY_BUILTIN_CONFIG_NAME.test(config.name)) config.name = BUILTIN_CONFIG_NAME
  if (config.rawContent === '') return

  try {
    const raw = JSON.parse(config.rawContent) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const rawConfig = raw as Record<string, unknown>
    if (typeof rawConfig.name !== 'string' || !LEGACY_BUILTIN_CONFIG_NAME.test(rawConfig.name)) return
    rawConfig.name = BUILTIN_CONFIG_NAME
    config.rawContent = JSON.stringify(rawConfig, null, 2)
  } catch {
    // A legacy display name is still safe to migrate when raw content is not JSON.
  }
}

export class StateStore {
  private state: PersistedState = emptyPersistedState()
  private readonly stateDir: string
  private readonly stateFile: string
  private readonly legacyStateFile: string
  private readonly previousStateDir: string | undefined
  private stateWarning: string | undefined
  private persistQueue: Promise<void> = Promise.resolve()
  private persistSequence = 0
  private readonly httpClientFactory: () => HttpClient

  constructor(httpClientFactory: () => HttpClient = createFetchHttpClient) {
    this.httpClientFactory = httpClientFactory
    const stateDirOverride = process.env.MACBOX_STATE_DIR
    this.stateDir = stateDirOverride
      ? path.resolve(stateDirOverride)
      : path.join(os.homedir(), '.macbox')
    this.previousStateDir = stateDirOverride
      ? undefined
      : path.join(app.getPath('appData'), app.getName())
    // Electron owns a dedicated state protocol file, distinct from legacy
    // state files that used an incompatible schema.
    this.stateFile = path.join(this.stateDir, 'desktop-state.json')
    this.legacyStateFile = path.join(this.stateDir, 'state.json')
  }

  getStatePath(): string {
    return this.stateFile
  }

  /** Base cache directory, kept alongside state and isolated per MACBOX_STATE_DIR. */
  getCacheDir(): string {
    return path.join(this.stateDir, 'cache')
  }

  async init(): Promise<void> {
    await this.migratePreviousCredentials()

    let loaded = false
    let rawContent: string | undefined
    let sourceFile = this.stateFile
    const previousStateFiles = this.previousStateDir && this.previousStateDir !== this.stateDir
      ? [
          path.join(this.previousStateDir, 'desktop-state.json'),
          path.join(this.previousStateDir, 'state.json')
        ]
      : []
    const [previousDesktopState, previousLegacyState] = previousStateFiles
    const stateCandidates = [
      this.stateFile,
      ...(previousDesktopState ? [previousDesktopState] : []),
      this.legacyStateFile,
      ...(previousLegacyState ? [previousLegacyState] : [])
    ]

    for (const candidate of stateCandidates) {
      try {
        rawContent = await fs.readFile(candidate, 'utf8')
        sourceFile = candidate
        break
      } catch {
        // Try the next migration source only when this file does not exist or
        // cannot be read. Existing malformed JSON never falls back to old data.
      }
    }

    if (rawContent !== undefined) {
      try {
        const parsed = JSON.parse(rawContent) as Partial<PersistedState>
        if (parsed && parsed.version === 1 && Array.isArray(parsed.configs)) {
          const configs = parsed.configs
            .filter(isStoredConfigCandidate)
            .map((item) => normalizeStoredConfig(item))
          configs.forEach(migrateLegacyBuiltinConfigName)
          this.state = {
            version: 1,
            configs,
            preferences: normalizeSourceLibraryPreferences(parsed.preferences),
            playbackPreferences: normalizePlaybackPreferences(parsed.playbackPreferences),
            searchHistory: normalizeSearchHistory(parsed.searchHistory),
            playbackHistory: normalizePlaybackHistory(parsed.playbackHistory)
          }
          if (typeof parsed.selectedSiteId === 'string') {
            this.state.selectedSiteId = parsed.selectedSiteId
          }
          loaded = true
        }
      } catch {
        loaded = false
      }
    }

    if (!loaded) {
      if (rawContent !== undefined) {
        // Preserve the unreadable source before creating a fresh independent
        // state file. Legacy state files with an unknown schema are left untouched as well.
        const backup = `${sourceFile}.corrupt-${Date.now()}`
        try {
          await fs.copyFile(sourceFile, backup)
          this.stateWarning = path.basename(sourceFile) === 'state.json'
            ? `旧版状态无法迁移，已保留备份（${path.basename(backup)}）`
            : `状态文件损坏，已恢复预置仓并保留备份（${path.basename(backup)}）`
        } catch {
          this.stateWarning = path.basename(sourceFile) === 'state.json'
            ? '旧版状态无法迁移，原文件保持不变'
            : '状态文件损坏，已恢复预置仓'
        }
        console.error('[macbox] persisted state was unreadable; reset to defaults')
      }
      await this.seedDefaults(this.stateWarning)
      return
    }

    this.reconcileSelection()
    // Writes always target desktop-state.json, including the first migration.
    await this.persistIfNeededOnInit()
  }

  private async migratePreviousCredentials(): Promise<void> {
    if (!this.previousStateDir || this.previousStateDir === this.stateDir) return
    const sourceDir = path.join(this.previousStateDir, 'credentials')
    const destinationDir = path.join(this.stateDir, 'credentials')

    const copyMissingFiles = async (source: string, destination: string): Promise<void> => {
      let entries
      try {
        entries = await fs.readdir(source, { withFileTypes: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.error('[macbox] failed to read previous credentials:', errorMessage(error))
        }
        return
      }
      await fs.mkdir(destination, { recursive: true, mode: 0o700 })
      for (const entry of entries) {
        const sourcePath = path.join(source, entry.name)
        const destinationPath = path.join(destination, entry.name)
        if (entry.isDirectory()) {
          await copyMissingFiles(sourcePath, destinationPath)
        } else if (entry.isFile()) {
          try {
            // Encrypted blobs are opaque here. Never replace an existing login
            // with an older one, follow symlinks, or delete the source files.
            await fs.copyFile(sourcePath, destinationPath, fsConstants.COPYFILE_EXCL)
            await fs.chmod(destinationPath, 0o600)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
              console.error('[macbox] failed to migrate a credential file:', errorMessage(error))
            }
          }
        }
      }
    }

    await copyMissingFiles(sourceDir, destinationDir)
  }

  private async persistIfNeededOnInit(): Promise<void> {
    // Persist normalized schema / reconciled selection once at startup so
    // legacy Phase 2 state files are upgraded immediately.
    try {
      await this.persist()
    } catch (error) {
      console.error('[macbox] failed to persist normalized state:', errorMessage(error))
    }
  }

  private async seedDefaults(warning?: string): Promise<void> {
    this.state = emptyPersistedState()
    if (process.env.MACBOX_DISABLE_AUTO_DEFAULTS !== '1') {
      try {
        const config = parseDefaultSources()
        const stored = this.buildConfigFromTVBox({
          id: PRESET_CONFIG_ID,
          name: config.name ?? BUILTIN_CONFIG_NAME,
          kind: 'preset',
          rawContent: DEFAULT_SOURCES_RAW,
          config
        })
        this.state.configs.push(stored)
      } catch (error) {
        // Keep app launchable even if bundled defaults are missing/corrupt.
        console.error('[macbox] failed to load preset defaults', errorMessage(error))
      }
    }
    this.stateWarning = warning
    this.reconcileSelection()
    await this.persist()
  }

  private async persist(): Promise<void> {
    const write = async () => {
      await fs.mkdir(this.stateDir, { recursive: true })
      this.persistSequence += 1
      const tempFile = `${this.stateFile}.${process.pid}.${this.persistSequence}.tmp`
      try {
        await fs.writeFile(tempFile, JSON.stringify(this.state, null, 2), 'utf8')
        await fs.rename(tempFile, this.stateFile)
      } catch (error) {
        await fs.rm(tempFile, { force: true }).catch(() => undefined)
        throw error
      }
    }
    // Progress and preference events can arrive together. Serialize atomic
    // replacements so an older write can never overwrite a newer one.
    const operation = this.persistQueue.catch(() => undefined).then(write)
    this.persistQueue = operation
    return operation
  }

  private buildConfigFromTVBox(input: {
    id: string
    name: string
    kind: ConfigOrigin
    url?: string
    fileName?: string
    sourcePath?: string
    rawContent: string
    config: TVBoxConfig
    fetchedAt?: string
    lastError?: string
    enabled?: boolean
    parentId?: string
  }): StoredConfig {
    const stored: StoredConfig = {
      id: input.id,
      name: input.name || input.config.name || input.fileName || input.url || '未命名配置',
      kind: input.kind,
      role: 'config',
      enabled: input.enabled ?? true,
      rawContent: input.rawContent,
      sites: input.config.sites,
      parseCount: input.config.parseCount,
      warnings: input.config.warnings,
      fetchedAt: input.fetchedAt ?? new Date().toISOString()
    }
    if (input.config.author) stored.author = input.config.author
    if (input.parentId) stored.parentId = input.parentId
    if (input.url !== undefined) stored.url = input.url
    if (input.fileName !== undefined) stored.fileName = input.fileName
    if (input.sourcePath !== undefined) stored.sourcePath = input.sourcePath
    if (input.lastError !== undefined) stored.lastError = input.lastError
    return stored
  }

  private effectiveEnabled(config: StoredConfig): boolean {
    const byId = new Map(this.state.configs.map((item) => [item.id, item]))
    const visited = new Set<string>()
    let current: StoredConfig | undefined = config
    while (current && !visited.has(current.id)) {
      visited.add(current.id)
      if (!current.enabled) return false
      current = current.parentId ? byId.get(current.parentId) : undefined
    }
    return true
  }

  private allSites(): Array<{ config: StoredConfig; index: number; site: TVBoxSite }> {
    const result: Array<{ config: StoredConfig; index: number; site: TVBoxSite }> = []
    for (const config of this.state.configs) {
      if (config.role !== 'config' || !this.effectiveEnabled(config)) continue
      config.sites.forEach((site, index) => result.push({ config, index, site }))
    }
    return result
  }

  findSite(siteId: string): { config: StoredConfig; index: number; site: TVBoxSite } | undefined {
    return this.allSites().find(
      ({ config, index, site }) => siteEntryId(config.id, index, site) === siteId
    )
  }

  /** Includes disabled configs so selection reconciliation can compare the old and new warehouse. */
  private warehouseIdForSiteId(siteId: string | undefined): string | undefined {
    if (!siteId) return undefined
    for (const config of this.state.configs) {
      if (config.sites.some((site, index) => siteEntryId(config.id, index, site) === siteId)) {
        return sourceIdForRepository(config.id, this.state.configs)
      }
    }
    return undefined
  }

  private resetSearchScopeOnWarehouseChange(previousWarehouseId: string | undefined): void {
    if (!this.state.preferences) return
    const nextWarehouseId = this.warehouseIdForSiteId(this.state.selectedSiteId)
    if (nextWarehouseId !== previousWarehouseId) {
      this.state.preferences.searchScopeMode = 'follow'
      this.state.preferences.searchSourceIds = []
    }
  }

  getPreferences(): SourceLibraryPreferences {
    return this.state.preferences ?? normalizeSourceLibraryPreferences(undefined)
  }

  isSpiderEnabled(siteId: string): boolean {
    return this.getPreferences().enabledSpiderSiteIds.includes(siteId)
  }

  async setSpiderEnabled(siteId: string, enabled: boolean): Promise<void> {
    const found = this.findSite(siteId)
    if (!found || !requiresSpiderAuthorization(found.site.compatibility)) {
      throw new Error('只有需要逐源授权的 Spider 源可以设置启用状态')
    }
    const current = this.getPreferences()
    const ids = current.enabledSpiderSiteIds.filter((id) => id !== siteId)
    if (enabled) ids.push(siteId)
    await this.updatePreferences({ enabledSpiderSiteIds: ids })
    if (!enabled && this.state.selectedSiteId === siteId) {
      await this.selectSite(this.firstSupportedSiteId() ?? null)
    }
  }

  scopedSearchInputs(): { sources: SearchSourceInput[]; repositories: SearchRepositoryInput[] } {
    const aliases = this.getPreferences().configAliases
    return {
      sources: this.state.configs.map((config) => {
        const alias = aliases[config.id]?.trim()
        return {
          id: config.id,
          name: config.name,
          ...(alias ? { alias } : {}),
          ...(config.parentId ? { parentId: config.parentId } : {})
        }
      }),
      repositories: this.allSites().map(({ config, index, site }) => {
        const id = siteEntryId(config.id, index, site)
        return {
          id,
          configId: config.id,
          name: site.name,
          // The native Huya adapter implements public room search itself, so the
          // rule's own `searchable` flag (the drpy2 rule has no search) does not hide it.
          searchable: site.searchable || site.compatibility.kind === 'huyaLive',
          isSupported:
            isSupportedSite(site) &&
            (!requiresSpiderAuthorization(site.compatibility) || this.isSpiderEnabled(id))
        }
      })
    }
  }

  private libraryConfigMeta(): LibraryConfigMeta[] {
    return this.state.configs.map((config) => {
      const meta: LibraryConfigMeta = {
        id: config.id,
        name: config.name,
        enabled: config.enabled,
        isRepository: config.role === 'repository'
      }
      if (config.parentId) meta.parentId = config.parentId
      if (config.lastError) meta.lastError = config.lastError
      if (config.url) meta.url = config.url
      if (config.fileName) meta.fileName = config.fileName
      return meta
    })
  }

  private descriptorSites(): LibrarySiteDescriptor[] {
    return this.allSites().map(({ config, index, site }) => {
      const id = siteEntryId(config.id, index, site)
      return {
        id,
        configId: config.id,
        configName: config.name,
        name: site.name,
        key: site.key,
        api: site.api,
        isSupported: site.compatibility.kind !== 'unsupported',
        isSelectable: !requiresSpiderAuthorization(site.compatibility) || this.isSpiderEnabled(id)
      }
    })
  }

  private selectionCandidates() {
    return selectionCandidates(
      this.descriptorSites(),
      this.libraryConfigMeta(),
      this.state.preferences ?? normalizeSourceLibraryPreferences(undefined)
    )
  }

  private reconcileSelection(): void {
    const candidates = this.selectionCandidates()
    const current = this.state.selectedSiteId
    const next = SiteSelectionResolver.reconcile(current, current, candidates)
    if (next) this.state.selectedSiteId = next
    else delete this.state.selectedSiteId
  }

  private pendingHideSelection(
    previousSelected: string | undefined,
    previousWarehouseId = this.warehouseIdForSiteId(previousSelected)
  ): void {
    const candidates = this.selectionCandidates()
    if (!previousSelected) {
      this.reconcileSelection()
      this.resetSearchScopeOnWarehouseChange(previousWarehouseId)
      return
    }
    const previous = candidates.find((item) => item.id === previousSelected)
    if (!previous) {
      const next = SiteSelectionResolver.nextCompatible(previousSelected, candidates)
      if (next) this.state.selectedSiteId = next
      else delete this.state.selectedSiteId
      this.resetSearchScopeOnWarehouseChange(previousWarehouseId)
      return
    }
    if (previous.isHidden) {
      const next = SiteSelectionResolver.nextCompatible(previousSelected, candidates)
      if (next) this.state.selectedSiteId = next
      else delete this.state.selectedSiteId
      this.resetSearchScopeOnWarehouseChange(previousWarehouseId)
      return
    }
    this.reconcileSelection()
    this.resetSearchScopeOnWarehouseChange(previousWarehouseId)
  }

  private firstSupportedSiteId(): string | undefined {
    return this.selectionCandidates().find((item) => item.isSupported && !item.isHidden)?.id
  }

  getSiteViews(): SiteView[] {
    return this.allSites().map(({ config, index, site }) => {
      const view: SiteView = {
        id: siteEntryId(config.id, index, site),
        configId: config.id,
        configName: config.name,
        key: site.key,
        name: site.name,
        api: site.api,
        searchable: site.searchable,
        quickSearch: site.quickSearch,
        filterable: site.filterable,
        compatibility: site.compatibility
      }
      if (site.type !== undefined) view.type = site.type
      if (requiresSpiderAuthorization(site.compatibility)) view.spiderEnabled = this.isSpiderEnabled(view.id)
      return view
    })
  }

  getConfigViews(): ConfigView[] {
    const aliases = this.getPreferences().configAliases
    return this.state.configs.map((config) => {
      const supported = config.sites.filter(isSupportedSite).length
      const view: ConfigView = {
        id: config.id,
        name: config.name,
        kind: config.role === 'repository' ? 'repository' : config.kind,
        origin: config.kind,
        enabled: config.enabled,
        fetchedAt: config.fetchedAt,
        warnings: config.warnings,
        siteCount: config.sites.length,
        supportedCount: supported,
        unsupportedCount: config.sites.length - supported
      }
      const alias = aliases[config.id]?.trim()
      if (alias) view.alias = alias
      if (config.author !== undefined) view.author = config.author
      if (config.parentId !== undefined) view.parentId = config.parentId
      if (config.url !== undefined) view.url = config.url
      if (config.fileName !== undefined) view.fileName = config.fileName
      if (config.lastError !== undefined) view.lastError = config.lastError
      return view
    })
  }

  bootstrapPayload(): AppBootstrap {
    const payload: AppBootstrap = {
      configs: this.getConfigViews(),
      sites: this.getSiteViews(),
      preferences: {
        ...(this.state.preferences ?? normalizeSourceLibraryPreferences(undefined)),
        hiddenSiteIds: [...(this.state.preferences?.hiddenSiteIds ?? [])],
        hiddenRepoIds: [...(this.state.preferences?.hiddenRepoIds ?? [])],
        collapsedRepoIds: [...(this.state.preferences?.collapsedRepoIds ?? [])],
        enabledSpiderSiteIds: [...(this.state.preferences?.enabledSpiderSiteIds ?? [])],
        siteOrderByRepo: Object.fromEntries(
          Object.entries(this.state.preferences?.siteOrderByRepo ?? {}).map(([key, value]) => [key, [...value]])
        ),
        configAliases: { ...(this.state.preferences?.configAliases ?? {}) }
      },
      playbackPreferences: { ...this.state.playbackPreferences },
      searchHistory: this.state.searchHistory.map((entry) => ({ ...entry })),
      playbackHistory: this.state.playbackHistory.map((entry) => ({ ...entry })),
      playback: PLAYBACK_CAPABILITIES
    }
    if (this.state.selectedSiteId) payload.selectedSiteId = this.state.selectedSiteId
    if (this.stateWarning) payload.stateWarning = this.stateWarning
    return payload
  }

  async selectSite(siteId: string | null): Promise<void> {
    const previousWarehouseId = this.warehouseIdForSiteId(this.state.selectedSiteId)
    if (siteId === null) {
      delete this.state.selectedSiteId
      this.resetSearchScopeOnWarehouseChange(previousWarehouseId)
      await this.persist()
      return
    }
    const found = this.findSite(siteId)
    if (!found) throw new Error('所选源不存在或已失效')
    this.state.selectedSiteId = siteId
    if (this.state.preferences) this.state.preferences.siteSelectionMode = 'single'
    this.resetSearchScopeOnWarehouseChange(previousWarehouseId)
    await this.persist()
  }

  async updatePreferences(patch: SourceLibraryPreferencesPatch): Promise<void> {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('偏好设置参数无效')
    }
    const current = this.state.preferences ?? normalizeSourceLibraryPreferences(undefined)
    const previousSelected = this.state.selectedSiteId
    this.state.preferences = applySourceLibraryPreferencesPatch(current, patch)
    this.pendingHideSelection(previousSelected)
    await this.persist()
  }

  async updatePlaybackPreferences(patch: PlaybackPreferencesPatch): Promise<void> {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('播放偏好参数无效')
    }
    this.state.playbackPreferences = applyPlaybackPreferencesPatch(this.state.playbackPreferences, patch)
    await this.persist()
  }

  async recordSearch(keyword: string): Promise<void> {
    this.state.searchHistory = recordSearchHistory(this.state.searchHistory, keyword)
    await this.persist()
  }

  async removeSearchHistory(keyword: string): Promise<void> {
    this.state.searchHistory = removeSearchHistoryEntry(this.state.searchHistory, keyword)
    await this.persist()
  }

  async clearSearchHistory(): Promise<void> {
    this.state.searchHistory = []
    await this.persist()
  }

  async savePlaybackProgress(progress: PlaybackProgressInput): Promise<void> {
    this.state.playbackHistory = upsertPlaybackProgress(this.state.playbackHistory, progress)
    await this.persist()
  }

  async removePlaybackHistory(id: string): Promise<void> {
    this.state.playbackHistory = removePlaybackHistoryEntry(this.state.playbackHistory, id)
    await this.persist()
  }

  async clearPlaybackHistory(): Promise<void> {
    this.state.playbackHistory = []
    await this.persist()
  }

  async setConfigEnabled(configId: string, enabled: boolean): Promise<void> {
    const config = this.state.configs.find((item) => item.id === configId)
    if (!config) throw new Error('配置不存在')
    const previousSelected = this.state.selectedSiteId
    config.enabled = enabled
    this.pendingHideSelection(previousSelected)
    await this.persist()
  }

  private collectDescendantIds(configId: string): Set<string> {
    const ids = new Set<string>([configId])
    let changed = true
    while (changed) {
      changed = false
      for (const config of this.state.configs) {
        if (config.parentId && ids.has(config.parentId) && !ids.has(config.id)) {
          ids.add(config.id)
          changed = true
        }
      }
    }
    return ids
  }

  private cleanupPreferencesForRemoved(ids: Set<string>, removedSiteIds: Set<string>): void {
    if (!this.state.preferences) return
    const prefs = this.state.preferences
    prefs.hiddenRepoIds = prefs.hiddenRepoIds.filter((id) => !ids.has(id))
    prefs.collapsedRepoIds = prefs.collapsedRepoIds.filter((id) => !ids.has(id))
    prefs.hiddenSiteIds = prefs.hiddenSiteIds.filter((id) => !removedSiteIds.has(id))
    prefs.searchSourceIds = prefs.searchSourceIds.filter((id) => !removedSiteIds.has(id))
    for (const id of ids) delete prefs.siteOrderByRepo[id]
    for (const id of ids) delete prefs.configAliases[id]
  }

  async removeConfig(configId: string): Promise<void> {
    const config = this.state.configs.find((item) => item.id === configId)
    if (!config) throw new Error('配置不存在')
    if (config.kind === 'preset') throw new Error('预置仓不能删除，可在仓列表中查看状态')
    const previousWarehouseId = this.warehouseIdForSiteId(this.state.selectedSiteId)
    const ids = this.collectDescendantIds(configId)
    const removedSiteIds = new Set<string>()
    for (const item of this.state.configs) {
      if (!ids.has(item.id)) continue
      item.sites.forEach((site, index) => removedSiteIds.add(siteEntryId(item.id, index, site)))
    }
    this.state.configs = this.state.configs.filter((item) => !ids.has(item.id))
    this.cleanupPreferencesForRemoved(ids, removedSiteIds)
    this.pendingHideSelection(this.state.selectedSiteId, previousWarehouseId)
    await this.persist()
  }

  private localReadError(url: URL, error: unknown): Error {
    const name = (() => {
      try {
        return path.basename(fileURLToPath(url))
      } catch {
        return '本地文件'
      }
    })()
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') return new Error(`本地配置文件不存在：${name}`)
    if (code === 'EACCES' || code === 'EPERM') return new Error(`没有权限读取本地配置文件：${name}`)
    return new Error(`无法读取本地配置文件：${name}`)
  }

  private async readLocalFileBytes(url: URL): Promise<Uint8Array> {
    let filePath: string
    try {
      filePath = fileURLToPath(url)
    } catch {
      throw new Error('本地配置文件路径无效')
    }
    let stat
    try {
      stat = await fs.stat(filePath)
    } catch (error) {
      throw this.localReadError(url, error)
    }
    if (!stat.isFile()) throw new Error(`本地配置不是文件：${path.basename(filePath)}`)
    if (stat.size > MAX_LOCAL_CONFIG_BYTES) {
      throw new Error(`本地配置文件过大（最大 ${Math.floor(MAX_LOCAL_CONFIG_BYTES / (1024 * 1024))} MB）`)
    }
    try {
      return await fs.readFile(filePath)
    } catch (error) {
      throw this.localReadError(url, error)
    }
  }

  private createLoader(origin: ConfigOrigin): MultiRepoLoader {
    if (origin === 'local') {
      return new MultiRepoLoader(this.httpClientFactory(), {
        allowFileURLs: true,
        readFileURL: (url) => this.readLocalFileBytes(url)
      })
    }
    return new MultiRepoLoader(this.httpClientFactory())
  }

  private buildNodeConfig(
    node: LoadedRepoNode,
    origin: ConfigOrigin,
    id: string,
    parentId: string | undefined,
    source: { url?: string; fileName?: string; sourcePath?: string },
    existing?: StoredConfig
  ): StoredConfig {
    const now = new Date().toISOString()
    const kind: ConfigOrigin = source.url && !source.sourcePath ? 'remote' : origin
    if (node.content.kind === 'config') {
      const parsedName = node.content.config.name
      const name = (parentId === undefined && parsedName ? parsedName : node.name) ||
        parsedName || node.name || source.fileName || source.url || '未命名配置'
      const stored = this.buildConfigFromTVBox({
        id,
        name,
        kind,
        url: source.url,
        fileName: source.fileName,
        sourcePath: source.sourcePath,
        rawContent: node.rawContent ?? '',
        config: node.content.config,
        fetchedAt: now,
        enabled: existing?.enabled ?? true,
        parentId
      })
      return stored
    }
    if (node.content.kind === 'directory') {
      const declaredName = node.content.directory.name
      const stored: StoredConfig = {
        id,
        name: (parentId === undefined && declaredName ? declaredName : node.name) ||
          declaredName || node.name || source.fileName || source.url || '多仓配置',
        kind,
        role: 'repository',
        enabled: existing?.enabled ?? true,
        rawContent: node.rawContent ?? '',
        sites: [],
        parseCount: 0,
        warnings: node.content.directory.warnings,
        fetchedAt: now
      }
      if (parentId) stored.parentId = parentId
      if (source.url !== undefined) stored.url = source.url
      if (source.fileName !== undefined) stored.fileName = source.fileName
      if (source.sourcePath !== undefined) stored.sourcePath = source.sourcePath
      return stored
    }
    // Failed child: preserve cached content when refreshing an existing config.
    if (existing) {
      return {
        ...existing,
        parentId,
        lastError: node.content.message,
        sites: cloneSiteArray(existing.sites),
        warnings: [...existing.warnings]
      }
    }
    const stored: StoredConfig = {
      id,
      name: node.name || source.fileName || source.url || '加载失败的配置',
      kind,
      role: 'config',
      enabled: true,
      rawContent: '',
      sites: [],
      parseCount: 0,
      warnings: [],
      fetchedAt: now,
      lastError: node.content.message
    }
    if (parentId) stored.parentId = parentId
    if (source.url !== undefined) stored.url = source.url
    if (source.fileName !== undefined) stored.fileName = source.fileName
    if (source.sourcePath !== undefined) stored.sourcePath = source.sourcePath
    return stored
  }

  private sourceForNode(
    node: LoadedRepoNode,
    _origin: ConfigOrigin
  ): { url?: string; fileName?: string; sourcePath?: string } {
    const urlString = node.urlString
    if (urlString) {
      try {
        const parsed = new URL(urlString)
        const scheme = parsed.protocol.replace(/:$/, '').toLowerCase()
        if (scheme === 'file') {
          const filePath = fileURLToPath(parsed)
          return { fileName: path.basename(filePath), sourcePath: path.normalize(filePath) }
        }
        if (scheme === 'http' || scheme === 'https') {
          return { url: urlString }
        }
      } catch {
        // fall through
      }
    }
    return {}
  }

  private sourceKeyForSource(source: { url?: string; fileName?: string; sourcePath?: string }): string | undefined {
    if (source.sourcePath) return `file:${path.normalize(source.sourcePath)}`
    if (source.url) return `url:${canonicalURL(source.url)}`
    return undefined
  }

  private nodeIdForSource(
    origin: ConfigOrigin,
    source: { url?: string; sourcePath?: string },
    parentId: string | undefined,
    nodeName: string,
    index: number
  ): string {
    const key = this.sourceKeyForSource(source)
    if (key) return `${source.sourcePath ? 'local' : 'remote'}-${stableHash(key)}`
    return `failed-${stableHash(`${parentId ?? 'root'}|${nodeName}|${index}`)}`
  }

  private flattenNodeTree(
    rootNode: LoadedRepoNode,
    origin: ConfigOrigin,
    rootId: string,
    existingDescendants: StoredConfig[]
  ): StoredConfig[] {
    const result: StoredConfig[] = []
    const existingBySource = new Map<string, StoredConfig>()
    for (const config of existingDescendants) {
      const key = sourceKeyOf(config)
      if (key && !existingBySource.has(key)) existingBySource.set(key, config)
    }
    const usedIds = new Set<string>(
      this.state.configs
        .filter((config) => !existingDescendants.some((item) => item.id === config.id))
        .map((config) => config.id)
    )
    usedIds.add(rootId)

    const allocate = (preferred: string, parentId: string | undefined, name: string, index: number): string => {
      let id = preferred
      if (usedIds.has(id)) id = `${preferred}-${stableHash(`${parentId ?? 'root'}|${name}|${index}`).slice(0, 6)}`
      let suffix = 1
      while (usedIds.has(id)) {
        id = `${preferred}-${suffix}`
        suffix += 1
      }
      usedIds.add(id)
      return id
    }

    const visit = (node: LoadedRepoNode, parent: StoredConfig, index: number): void => {
      const source = this.sourceForNode(node, origin)
      const key = this.sourceKeyForSource(source)
      const existing = key ? existingBySource.get(key) : undefined
      const preferred = existing?.id ?? this.nodeIdForSource(origin, source, parent.id, node.name, index)
      const id = allocate(preferred, parent.id, node.name, index)
      const child = this.buildNodeConfig(node, origin, id, parent.id, source, existing)
      result.push(child)
      if (node.content.kind === 'directory') {
        node.children.forEach((grandchild, childIndex) => {
          visit(grandchild, child, childIndex)
        })
      }
    }

    rootNode.children.forEach((child, index) => {
      // Use a temporary root placeholder with the final id for parent linkage.
      const rootPlaceholder: StoredConfig = {
        id: rootId,
        name: rootNode.name,
        kind: origin === 'remote' ? 'remote' : origin,
        role: 'config',
        enabled: true,
        rawContent: '',
        sites: [],
        parseCount: 0,
        warnings: [],
        fetchedAt: new Date().toISOString()
      }
      visit(child, rootPlaceholder, index)
    })
    return result
  }

  private installRootNode(
    rootNode: LoadedRepoNode,
    origin: ConfigOrigin,
    source: { url?: string; fileName?: string; sourcePath?: string },
    existingRoot?: StoredConfig
  ): StoredConfig[] {
    const oldIds = existingRoot ? this.collectDescendantIds(existingRoot.id) : new Set<string>()
    const existingDescendants = this.state.configs.filter(
      (config) => oldIds.has(config.id) && config.id !== existingRoot?.id
    )
    let rootId: string
    if (existingRoot) {
      rootId = existingRoot.id
    } else {
      const key = this.sourceKeyForSource(source)
      rootId = `${source.sourcePath ? 'local' : 'remote'}-${stableHash(key ?? `${origin}:${Date.now()}`)}`
    }
    const root = this.buildNodeConfig(rootNode, origin, rootId, undefined, source, existingRoot)
    if (existingRoot) {
      root.enabled = existingRoot.enabled
    }
    // Root parent must stay undefined.
    delete root.parentId
    // Use root as the real parent for descendants built above.
    const descendants = this.flattenNodeTree(rootNode, origin, rootId, existingDescendants).map((child) =>
      child.parentId ? child : { ...child, parentId: rootId }
    )
    const replacement = [root, ...descendants]

    const oldIndex = existingRoot ? this.state.configs.findIndex((item) => item.id === existingRoot.id) : -1
    const remaining = this.state.configs.filter((item) => !oldIds.has(item.id))
    if (oldIndex >= 0) {
      // Preserve approximate top-level insertion slot after filtering.
      const beforeCount = this.state.configs
        .slice(0, oldIndex)
        .filter((item) => !oldIds.has(item.id)).length
      remaining.splice(beforeCount, 0, ...replacement)
      this.state.configs = remaining
    } else {
      this.state.configs.push(...replacement)
    }
    return replacement
  }

  async addRemoteConfig(rawUrl: string, rawAlias?: string): Promise<void> {
    let url: URL
    try {
      url = new URL(rawUrl.trim())
    } catch {
      throw new Error('请输入有效的 HTTP(S) 配置地址')
    }
    const scheme = url.protocol.replace(/:$/, '').toLowerCase()
    if ((scheme !== 'http' && scheme !== 'https') || !url.hostname) {
      throw new Error('仅支持 HTTP(S) 配置地址')
    }
    const urlString = canonicalURL(url.toString())
    const loader = this.createLoader('remote')
    const rootNode = await loader.loadNode(urlString)
    if (rootNode.content.kind === 'failed') {
      throw new Error(rootNode.content.message)
    }
    const existingRoot = this.state.configs.find(
      (config) => !config.parentId && config.kind !== 'preset' && config.url && sameRemoteUrl(config.url, urlString)
    )
    const replacement = this.installRootNode(rootNode, 'remote', { url: urlString }, existingRoot)
    const alias = normalizeConfigAlias(rawAlias)
    if (alias !== '') {
      const preferences = this.getPreferences()
      this.state.preferences = {
        ...preferences,
        configAliases: { ...preferences.configAliases, [replacement[0].id]: alias }
      }
    }
    this.reconcileSelection()
    await this.persist()
  }

  async importLocalConfig(filePath: string): Promise<void> {
    const normalizedPath = path.normalize(filePath)
    let fileURL: string
    try {
      fileURL = pathToFileURL(normalizedPath).toString()
    } catch {
      throw new Error('本地配置文件路径无效')
    }
    // Validate readability/size before invoking the multi-repo loader.
    try {
      const stat = await fs.stat(normalizedPath)
      if (!stat.isFile()) throw new Error('所选路径不是文件')
      if (stat.size > MAX_LOCAL_CONFIG_BYTES) {
        throw new Error(`本地配置文件过大（最大 ${Math.floor(MAX_LOCAL_CONFIG_BYTES / (1024 * 1024))} MB）`)
      }
      if (stat.size === 0) throw new Error('所选配置文件为空')
    } catch (error) {
      if (error instanceof Error && (error.message.includes('不是文件') || error.message.includes('过大') || error.message.includes('为空'))) {
        throw error
      }
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') throw new Error('所选本地配置文件不存在')
      if (code === 'EACCES' || code === 'EPERM') throw new Error('没有权限读取所选本地配置文件')
      throw new Error('无法读取所选本地配置文件')
    }
    const loader = this.createLoader('local')
    const basename = path.basename(normalizedPath)
    const rootNode = await loader.loadNode(fileURL, basename, 1)
    if (rootNode.content.kind === 'failed') {
      throw new Error(rootNode.content.message)
    }
    const existingRoot = this.state.configs.find(
      (config) =>
        !config.parentId &&
        config.kind !== 'preset' &&
        config.sourcePath &&
        path.normalize(config.sourcePath) === normalizedPath
    )
    this.installRootNode(rootNode, 'local', { fileName: basename, sourcePath: normalizedPath }, existingRoot)
    this.reconcileSelection()
    await this.persist()
  }

  private resolveRefreshSource(config: StoredConfig): { origin: ConfigOrigin; source: { url?: string; fileName?: string; sourcePath?: string }; loadURL: string; label: string } {
    if (config.sourcePath) {
      return {
        origin: 'local',
        source: { fileName: config.fileName ?? path.basename(config.sourcePath), sourcePath: config.sourcePath },
        loadURL: pathToFileURL(config.sourcePath).toString(),
        label: config.fileName ?? path.basename(config.sourcePath)
      }
    }
    if (config.url) {
      return {
        origin: 'remote',
        source: { url: config.url },
        loadURL: config.url,
        label: config.url
      }
    }
    throw new Error('该配置缺少远程地址或本地文件，无法刷新')
  }

  private async refreshStoredConfig(config: StoredConfig, allowRootReplace: boolean): Promise<void> {
    if (config.kind === 'preset') {
      try {
        const parsed = parseDefaultSources()
        config.sites = parsed.sites
        config.parseCount = parsed.parseCount
        config.warnings = parsed.warnings
        config.role = 'config'
        config.fetchedAt = new Date().toISOString()
        delete config.lastError
      } catch (error) {
        config.lastError = errorMessage(error)
      }
      return
    }
    let resolved: ReturnType<StateStore['resolveRefreshSource']>
    try {
      resolved = this.resolveRefreshSource(config)
    } catch (error) {
      config.lastError = errorMessage(error)
      return
    }
    const loader = this.createLoader(resolved.origin)
    try {
      const rootNode = await loader.loadNode(resolved.loadURL, config.name, 1)
      if (rootNode.content.kind === 'failed') {
        throw new Error(rootNode.content.message)
      }
      if (!config.parentId && allowRootReplace) {
        this.installRootNode(rootNode, resolved.origin, resolved.source, config)
      } else if (rootNode.content.kind === 'config') {
        const now = new Date().toISOString()
        const parsed = rootNode.content.config
        config.rawContent = rootNode.rawContent ?? ''
        config.sites = parsed.sites
        config.parseCount = parsed.parseCount
        config.warnings = parsed.warnings
        if (parsed.author) config.author = parsed.author
        if (rootNode.name) config.name = rootNode.name
        config.fetchedAt = now
        delete config.lastError
      } else {
        config.lastError = '该地址当前返回多配置目录，请使用“刷新全部配置”以展开子配置；已保留缓存配置'
      }
    } catch (error) {
      // Keep cached sites/raw content on refresh failure; record actionable error.
      config.lastError = errorMessage(error)
    }
  }

  async refreshConfigs(): Promise<void> {
    const previousSelected = this.state.selectedSiteId
    const topLevelIds = this.state.configs.filter((config) => !config.parentId).map((config) => config.id)
    for (const id of topLevelIds) {
      const config = this.state.configs.find((item) => item.id === id)
      if (config) await this.refreshStoredConfig(config, true)
    }
    this.pendingHideSelection(previousSelected)
    await this.persist()
  }

  async refreshConfig(configId: string): Promise<void> {
    const config = this.state.configs.find((item) => item.id === configId)
    if (!config) throw new Error('配置不存在')
    const previousSelected = this.state.selectedSiteId
    await this.refreshStoredConfig(config, !config.parentId)
    this.pendingHideSelection(previousSelected)
    await this.persist()
  }

  /** Used only by tests/smoke helpers: parse raw text without touching disk. */
  static parseRawConfig(raw: string): TVBoxConfig {
    try {
      return parseTVBoxConfigText(raw)
    } catch {
      const doc = parseMultiRepoString(raw)
      if (doc.kind === 'config') return doc.config
      throw new Error('该配置是多仓目录，请使用“添加远程配置”')
    }
  }
}

export { configParentMap }
