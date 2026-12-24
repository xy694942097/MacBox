/**
 * Item 109/120 scoped search domain.
 *
 * User-facing terminology: one configuration URL is one configuration (配置), and
 * each TVBox sites[] entry below it is a source (源). The legacy type names
 * SearchSourceInput/SearchRepositoryInput are retained to limit the diff:
 * SearchSourceInput describes a configuration and SearchRepositoryInput a source.
 * Selections contain source IDs and are always constrained to one configuration.
 */

import type { CatalogPage, CatalogResourceSummary } from './catalog'
import type { SearchScopeMode, SiteSelectionMode } from './sourceLibrary'

export const SCOPED_SEARCH_CONCURRENCY = 4
export const SCOPED_SEARCH_REPOSITORY_TIMEOUT_MS = 12_000
export const SCOPED_SEARCH_MAX_ITEMS = 200

export interface SearchSourceInput {
  id: string
  name: string
  /** Whole-configuration alias supplied by ConfigView when available. */
  alias?: string
  parentId?: string
}

export interface SearchRepositoryInput {
  id: string
  configId: string
  name: string
  /** Includes both adapter support and any required Spider authorization. */
  searchAvailable: boolean
}

export interface ScopedSearchTarget {
  /** Legacy field names: source* identifies the warehouse; repository* identifies its source. */
  sourceId: string
  sourceName: string
  repositoryId: string
  repositoryName: string
}

export interface ScopedSearchVideo extends CatalogResourceSummary {
  searchKey: string
  sourceId: string
  sourceName: string
  repositoryId: string
  repositoryName: string
}

export interface ScopedSearchFailure {
  sourceId: string
  repositoryId: string
  repositoryName: string
  message: string
}

export interface ScopedSearchResult extends CatalogPage<ScopedSearchVideo> {
  failures: ScopedSearchFailure[]
  searchedRepositoryCount: number
}

export function sourceDisplayName(source: Pick<SearchSourceInput, 'name' | 'alias'>): string {
  return source.alias?.trim() || source.name
}

export function sourceIdForRepository(
  configId: string,
  sources: SearchSourceInput[]
): string | undefined {
  const byId = new Map(sources.map((source) => [source.id, source]))
  const visited = new Set<string>()
  let current = byId.get(configId)
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    if (!current.parentId || !byId.has(current.parentId)) return current.id
    current = byId.get(current.parentId)
  }
  return undefined
}

/** Eligible sources in the current warehouse only. */
export function buildSearchSources(
  currentRepositoryConfigId: string | undefined,
  sources: SearchSourceInput[],
  repositories: SearchRepositoryInput[]
): SearchRepositoryInput[] {
  const currentWarehouseId = currentRepositoryConfigId
    ? sourceIdForRepository(currentRepositoryConfigId, sources)
    : undefined
  if (!currentWarehouseId) return []
  return repositories.filter(
    (repository) =>
      repository.searchAvailable &&
      sourceIdForRepository(repository.configId, sources) === currentWarehouseId
  )
}

export interface EffectiveSearchScopeOptions {
  mode: SearchScopeMode
  selectedSiteId?: string
  siteSelectionMode: SiteSelectionMode
}

/**
 * Valid selected source IDs in the current warehouse. The optional UI policy
 * distinguishes following the sidebar from an explicit custom empty selection.
 * Legacy callers retain the original default-all behavior.
 */
export function effectiveSearchSourceIds(
  persistedIds: string[],
  currentRepositoryConfigId: string | undefined,
  sources: SearchSourceInput[],
  repositories: SearchRepositoryInput[],
  options?: EffectiveSearchScopeOptions
): string[] {
  const available = buildSearchSources(currentRepositoryConfigId, sources, repositories)
  const availableIds = new Set(available.map((repository) => repository.id))
  if (options?.mode === 'follow') {
    if (options.siteSelectionMode === 'all') return available.map((repository) => repository.id)
    return options.selectedSiteId && availableIds.has(options.selectedSiteId) ? [options.selectedSiteId] : []
  }
  const selected = [...new Set(persistedIds)].filter((id) => availableIds.has(id))
  if (options?.mode === 'custom') return selected
  return selected.length > 0 ? selected : available.map((repository) => repository.id)
}

