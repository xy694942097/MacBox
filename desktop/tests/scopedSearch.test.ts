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
  { id: 'source-a', name: '配置甲', alias: '我的甲源' },
  { id: 'source-a-child', name: '子配置', parentId: 'source-a' },
  { id: 'source-b', name: '配置乙' }
]

const repositories: SearchRepositoryInput[] = [
  { id: 'repo-a1', configId: 'source-a', name: '甲一仓', searchable: true, isSupported: true },
  { id: 'repo-a2', configId: 'source-a-child', name: '甲二仓', searchable: true, isSupported: true },
  { id: 'repo-a-off', configId: 'source-a', name: '不可搜索仓', searchable: false, isSupported: true },
  { id: 'repo-a-unsupported', configId: 'source-a', name: '不支持仓', searchable: true, isSupported: false },
  { id: 'repo-b1', configId: 'source-b', name: '乙一仓', searchable: true, isSupported: true }
]

function targets(ids: string[]): ScopedSearchTarget[] {
  return buildScopedSearchTargets(ids, sources, repositories)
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

describe('source-scoped search selection', () => {
  it('uses original repository names and whole-source aliases, with default current source', () => {
    expect(sourceIdForRepository('source-a-child', sources)).toBe('source-a')
    expect(sourceDisplayName(sources[0])).toBe('我的甲源')
    expect(buildSearchSources(sources, repositories).map((source) => [source.id, source.repositoryCount])).toEqual([
      ['source-a', 2],
      ['source-b', 1]
    ])
    expect(effectiveSearchSourceIds([], 'source-a-child', sources, repositories)).toEqual(['source-a'])
  })

  it('supports one or multiple explicitly selected sources and filters ineligible repositories', () => {
    expect(effectiveSearchSourceIds(['source-b'], 'source-a-child', sources, repositories)).toEqual(['source-b'])
    expect(effectiveSearchSourceIds(['source-a', 'source-b'], 'source-a-child', sources, repositories)).toEqual([
      'source-a',
      'source-b'
    ])
    expect(targets(['source-a']).map((target) => target.repositoryId)).toEqual(['repo-a1', 'repo-a2'])
    expect(targets(['source-a', 'source-b']).map((target) => target.repositoryId)).toEqual([
      'repo-a1',
      'repo-a2',
      'repo-b1'
    ])
    expect(effectiveSearchSourceIds(['deleted'], 'source-b', sources, repositories)).toEqual(['source-b'])
  })
})

describe('aggregate scoped search', () => {
  it('aggregates all repositories in one source and keeps cross-repository video IDs distinct', async () => {
    const selected = targets(['source-a', 'source-b'])
    const result = await aggregateScopedSearch({
      targets: selected,
      keyword: '相同 ID',
      page: 1,
      signal: new AbortController().signal,
      search: async (target) => page('shared-video-id', `${target.repositoryName}结果`)
    })
    expect(result.items).toHaveLength(3)
    expect(new Set(result.items.map((item) => item.searchKey)).size).toBe(3)
    expect(result.items.map((item) => item.repositoryId)).toEqual(['repo-a1', 'repo-a2', 'repo-b1'])
    expect(result.items.every((item) => item.sourceName && item.repositoryName)).toBe(true)
    expect(result.total).toBe(3)
  })

  it('keeps successful results when another repository fails or times out', async () => {
    const selected = targets(['source-a'])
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
      targets: targets(['source-b']),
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

  it('bounds concurrent repository requests to four', async () => {
    const many: ScopedSearchTarget[] = Array.from({ length: 12 }, (_, index) => ({
      sourceId: 'source-a',
      sourceName: '配置甲',
      repositoryId: `repo-${index}`,
      repositoryName: `仓 ${index}`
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
      targets: targets(['source-a']),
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
      targets: targets(['source-b']),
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
