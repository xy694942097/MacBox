import rawMatrixJson from './sourceTestMatrix.json'
import type { SiteCompatibility, TVBoxSite } from './tvbox'

const rawMatrix = rawMatrixJson as SourceTestMatrixFile

export type SourceTestFormat = 'mp4' | 'm3u8' | 'flv' | 'httpOther'
export type SourceTestContent = 'vod' | 'live' | 'public-preview'

export interface SourceTestDefinition {
  id: string
  sourceKey: string
  kind: SiteCompatibility['kind']
  selection: {
    origin: 'browse' | 'search'
    keywords: string[]
    titleIncludes?: string
  }
  search: 'required' | 'allow-empty' | 'skip'
  expectedFormats: SourceTestFormat[]
  content: SourceTestContent
  requiresSpiderAuthorization: boolean
}

export interface SourceTestMatrixFile {
  schemaVersion: 1
  entries: SourceTestDefinition[]
}

export interface SourceTestResultLike {
  executed: boolean
  isolatedAuditAuthorization: boolean
  runtime?: {
    kind: string
    kindMatchesInput: boolean
    spiderEnabled?: boolean
  }
  stages: Record<string, { status?: string } | undefined>
  playback?: {
    actual?: {
      formatKind?: string
      isLive?: boolean
      officialPreview?: boolean
    }
  }
}

const FORMATS = new Set<SourceTestFormat>(['mp4', 'm3u8', 'flv', 'httpOther'])
const SPIDERS = new Set<SiteCompatibility['kind']>(['jsSpider', 'androidSpider', 'pythonSpider'])

/** Validate the manifest against the actual preset so a renamed source cannot silently stop being tested. */
export function getSourceTestMatrix(sites: TVBoxSite[]): SourceTestDefinition[] {
  if (rawMatrix.schemaVersion !== 1 || !Array.isArray(rawMatrix.entries)) {
    throw new Error('内置源测试集 schemaVersion 必须为 1，且 entries 必须是数组')
  }
  const byKey = new Map(sites.map((site) => [site.key, site]))
  const ids = new Set<string>()
  const keys = new Set<string>()
  for (const entry of rawMatrix.entries) {
    if (!entry.id || ids.has(entry.id)) throw new Error(`测试 ID 缺失或重复：${entry.id}`)
    if (!entry.sourceKey || keys.has(entry.sourceKey)) throw new Error(`测试源 key 缺失或重复：${entry.sourceKey}`)
    ids.add(entry.id)
    keys.add(entry.sourceKey)
    const site = byKey.get(entry.sourceKey)
    if (!site) throw new Error(`测试 ${entry.id} 引用了不存在的内置源 ${entry.sourceKey}`)
    if (site.compatibility.kind !== entry.kind) {
      throw new Error(`测试 ${entry.id} 声明 ${entry.kind}，实际源类型为 ${site.compatibility.kind}`)
    }
    if (!['browse', 'search'].includes(entry.selection?.origin)) throw new Error(`测试 ${entry.id} 的资源选择方式无效`)
    if (!Array.isArray(entry.selection.keywords) || entry.selection.keywords.some((keyword) => typeof keyword !== 'string' || keyword.trim() === '')) {
      throw new Error(`测试 ${entry.id} 的搜索词必须是非空字符串数组`)
    }
    if (entry.selection.origin === 'search' && entry.selection.keywords.length === 0) {
      throw new Error(`测试 ${entry.id} 从搜索结果选片，至少需要一个搜索词`)
    }
    if (entry.search === 'skip' && entry.selection.origin === 'search') {
      throw new Error(`测试 ${entry.id} 不能跳过搜索又从搜索结果选片`)
    }
    if (!['required', 'allow-empty', 'skip'].includes(entry.search)) throw new Error(`测试 ${entry.id} 的搜索预期无效`)
    if (!Array.isArray(entry.expectedFormats) || entry.expectedFormats.length === 0 || entry.expectedFormats.some((format) => !FORMATS.has(format))) {
      throw new Error(`测试 ${entry.id} 必须声明有效的预期媒体格式`)
    }
    if (!['vod', 'live', 'public-preview'].includes(entry.content)) throw new Error(`测试 ${entry.id} 的内容类型无效`)
    if (entry.requiresSpiderAuthorization !== SPIDERS.has(entry.kind)) {
      throw new Error(`测试 ${entry.id} 的 Spider 隔离授权标记与源类型不一致`)
    }
  }
  if (keys.size !== sites.length) throw new Error(`测试集必须每个内置源恰好覆盖一次：${keys.size}/${sites.length}`)
  return rawMatrix.entries
}

/** A skipped operation, a resolved URL, or a different media format is not a passing playback test. */
export function sourceTestFailures(definition: SourceTestDefinition, result: SourceTestResultLike): string[] {
  const failures: string[] = []
  const stage = (name: string) => result.stages[name]?.status
  if (!result.executed) failures.push('source-not-executed')
  if (!result.runtime?.kindMatchesInput || result.runtime.kind !== definition.kind) failures.push('source-kind-mismatch')
  if (definition.requiresSpiderAuthorization && (!result.isolatedAuditAuthorization || result.runtime?.spiderEnabled !== true)) {
    failures.push('isolated-spider-not-authorized')
  }
  if (stage('categories') !== 'ok') failures.push('categories-not-ok')
  if (stage('browse') !== 'ok') failures.push('browse-not-ok')
  const searchStatus = stage('search')
  if (definition.search === 'required' && searchStatus !== 'ok') failures.push('search-not-ok')
  if (definition.search === 'allow-empty' && searchStatus !== 'ok' && searchStatus !== 'empty') failures.push('search-not-attempted')
  if (definition.search === 'skip' && searchStatus !== 'skipped') failures.push('search-not-skipped')
  if (stage('detail') !== 'ok') failures.push('detail-not-ok')
  if (stage('playbackResolve') !== 'ok' && stage('playbackResolve') !== 'direct-ready') failures.push('playback-not-resolved')
  if (stage('playbackStart') !== 'started') failures.push('playback-not-started')
  const actual = result.playback?.actual
  if (!actual?.formatKind || !definition.expectedFormats.includes(actual.formatKind as SourceTestFormat)) {
    failures.push('media-format-mismatch')
  }
  if (definition.content === 'live' && actual?.isLive !== true) failures.push('not-live-playback')
  if (definition.content === 'public-preview' && actual?.officialPreview !== true) failures.push('not-official-public-preview')
  if (definition.content === 'vod' && (actual?.isLive === true || actual?.officialPreview === true)) failures.push('not-vod-playback')
  return failures
}
