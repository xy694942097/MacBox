import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { deriveSourceCapabilities } from '../src/core/sourceCapabilities'
import { BrowseView } from '../src/renderer/src/components/BrowseView'
import type { SiteView } from '../src/shared/ipc'

const source = {
  searchable: true,
  quickSearch: false,
  filterable: false,
  compatibility: { kind: 'woggCloud', baseURL: 'https://wogg.example.test/' } as const
}
const site: SiteView = {
  id: 'wogg',
  configId: 'preset',
  configName: '预置仓',
  key: 'wogg',
  name: '玩偶哥哥',
  api: source.compatibility.baseURL,
  ...source,
  capabilities: deriveSourceCapabilities(source),
  runtimeSupport: { supported: true }
}

describe('BrowseView Wogg discovery', () => {
  it('renders homepage cards, source categories and pagination instead of a search-only banner', () => {
    const markup = renderToStaticMarkup(createElement(BrowseView, {
      site,
      categories: [{ id: '1', name: '玩偶电影' }, { id: '2', name: '玩偶剧集' }],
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
      page: {
        items: [{ id: '136397', name: '古乐风华录', typeName: '玩偶剧集' }],
        page: 1,
        pageCount: 2
      },
      keyword: '',
      loading: false,
      onRetryList: () => undefined,
      onOpenDetail: () => undefined,
      onPageChange: () => undefined,
      onSetSpiderEnabled: () => undefined
    }))

    expect(markup).toContain('data-testid="browse-view"')
    expect(markup).toContain('data-testid="category-all"')
    expect(markup).toContain('data-testid="category-2"')
    expect(markup).toContain('古乐风华录')
    expect(markup).toContain('第 1 / 2 页')
    expect(markup).toContain('下一页')
    expect(markup).not.toContain('data-testid="wogg-banner"')
    expect(markup).not.toContain('在上方搜索影片')
  })
})
