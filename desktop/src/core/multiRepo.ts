/**
 * Multi-repository ("多仓") TVBox config parsing and recursive loading.
 */

import {
  HttpClient,
  buildHttpRequest,
  createFetchHttpClient
} from './http'
import { JsonObject, JsonValue, asArray, asObject, getNonEmptyString, looseString } from './jsonValue'
import {
  TVBoxConfig,
  TVBoxConfigError,
  decodeConfigDocumentBytes,
  decodeConfigTextFromBytes,
  hasEncryptedConfigMarker,
  normalizeConfigText,
  parseConfigJSONValue,
  parseTVBoxConfigJSON
} from './tvbox'

export interface RepoReference {
  name: string
  rawURL: string
  resolvedURL?: string
}

export interface RepoDirectory {
  name?: string
  entries: RepoReference[]
  warnings: string[]
}

export type ConfigDocument =
  | { kind: 'config'; config: TVBoxConfig }
  | { kind: 'directory'; directory: RepoDirectory }

export type MultiRepoConfigErrorCode = 'missingContent' | 'invalidURL' | 'unsupportedScheme' | 'httpStatus'

export class MultiRepoConfigError extends Error {
  readonly code: MultiRepoConfigErrorCode
  readonly detail?: string | number

  constructor(code: MultiRepoConfigErrorCode, detail?: string | number) {
    super(formatMultiRepoError(code, detail))
    this.name = 'MultiRepoConfigError'
    this.code = code
    this.detail = detail
  }
}

function formatMultiRepoError(code: MultiRepoConfigErrorCode, detail?: string | number): string {
  switch (code) {
    case 'missingContent':
      return '配置内容为空'
    case 'invalidURL':
      return `仓库地址无效：${detail ?? ''}`
    case 'unsupportedScheme':
      return `不支持的仓库地址协议：${detail ?? ''}`
    case 'httpStatus':
      return `仓库接口返回 HTTP ${detail}`
  }
}

const CONTAINER_ALIASES = new Set([
  'urls',
  'repos',
  'repo',
  'repositories',
  'repository',
  'storehouse',
  'storehouses',
  'warehouse',
  'warehouses',
  'houses',
  'house',
  'sources',
  'configs',
  'configlist',
  'repolist',
  'list',
  'items',
  'filelist',
  'jsonlist',
  'sourceurls',
  'configurls'
])

const URL_KEYS = [
  'url',
  'link',
  'address',
  'href',
  'path',
  'config',
  'configurl',
  'json',
  'file',
  'src',
  'value',
  'api',
  'u'
]

const NAME_KEYS = [
  'name',
  'title',
  'label',
  'desc',
  'description',
  'remark',
  'note',
  'group',
  'id',
  'author'
]

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/_/g, '').replace(/-/g, '')
}

function resolveURL(raw: string, baseURL?: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  if (baseURL) {
    try {
      const resolved = new URL(trimmed, baseURL)
      if (resolved.protocol) return resolved.toString()
    } catch {
      // fall through to absolute parse
    }
  }
  try {
    const url = new URL(trimmed)
    if (url.protocol) return url.toString()
  } catch {
    return undefined
  }
  return undefined
}

function urlHost(urlString: string): string | undefined {
  try {
    const host = new URL(urlString).host
    return host === '' ? undefined : host
  } catch {
    return undefined
  }
}

function urlLastPathComponent(urlString: string): string | undefined {
  try {
    const url = new URL(urlString)
    const segments = url.pathname.split('/').filter((segment) => segment !== '')
    const last = segments.pop()
    if (!last) return undefined
    const dot = last.lastIndexOf('.')
    return dot > 0 ? last.slice(0, dot) : last
  } catch {
    return undefined
  }
}

function parseStringEntry(raw: string, _index: number, baseURL?: string): RepoReference | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const resolved = resolveURL(trimmed, baseURL)
  const host = resolved ? urlHost(resolved) : undefined
  const name = host ?? (resolved ? urlLastPathComponent(resolved) ?? trimmed : trimmed)
  const entry: RepoReference = { name, rawURL: trimmed }
  if (resolved) entry.resolvedURL = resolved
  return entry
}

