import { describe, expect, it } from 'vitest'
import type { CMSPage } from '../src/core/cmsModels'
import {
  aggregateScopedSearch,
  buildScopedSearchTargets,
  buildSearchSources,
  effectiveSearchSourceIds,
  sourceDisplayName,
  sourceIdForRepository,
  type ScopedSearchTarget,
  type SearchRepositoryInput,
  type SearchSourceInput
} from '../src/core/scopedSearch'

const sources: SearchSourceInput[] = [
  { id: 'source-a', name: '配置甲', alias: '我的甲仓' },
  { id: 'source-a-child', name: '子配置', parentId: 'source-a' },
  { id: 'source-b', name: '配置乙' }
]

const repositories: SearchRepositoryInput[] = [
  { id: 'repo-a1', configId: 'source-a', name: '甲一源', searchable: true, isSupported: true },
  { id: 'repo-a2', configId: 'source-a-child', name: '甲二源', searchable: true, isSupported: true },
  { id: 'repo-a-off', configId: 'source-a', name: '不可搜索源', searchable: false, isSupported: true },
  { id: 'repo-a-unsupported', configId: 'source-a', name: '不支持源', searchable: true, isSupported: false },
  { id: 'repo-b1', configId: 'source-b', name: '乙一源', searchable: true, isSupported: true }
]

function targets(ids: string[], currentConfigId = 'source-a'): ScopedSearchTarget[] {
  return buildScopedSearchTargets(ids, currentConfigId, sources, repositories)
}

function page(id: string, name = id): CMSPage {
  return {
    items: [{ id, name }],
    page: 1,
    pageCount: 1,
    total: 1,
    limit: 20
  }
}

describe('warehouse-scoped source selection', () => {
  it('defaults to every eligible source in the current warehouse and retains whole-warehouse aliases', () => {
    expect(sourceIdForRepository('source-a-child', sources)).toBe('source-a')
    expect(sourceDisplayName(sources[0])).toBe('我的甲仓')
    expect(buildSearchSources('source-a-child', sources, repositories).map((source) => source.id)).toEqual([
      'repo-a1',
      'repo-a2'
    ])
    expect(effectiveSearchSourceIds([], 'source-a-child', sources, repositories)).toEqual(['repo-a1', 'repo-a2'])
  })

  it('supports one or multiple explicitly selected sources and filters ineligible sources', () => {
    expect(effectiveSearchSourceIds(['repo-a1'], 'source-a-child', sources, repositories)).toEqual(['repo-a1'])
    expect(effectiveSearchSourceIds(['repo-a1', 'repo-a2'], 'source-a-child', sources, repositories)).toEqual([
      'repo-a1',
      'repo-a2'
    ])
    expect(targets(['repo-a1']).map((target) => target.repositoryId)).toEqual(['repo-a1'])
    expect(targets(['repo-a1', 'repo-a2']).map((target) => target.repositoryId)).toEqual(['repo-a1', 'repo-a2'])
    expect(targets(['repo-a-off', 'repo-a-unsupported'])).toEqual([])
  })

  it('follows one sidebar source or all sources without turning a custom empty selection into all', () => {
    expect(effectiveSearchSourceIds([], 'source-a-child', sources, repositories, {
      mode: 'follow', selectedSiteId: 'repo-a1', siteSelectionMode: 'single'
    })).toEqual(['repo-a1'])
    expect(effectiveSearchSourceIds(['repo-a1'], 'source-a-child', sources, repositories, {
      mode: 'follow', selectedSiteId: 'repo-a1', siteSelectionMode: 'all'
    })).toEqual(['repo-a1', 'repo-a2'])
    expect(effectiveSearchSourceIds([], 'source-a-child', sources, repositories, {
      mode: 'custom', selectedSiteId: 'repo-a1', siteSelectionMode: 'single'
    })).toEqual([])
    expect(targets([])).toEqual([])
  })

  it('keeps a custom scope while the sidebar changes within one warehouse', () => {
    expect(effectiveSearchSourceIds(['repo-a2'], 'source-a-child', sources, repositories, {
      mode: 'custom', selectedSiteId: 'repo-a1', siteSelectionMode: 'single'
    })).toEqual(['repo-a2'])
    expect(effectiveSearchSourceIds(['repo-a2'], 'source-a-child', sources, repositories, {
      mode: 'custom', selectedSiteId: 'repo-a1', siteSelectionMode: 'all'
    })).toEqual(['repo-a2'])
  })

  it('drops stale selections after switching warehouses instead of carrying them into the new warehouse', () => {
    expect(effectiveSearchSourceIds(['repo-a1', 'repo-a2'], 'source-b', sources, repositories)).toEqual(['repo-b1'])
    expect(buildSearchSources('source-b', sources, repositories).map((source) => source.id)).toEqual(['repo-b1'])
    expect(targets(['repo-a1', 'repo-a2'], 'source-b')).toEqual([])
  })

  it('never builds a target for another warehouse, even when IDs are mixed or stale', () => {
    expect(targets(['repo-b1'])).toEqual([])
    expect(targets(['repo-a2', 'repo-b1']).map((target) => target.repositoryId)).toEqual(['repo-a2'])
    expect(effectiveSearchSourceIds(['deleted'], 'source-b', sources, repositories)).toEqual(['repo-b1'])
    expect(buildScopedSearchTargets(['repo-a1'], undefined, sources, repositories)).toEqual([])
  })
})

