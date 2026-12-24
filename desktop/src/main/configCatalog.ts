/**
 * Configuration catalog domain model and loaded-tree installation.
 *
 * This module deliberately has no network, filesystem-persistence or Electron
 * dependencies. StateStore owns transport and atomic disk writes; this module
 * owns the stored configuration records and their parent/child relationships.
 */

import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LoadedRepoNode } from '../core/multiRepo'
import { TVBoxConfig, TVBoxSite, classifySite, parseTVBoxConfigText } from '../core/tvbox'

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

export interface ConfigSource {
  url?: string
  fileName?: string
  sourcePath?: string
}

export interface InstalledConfigTree {
  configs: StoredConfig[]
  installed: StoredConfig[]
}

function stableHash(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function canonicalConfigURL(urlString: string): string {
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
  return lhs === rhs || canonicalConfigURL(lhs) === canonicalConfigURL(rhs)
}

function sourceKeyOf(config: StoredConfig): string | undefined {
  if (config.sourcePath) return `file:${path.normalize(config.sourcePath)}`
  if (config.url) return `url:${canonicalConfigURL(config.url)}`
  return undefined
}

function sourceKeyForSource(source: ConfigSource): string | undefined {
  if (source.sourcePath) return `file:${path.normalize(source.sourcePath)}`
  if (source.url) return `url:${canonicalConfigURL(source.url)}`
  return undefined
}

function cloneSiteArray(sites: TVBoxSite[]): TVBoxSite[] {
  return sites.map((site) => ({
    ...site,
    compatibility: { ...site.compatibility } as TVBoxSite['compatibility']
  }))
}

export function isStoredConfigCandidate(value: unknown): value is Partial<StoredConfig> & { id: string } {
  return Boolean(value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string')
}

export function normalizeStoredConfig(raw: Partial<StoredConfig> & { id: string }): StoredConfig {
  const kind: ConfigOrigin =
    raw.kind === 'preset' || raw.kind === 'local' || raw.kind === 'remote' ? raw.kind : 'remote'
  const role: StoredConfig['role'] = raw.role === 'repository' ? 'repository' : 'config'
  const sites = Array.isArray(raw.sites) ? cloneSiteArray(raw.sites as TVBoxSite[]) : []
  // Older imports dropped object-valued Spider ext, even on already classified sites.
  let reparsedSites: TVBoxSite[] | undefined
  const needsReparse = sites.some((site) => site.type === '3' ||
    site.compatibility.kind === 'pythonSpider' || site.compatibility.kind === 'androidSpider')
  if (needsReparse && typeof raw.rawContent === 'string' && raw.rawContent !== '') {
    try {
      reparsedSites = parseTVBoxConfigText(raw.rawContent).sites
    } catch {
      reparsedSites = undefined
    }
  }
  sites.forEach((site, index) => {
    const candidate = reparsedSites?.[index]
    const reparsed = candidate?.key === site.key && candidate?.api === site.api ? candidate : undefined
    if (site.type === '3' && (site.compatibility.kind === 'unsupported' || site.compatibility.kind === 'huyaLive')) {
      if (reparsed) {
        site.compatibility = reparsed.compatibility
        site.spider = reparsed.spider
      } else {
        site.compatibility = classifySite(site.key, site.type, site.api, site.jar, site.ext, site.spider)
      }
    }
    if (site.ext || !reparsed?.ext || reparsed.compatibility.kind !== site.compatibility.kind) return
    if (site.compatibility.kind === 'pythonSpider' ||
        (site.compatibility.kind === 'androidSpider' && (site.jar || site.spider) === (reparsed.jar || reparsed.spider))) {
      site.ext = reparsed.ext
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

export function storedConfigFromTVBox(input: {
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

export function collectConfigTreeIds(configs: StoredConfig[], configId: string): Set<string> {
  const ids = new Set<string>([configId])
  let changed = true
  while (changed) {
    changed = false
    for (const config of configs) {
      if (config.parentId && ids.has(config.parentId) && !ids.has(config.id)) {
        ids.add(config.id)
        changed = true
      }
    }
  }
  return ids
}

/** Find an existing non-preset top-level config representing the same origin. */
export function findConfigRootBySource(configs: StoredConfig[], source: ConfigSource): StoredConfig | undefined {
  return configs.find((config) => {
    if (config.parentId || config.kind === 'preset') return false
    if (source.sourcePath) {
      return Boolean(config.sourcePath && path.normalize(config.sourcePath) === path.normalize(source.sourcePath))
    }
    if (source.url) return sameRemoteUrl(config.url, source.url)
    return false
  })
}

function sourceForNode(node: LoadedRepoNode): ConfigSource {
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
      // A failed or invalid child has no refreshable source.
    }
  }
  return {}
}

function buildNodeConfig(
  node: LoadedRepoNode,
  origin: ConfigOrigin,
  id: string,
  parentId: string | undefined,
  source: ConfigSource,
  existing?: StoredConfig
): StoredConfig {
  const now = new Date().toISOString()
  const kind: ConfigOrigin = source.url && !source.sourcePath ? 'remote' : origin
  if (node.content.kind === 'config') {
    const parsedName = node.content.config.name
    const name = (parentId === undefined && parsedName ? parsedName : node.name) ||
      parsedName || node.name || source.fileName || source.url || '未命名配置'
    return storedConfigFromTVBox({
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

function nodeIdForSource(source: ConfigSource, parentId: string | undefined, nodeName: string, index: number): string {
  const key = sourceKeyForSource(source)
  if (key) return `${source.sourcePath ? 'local' : 'remote'}-${stableHash(key)}`
  return `failed-${stableHash(`${parentId ?? 'root'}|${nodeName}|${index}`)}`
}

function flattenNodeTree(
  configs: StoredConfig[],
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
    configs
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
    const source = sourceForNode(node)
    const key = sourceKeyForSource(source)
    const existing = key ? existingBySource.get(key) : undefined
    const preferred = existing?.id ?? nodeIdForSource(source, parent.id, node.name, index)
    const id = allocate(preferred, parent.id, node.name, index)
    const child = buildNodeConfig(node, origin, id, parent.id, source, existing)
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

/**
 * Install or replace one loaded root without mutating the caller's array.
 * Existing source-keyed descendants keep their IDs, enabled state and cached
 * content when a child fails during refresh.
 */
export function installConfigTree(
  configs: StoredConfig[],
  rootNode: LoadedRepoNode,
  origin: ConfigOrigin,
  source: ConfigSource,
  existingRoot?: StoredConfig
): InstalledConfigTree {
  const oldIds = existingRoot ? collectConfigTreeIds(configs, existingRoot.id) : new Set<string>()
  const existingDescendants = configs.filter(
    (config) => oldIds.has(config.id) && config.id !== existingRoot?.id
  )
  let rootId: string
  if (existingRoot) {
    rootId = existingRoot.id
  } else {
    const key = sourceKeyForSource(source)
    rootId = `${source.sourcePath ? 'local' : 'remote'}-${stableHash(key ?? `${origin}:${Date.now()}`)}`
  }
  const root = buildNodeConfig(rootNode, origin, rootId, undefined, source, existingRoot)
  if (existingRoot) root.enabled = existingRoot.enabled
  // Root parent must stay undefined.
  delete root.parentId
  const descendants = flattenNodeTree(configs, rootNode, origin, rootId, existingDescendants).map((child) =>
    child.parentId ? child : { ...child, parentId: rootId }
  )
  const installed = [root, ...descendants]

  const oldIndex = existingRoot ? configs.findIndex((item) => item.id === existingRoot.id) : -1
  const remaining = configs.filter((item) => !oldIds.has(item.id))
  if (oldIndex >= 0) {
    // Preserve approximate top-level insertion slot after filtering.
    const beforeCount = configs
      .slice(0, oldIndex)
      .filter((item) => !oldIds.has(item.id)).length
    remaining.splice(beforeCount, 0, ...installed)
  } else {
    remaining.push(...installed)
  }
  return { configs: remaining, installed }
}