function parseEntryObject(
  object: JsonObject,
  index: number,
  baseURL: string | undefined,
  warnings: string[]
): RepoReference | undefined {
  const normalizedLookup = new Map<string, JsonValue>()
  for (const [key, value] of Object.entries(object)) {
    const normalized = normalizeKey(key)
    if (!normalizedLookup.has(normalized)) normalizedLookup.set(normalized, value)
  }

  let rawURL: string | undefined
  for (const key of URL_KEYS) {
    const value = normalizedLookup.get(key)
    if (value !== undefined) {
      const string = looseString(value)?.trim()
      if (string) {
        rawURL = string
        break
      }
    }
  }

  let name: string | undefined
  for (const key of NAME_KEYS) {
    const value = normalizedLookup.get(key)
    if (value !== undefined) {
      const string = looseString(value)?.trim()
      if (string) {
        name = string
        break
      }
    }
  }

  if (rawURL === undefined) {
    warnings.push(`已忽略第 ${index + 1} 个缺少 url 的仓库条目`)
    return undefined
  }

  const resolved = resolveURL(rawURL, baseURL)
  if (name === undefined) {
    if (resolved) {
      name = urlHost(resolved) ?? urlLastPathComponent(resolved) ?? rawURL
    } else {
      name = rawURL
    }
  }
  const entry: RepoReference = { name: name ?? rawURL, rawURL }
  if (resolved) entry.resolvedURL = resolved
  return entry
}

function makeEntry(name: string, rawURL: string, baseURL?: string): RepoReference {
  const resolved = resolveURL(rawURL, baseURL)
  const resolvedName = name.trim()
  const fallback = (resolved ? urlHost(resolved) : undefined) ?? rawURL
  const entry: RepoReference = { name: resolvedName === '' ? fallback : resolvedName, rawURL }
  if (resolved) entry.resolvedURL = resolved
  return entry
}

function parseMapEntries(
  map: JsonObject,
  baseURL: string | undefined,
  warnings: string[]
): RepoReference[] {
  const result: RepoReference[] = []
  for (const key of Object.keys(map).sort()) {
    const value = map[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed === '') continue
      result.push(makeEntry(key, trimmed, baseURL))
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const merged: JsonObject = { ...value }
      if (!('name' in merged) && !('Name' in merged)) {
        merged.name = key
      }
      const entry = parseEntryObject(merged, result.length, baseURL, warnings)
      if (entry) result.push(entry)
    }
  }
  return result
}

function parseEntries(array: JsonValue[], baseURL: string | undefined, warnings: string[]): RepoReference[] {
  const result: RepoReference[] = []
  array.forEach((value, index) => {
    if (typeof value === 'string') {
      const entry = parseStringEntry(value, index, baseURL)
      if (entry) result.push(entry)
      else warnings.push(`已忽略第 ${index + 1} 个空仓库地址`)
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const entry = parseEntryObject(value as JsonObject, index, baseURL, warnings)
      if (entry) result.push(entry)
    } else {
      warnings.push(`已忽略第 ${index + 1} 个不是字符串或对象的仓库条目`)
    }
  })
  return result
}

function looksLikeRepoURL(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase()
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('/')
  )
}

function parseDirectoryObject(root: JsonObject, baseURL?: string): RepoDirectory | undefined {
  const warnings: string[] = []
  const directoryName = getNonEmptyString(root, 'name') ?? getNonEmptyString(root, 'title')

  let foundContainer = false
  let collected: RepoReference[] = []
  for (const key of Object.keys(root).sort()) {
    const normalizedKey = normalizeKey(key)
    if (!CONTAINER_ALIASES.has(normalizedKey)) continue
    const value = root[key]
    foundContainer = true
    if (Array.isArray(value)) {
      collected = collected.concat(parseEntries(value, baseURL, warnings))
    } else if (typeof value === 'string') {
      const entry = parseStringEntry(value, 0, baseURL)
      if (entry) collected.push(entry)
    } else if (value !== null && typeof value === 'object') {
      collected = collected.concat(parseMapEntries(value as JsonObject, baseURL, warnings))
    } else {
      warnings.push(`已忽略无法解析的仓库列表字段 ${key}`)
    }
  }

  if (foundContainer) {
    if (collected.length === 0) warnings.push('多仓配置中没有可用的仓库条目')
    const directory: RepoDirectory = { entries: collected, warnings }
    if (directoryName !== undefined) directory.name = directoryName
    return directory
  }

  const entries = Object.entries(root)
  if (
    entries.length > 0 &&
    entries.every(([, value]) => typeof value === 'string' && looksLikeRepoURL(value))
  ) {
    const mapEntries = parseMapEntries(root, baseURL, warnings)
    if (mapEntries.length > 0) {
      const directory: RepoDirectory = { entries: mapEntries, warnings }
      if (directoryName !== undefined) directory.name = directoryName
      return directory
    }
  }
  return undefined
}

