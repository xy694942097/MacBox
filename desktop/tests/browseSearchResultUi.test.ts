import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { deriveSourceCapabilities, deriveSourceRuntimeSupport } from '../src/core/sourceCapabilities'
import type { ScopedSearchResult } from '../src/core/scopedSearch'
import { BrowseView } from '../src/renderer/src/components/BrowseView'
import type { SiteView } from '../src/shared/ipc'

const source = {
  searchable: true,
  quickSearch: false,
  filterable: false,
  compatibility: { kind: 'appleCMSJSON', baseURL: 'https://cms.example.com/api/' } as const
}
const site: SiteView = {
  id: 'site-a',
  configId: 'config-a',
  configName: '配置',
  key: 'site-a',
  name: '当前源',
  api: source.compatibility.baseURL,
  ...source,
  capabilities: deriveSourceCapabilities(source),
  runtimeSupport: deriveSourceRuntimeSupport(source, 'darwin')
}

function result(partial: boolean): ScopedSearchResult {
  return {
    items: partial ? [{
      id: 'video-1',
      name: '影片一',
      searchKey: 'repo-b::video-1',
      sourceId: 'config-a',
      sourceName: '配置别名',
      repositoryId: 'repo-b',
      repositoryName: '结果来源'
    }] : [],
    page: 1,
    pageCount: 1,
    failures: [{
      sourceId: 'config-a',
      repositoryId: 'repo-a',
      repositoryName: '失败来源',
      message: 'HTTP 503'
    }],
    searchedRepositoryCount: partial ? 2 : 1
  }
}

function render(page: ScopedSearchResult, error?: string): string {
  return renderToStaticMarkup(createElement(BrowseView, {
    site,
    categories: [],
      categoriesError: undefined,
      categoriesSupported: true,
      onRetryCategories: () => undefined,
      homeListUnavailable: false,
      latestSupported: true,
      canSearchCurrentSite: true,
      searchHistory: [],
      onFocusSearch: () => undefined,
      onSearch: () => undefined,
    selectedCategoryId: '',
    categoryFilterUnsupported: false,
    onSelectCategory: () => undefined,
    page,
    keyword: '影片',
    loading: false,
    error,
    onRetryList: () => undefined,
    onOpenDetail: () => undefined,
    onPageChange: () => undefined,
    onSetSpiderEnabled: () => undefined
  }))
}

describe('BrowseView scoped search results', () => {
  it('derives a partial failure warning from the displayed result and keeps card provenance', () => {
    const markup = render(result(true))

    expect(markup).toContain('data-testid="search-partial-warning"')
    expect(markup).toContain('1 / 2 个源搜索失败，已显示其他源的结果。')
    expect(markup).toContain('data-testid="video-card"')
    expect(markup).toContain('data-repository-id="repo-b"')
    expect(markup).toContain('配置别名')
    expect(markup).toContain('结果来源')
  })

  it('shows the total failure error without a contradictory partial warning', () => {
    const markup = render(result(false), '全部 1 个源搜索失败，请稍后重试或调整搜索范围。')

    expect(markup).toContain('全部 1 个源搜索失败')
    expect(markup).not.toContain('data-testid="search-partial-warning"')
  })
})