/** Builds targets only when both the selected source and current warehouse match. */
export function buildScopedSearchTargets(
  sourceIds: string[],
  currentRepositoryConfigId: string | undefined,
  sources: SearchSourceInput[],
  repositories: SearchRepositoryInput[]
): ScopedSearchTarget[] {
  const currentWarehouseId = currentRepositoryConfigId
    ? sourceIdForRepository(currentRepositoryConfigId, sources)
    : undefined
  if (!currentWarehouseId) return []
  const requested = new Set(sourceIds)
  const sourceMap = new Map(sources.map((source) => [source.id, source]))
  const result: ScopedSearchTarget[] = []
  for (const repository of repositories) {
    if (!repository.searchAvailable || !requested.has(repository.id)) continue
    const sourceId = sourceIdForRepository(repository.configId, sources)
    if (!sourceId || sourceId !== currentWarehouseId) continue
    const source = sourceMap.get(sourceId)
    if (!source) continue
    result.push({
      sourceId,
      sourceName: sourceDisplayName(source),
      repositoryId: repository.id,
      repositoryName: repository.name
    })
  }
  return result
}

function abortError(): Error {
  const error = new Error('搜索已取消')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError()
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

/**
 * Runs one request per eligible repository with bounded concurrency. A failed
 * repository contributes a compact failure, while parent cancellation aborts
 * the whole batch and is deliberately not converted into a partial failure.
 */
export async function aggregateScopedSearch(options: {
  targets: ScopedSearchTarget[]
  keyword: string
  page: number
  signal: AbortSignal
  search: (target: ScopedSearchTarget, signal: AbortSignal) => Promise<CatalogPage>
  concurrency?: number
  repositoryTimeoutMs?: number
}): Promise<ScopedSearchResult> {
  const {
    targets,
    page,
    signal,
    search,
    concurrency = SCOPED_SEARCH_CONCURRENCY,
    repositoryTimeoutMs = SCOPED_SEARCH_REPOSITORY_TIMEOUT_MS
  } = options
  const pages: Array<CatalogPage | undefined> = Array.from({ length: targets.length })
  const failures: ScopedSearchFailure[] = []
  let cursor = 0

  const worker = async () => {
    while (true) {
      throwIfAborted(signal)
      const index = cursor
      cursor += 1
      if (index >= targets.length) return
      const target = targets[index]
      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      let abort = (): void => undefined
      const cancellation = new Promise<never>((_resolve, reject) => {
        abort = () => {
          controller.abort()
          reject(abortError())
        }
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error('搜索超时'))
        }, repositoryTimeoutMs)
      })
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
      try {
        const value = await Promise.race([search(target, controller.signal), cancellation])
        throwIfAborted(signal)
        if (controller.signal.aborted) throw new Error('搜索超时')
        pages[index] = value
      } catch (error) {
        throwIfAborted(signal)
        failures.push({
          sourceId: target.sourceId,
          repositoryId: target.repositoryId,
          repositoryName: target.repositoryName,
          message: controller.signal.aborted ? '搜索超时' : errorMessage(error)
        })
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, targets.length)) }, () => worker())
  )
  throwIfAborted(signal)

  const items: ScopedSearchVideo[] = []
  const seen = new Set<string>()
  let pageCount = 1
  let total = 0
  let sawTotal = false
  for (const [index, result] of pages.entries()) {
    if (!result) continue
    const target = targets[index]
    pageCount = Math.max(pageCount, result.pageCount)
    if (result.total !== undefined) {
      total += result.total
      sawTotal = true
    }
    for (const summary of result.items) {
      const searchKey = JSON.stringify([target.sourceId, target.repositoryId, summary.id])
      if (seen.has(searchKey)) continue
      seen.add(searchKey)
      items.push({ ...summary, searchKey, ...target })
      if (items.length >= SCOPED_SEARCH_MAX_ITEMS) break
    }
    if (items.length >= SCOPED_SEARCH_MAX_ITEMS) break
  }
  return {
    items,
    page,
    pageCount,
    ...(sawTotal ? { total } : {}),
    failures: failures.sort((lhs, rhs) => lhs.repositoryName.localeCompare(rhs.repositoryName, 'zh-CN')),
    searchedRepositoryCount: targets.length
  }
}