export function parseConfigDocumentJSON(json: JsonValue, baseURL?: string): ConfigDocument {
  if (Array.isArray(json)) {
    const warnings: string[] = []
    const entries = parseEntries(json, baseURL, warnings)
    if (json.length === 0) throw new TVBoxConfigError('invalidRoot')
    if (entries.length === 0 && warnings.length === 0) throw new TVBoxConfigError('invalidRoot')
    return { kind: 'directory', directory: { entries, warnings } }
  }
  const root = asObject(json)
  if (!root) throw new TVBoxConfigError('invalidRoot')

  if ('sites' in root) {
    const sitesArray = asArray(root.sites)
    if (!sitesArray) throw new TVBoxConfigError('invalidSites')
    if (sitesArray.length > 0) {
      return { kind: 'config', config: parseTVBoxConfigJSON(json) }
    }
    const directory = parseDirectoryObject(root, baseURL)
    if (directory) return { kind: 'directory', directory }
    return { kind: 'config', config: parseTVBoxConfigJSON(json) }
  }

  const directory = parseDirectoryObject(root, baseURL)
  if (directory) return { kind: 'directory', directory }

  for (const wrapperKey of ['data', 'result', 'payload']) {
    const wrapper = asObject(root[wrapperKey])
    if (!wrapper) continue
    const wrapped = parseDirectoryObject(wrapper, baseURL)
    if (wrapped) {
      if (wrapped.name === undefined) {
        const name = getNonEmptyString(root, 'name')
        if (name !== undefined) wrapped.name = name
      }
      return { kind: 'directory', directory: wrapped }
    }
  }
  throw new TVBoxConfigError('missingSites')
}

export function parseConfigDocumentText(jsonString: string, baseURL?: string): ConfigDocument {
  return parseConfigDocumentJSON(parseConfigJSONValue(normalizeConfigText(jsonString)), baseURL)
}

/**
 * Synchronous parsing of config bytes. "2423" encoded configs need the
 * asynchronous decryption in decodeConfigDocumentBytes(), which every network
 * loader uses, so they are reported here instead of being parsed as plain JSON.
 */
export function parseConfigDocumentBytes(bytes: Uint8Array, baseURL?: string): ConfigDocument {
  if (hasEncryptedConfigMarker(bytes)) {
    throw new TVBoxConfigError('encryptedConfig', '2423 加密配置需要通过异步解码路径加载（decodeConfigDocumentBytes）')
  }
  return parseConfigDocumentText(decodeConfigTextFromBytes(bytes), baseURL)
}

/** Canonical entry point for content-driven TVBox config/directory parsing. */
export const ConfigDocumentParser = {
  parseBytes: parseConfigDocumentBytes,
  parseString: parseConfigDocumentText,
  parseJSON: parseConfigDocumentJSON
}

// Backward-compatible names for callers that predate the unified document API.
export const parseMultiRepoJSON = parseConfigDocumentJSON
export const parseMultiRepoString = parseConfigDocumentText
export const MultiRepoConfigParser = ConfigDocumentParser

export interface MultiRepoLoadOptions {
  maxDepth: number
  timeoutMs: number
  allowFileURLs: boolean
  /**
   * Optional local file reader injected by a host (e.g. Electron main).
   * Shared Core stays filesystem-free; callers own size/path safety checks.
   */
  readFileURL?: (url: URL) => Promise<Uint8Array>
}

export const DEFAULT_MULTI_REPO_OPTIONS: MultiRepoLoadOptions = {
  maxDepth: 3,
  timeoutMs: 20_000,
  allowFileURLs: false
}

export type LoadedRepoContent =
  | { kind: 'config'; config: TVBoxConfig }
  | { kind: 'directory'; directory: RepoDirectory }
  | { kind: 'failed'; message: string }

export interface LoadedRepoNode {
  name: string
  urlString?: string
  depth: number
  rawContent?: string
  content: LoadedRepoContent
  children: LoadedRepoNode[]
}

function normalizedURLString(urlString: string): string | undefined {
  try {
    const url = new URL(urlString)
    url.hash = ''
    url.protocol = url.protocol.toLowerCase()
    url.hostname = url.hostname.toLowerCase()
    return url.toString()
  } catch {
    return undefined
  }
}

function responseBaseURL(requestedURL: string, finalUrl?: string): string {
  if (!finalUrl) return requestedURL
  try {
    const url = new URL(finalUrl)
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname) return url.toString()
  } catch {
    // An injected transport returned an invalid final URL; retain the request.
  }
  return requestedURL
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