describe('aggregate scoped search', () => {
  it('aggregates all selected sources in one warehouse and keeps cross-source video IDs distinct', async () => {
    const selected = targets(['repo-a1', 'repo-a2'])
    const result = await aggregateScopedSearch({
      targets: selected,
      keyword: '相同 ID',
      page: 1,
      signal: new AbortController().signal,
      search: async (target) => page('shared-video-id', `${target.repositoryName}结果`)
    })
    expect(result.items).toHaveLength(2)
    expect(new Set(result.items.map((item) => item.searchKey)).size).toBe(2)
    expect(result.items.map((item) => item.repositoryId)).toEqual(['repo-a1', 'repo-a2'])
    expect(result.items.every((item) => item.sourceName === '我的甲仓' && item.repositoryName)).toBe(true)
    expect(result.total).toBe(2)
  })

  it('keeps successful results when another source fails or times out', async () => {
    const selected = targets(['repo-a1', 'repo-a2'])
    const result = await aggregateScopedSearch({
      targets: selected,
      keyword: '部分失败',
      page: 1,
      signal: new AbortController().signal,
      repositoryTimeoutMs: 15,
      search: async (target, _signal) => {
        if (target.repositoryId === 'repo-a1') return page('ok')
        return new Promise<CMSPage>(() => {
          // Deliberately ignore AbortSignal: the aggregate timeout must still settle.
        })
      }
    })
    expect(result.items.map((item) => item.id)).toEqual(['ok'])
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatchObject({ repositoryId: 'repo-a2', message: '搜索超时' })
    expect(result.searchedRepositoryCount).toBe(2)
  })

  it('reports total failure without inventing successful items', async () => {
    const result = await aggregateScopedSearch({
      targets: targets(['repo-b1'], 'source-b'),
      keyword: '失败',
      page: 1,
      signal: new AbortController().signal,
      search: async () => {
        throw new Error('HTTP 503')
      }
    })
    expect(result.items).toEqual([])
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0].message).toBe('HTTP 503')
  })

  it('bounds concurrent source requests to four', async () => {
    const many: ScopedSearchTarget[] = Array.from({ length: 12 }, (_, index) => ({
      sourceId: 'source-a',
      sourceName: '配置甲',
      repositoryId: `repo-${index}`,
      repositoryName: `源 ${index}`
    }))
    let active = 0
    let maximum = 0
    const result = await aggregateScopedSearch({
      targets: many,
      keyword: '并发',
      page: 1,
      signal: new AbortController().signal,
      search: async (target) => {
        active += 1
        maximum = Math.max(maximum, active)
        await new Promise((resolve) => setTimeout(resolve, 4))
        active -= 1
        return page(target.repositoryId)
      }
    })
    expect(maximum).toBe(4)
    expect(result.items).toHaveLength(12)
  })

  it('aborts the obsolete batch so its late result cannot replace the new search', async () => {
    const oldController = new AbortController()
    let observedVisibleKeyword = ''
    const oldSearch = aggregateScopedSearch({
      targets: targets(['repo-a1', 'repo-a2']),
      keyword: '旧关键词',
      page: 1,
      signal: oldController.signal,
      search: async (_target, _signal) =>
        new Promise<CMSPage>(() => {
          // Ignore cancellation to prove the batch itself also has an abort race.
        })
    }).then((result) => {
      observedVisibleKeyword = '旧关键词'
      return result
    })

    const newSearch = aggregateScopedSearch({
      targets: targets(['repo-b1'], 'source-b'),
      keyword: '新关键词',
      page: 1,
      signal: new AbortController().signal,
      search: async () => page('new-result')
    }).then((result) => {
      observedVisibleKeyword = '新关键词'
      return result
    })

    oldController.abort()
    await expect(oldSearch).rejects.toMatchObject({ name: 'AbortError' })
    await expect(newSearch).resolves.toMatchObject({ items: [{ id: 'new-result' }] })
    expect(observedVisibleKeyword).toBe('新关键词')
  })
})