export class MultiRepoLoader {
  readonly httpClient: HttpClient
  readonly options: MultiRepoLoadOptions

  constructor(httpClient: HttpClient = createFetchHttpClient(), options: Partial<MultiRepoLoadOptions> = {}) {
    this.httpClient = httpClient
    this.options = { ...DEFAULT_MULTI_REPO_OPTIONS, ...options }
  }

  async loadChildren(
    directory: RepoDirectory,
    baseURL?: string,
    ancestorURLs: Set<string> = new Set(),
    startDepth = 1
  ): Promise<LoadedRepoNode[]> {
    const ancestors = new Set(ancestorURLs)
    if (baseURL) {
      const normalized = normalizedURLString(baseURL)
      if (normalized) ancestors.add(normalized)
    }
    const session = new LoaderSession(this, ancestors)
    return session.loadChildren(directory, baseURL, startDepth)
  }

  async loadNode(
    url: string,
    name?: string,
    depth = 1,
    ancestorURLs: Set<string> = new Set()
  ): Promise<LoadedRepoNode> {
    const session = new LoaderSession(this, new Set(ancestorURLs))
    let normalizedURL = url
    let fallback = name
    if (!fallback) {
      try {
        const parsed = new URL(url)
        normalizedURL = parsed.toString()
        fallback = parsed.host || urlLastPathComponent(url) || url
      } catch {
        fallback = url
      }
    } else {
      try {
        normalizedURL = new URL(url).toString()
      } catch {
        // loadEntry reports the original invalid address with a stable name.
      }
    }
    return session.loadEntry(
      { name: fallback, rawURL: normalizedURL, resolvedURL: normalizedURL },
      url,
      depth
    )
  }

  async fetchDocument(urlString: string): Promise<{ rawContent: string; document: ConfigDocument }> {
    let url: URL
    try {
      url = new URL(urlString)
    } catch {
      throw new MultiRepoConfigError('invalidURL', urlString)
    }
    const scheme = url.protocol.replace(/:$/, '').toLowerCase()
    if (scheme !== 'http' && scheme !== 'https') {
      throw new MultiRepoConfigError('unsupportedScheme', scheme === '' ? '（空）' : scheme)
    }
    if (!url.hostname) throw new MultiRepoConfigError('invalidURL', url.toString())
    const request = buildHttpRequest(url.toString(), Math.max(this.options.timeoutMs, 25_000))
    const response = await this.httpClient.send(request)
    if (response.status < 200 || response.status >= 300) {
      throw new MultiRepoConfigError('httpStatus', response.status)
    }
    if (response.body.length === 0) throw new MultiRepoConfigError('missingContent')
    const raw = await decodeConfigDocumentBytes(response.body)
    const finalURL = responseBaseURL(url.toString(), response.finalUrl)
    const document = parseConfigDocumentText(raw, finalURL)
    return { rawContent: raw, document }
  }
}

class LoaderSession {
  private readonly loader: MultiRepoLoader
  private ancestors: Set<string>
  private readonly seen = new Set<string>()

  constructor(loader: MultiRepoLoader, ancestors: Set<string>) {
    this.loader = loader
    this.ancestors = ancestors
  }

  async loadChildren(directory: RepoDirectory, baseURL: string | undefined, depth: number): Promise<LoadedRepoNode[]> {
    const nodes: LoadedRepoNode[] = []
    for (const entry of directory.entries) {
      nodes.push(await this.loadEntry(entry, baseURL, depth))
    }
    return nodes
  }

  private failedNode(name: string, url: string | undefined, depth: number, message: string): LoadedRepoNode {
    const node: LoadedRepoNode = {
      name,
      depth,
      content: { kind: 'failed', message },
      children: []
    }
    if (url !== undefined) node.urlString = url
    return node
  }

  async loadEntry(entry: RepoReference, baseURL: string | undefined, depth: number): Promise<LoadedRepoNode> {
    const displayName =
      entry.name.trim() !== '' ? entry.name : (entry.resolvedURL ? urlHost(entry.resolvedURL) ?? entry.rawURL : entry.rawURL)

    if (!entry.resolvedURL) {
      const message = entry.rawURL === '' ? '仓库地址为空' : formatMultiRepoError('invalidURL', entry.rawURL)
      return this.failedNode(displayName, entry.rawURL === '' ? undefined : entry.rawURL, depth, message)
    }
    const url = entry.resolvedURL
    const normalized = normalizedURLString(url)
    if (!normalized) {
      return this.failedNode(displayName, url, depth, formatMultiRepoError('invalidURL', url))
    }

    for (const ancestor of this.ancestors) {
      if (ancestor === normalized) {
        return this.failedNode(
          displayName,
          url,
          depth,
          `检测到循环引用：${ancestor === normalized ? url : ancestor}`
        )
      }
    }
    if (this.seen.has(normalized)) {
      return this.failedNode(displayName, url, depth, `仓库重复引用，已跳过：${url}`)
    }
    if (depth > this.loader.options.maxDepth) {
      return this.failedNode(
        displayName,
        url,
        depth,
        `仓库嵌套超过最大深度（最多 ${this.loader.options.maxDepth} 层）：${url}`
      )
    }

    let parsedURL: URL
    try {
      parsedURL = new URL(url)
    } catch {
      return this.failedNode(displayName, url, depth, formatMultiRepoError('invalidURL', url))
    }
    const scheme = parsedURL.protocol.replace(/:$/, '').toLowerCase()
    if (scheme === 'file') {
      if (!this.loader.options.allowFileURLs) {
        return this.failedNode(displayName, url, depth, `远程多仓配置不支持本地 file:// 仓库地址：${url}`)
      }
      const readFileURL = this.loader.options.readFileURL
      if (!readFileURL) {
        return this.failedNode(displayName, url, depth, '当前共享 Core 未注入本地文件读取器，无法读取 file:// 仓库')
      }
      this.seen.add(normalized)
      try {
        const bytes = await readFileURL(parsedURL)
        if (bytes.length === 0) throw new MultiRepoConfigError('missingContent')
        const raw = await decodeConfigDocumentBytes(bytes)
        const document = parseConfigDocumentText(raw, url)
        return await this.buildLoadedNode(displayName, url, depth, normalized, raw, document)
      } catch (error) {
        return this.failedNode(displayName, url, depth, errorMessage(error))
      }
    }
    if (scheme !== 'http' && scheme !== 'https') {
      return this.failedNode(displayName, url, depth, formatMultiRepoError('unsupportedScheme', scheme === '' ? '（空）' : scheme))
    }
    if (!parsedURL.hostname) {
      return this.failedNode(displayName, url, depth, formatMultiRepoError('invalidURL', url))
    }

    this.seen.add(normalized)
    let responseURL = url
    try {
      const request = buildHttpRequest(url, this.loader.options.timeoutMs)
      const response = await this.loader.httpClient.send(request)
      if (response.status < 200 || response.status >= 300) {
        throw new MultiRepoConfigError('httpStatus', response.status)
      }
      if (response.body.length === 0) throw new MultiRepoConfigError('missingContent')
      responseURL = responseBaseURL(url, response.finalUrl)
      const finalNormalized = normalizedURLString(responseURL) ?? normalized
      this.seen.add(finalNormalized)
      const raw = await decodeConfigDocumentBytes(response.body)
      const document = parseConfigDocumentText(raw, responseURL)
      return await this.buildLoadedNode(displayName, responseURL, depth, finalNormalized, raw, document)
    } catch (error) {
      return this.failedNode(displayName, responseURL, depth, errorMessage(error))
    }
  }

  private async buildLoadedNode(
    displayName: string,
    url: string,
    depth: number,
    normalized: string,
    raw: string,
    document: ConfigDocument
  ): Promise<LoadedRepoNode> {
    if (document.kind === 'config') {
      const resolvedName = this.resolvedNodeName(displayName, document.config.name, url)
      return {
        name: resolvedName,
        urlString: url,
        depth,
        rawContent: raw,
        content: { kind: 'config', config: document.config },
        children: []
      }
    }
    const directory = document.directory
    const resolvedName = this.resolvedNodeName(displayName, directory.name, url)
    const nextAncestors = new Set(this.ancestors)
    nextAncestors.add(normalized)
    const savedAncestors = this.ancestors
    this.ancestors = nextAncestors
    let children: LoadedRepoNode[]
    try {
      children = await this.loadChildren(directory, url, depth + 1)
    } finally {
      this.ancestors = savedAncestors
    }
    return {
      name: resolvedName,
      urlString: url,
      depth,
      rawContent: raw,
      content: { kind: 'directory', directory },
      children
    }
  }

  private resolvedNodeName(preferred: string, fallback: string | undefined, url: string): string {
    const preferredTrimmed = preferred.trim()
    const host = urlHost(url)
    if (preferredTrimmed !== '' && preferredTrimmed !== host && preferredTrimmed !== url) {
      return preferredTrimmed
    }
    if (fallback && fallback.trim() !== '') return fallback.trim()
    return preferredTrimmed === '' ? url : preferredTrimmed
  }
}
