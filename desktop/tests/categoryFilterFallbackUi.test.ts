import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { deriveSourceCapabilities } from '../src/core/sourceCapabilities'
import { BrowseView } from '../src/renderer/src/components/BrowseView'
import type { SiteView } from '../src/shared/ipc'

const categories = [
  { id: '1', name: '电影' },
  { id: '2', name: '电视剧' }
]

function renderBrowse(
  categoryFilterUnsupported: boolean,
  kind: 'appleCMSJSON' | 'huyaLive' = 'appleCMSJSON'
): string {
  const source = {
    searchable: true,
    quickSearch: false,
    filterable: true,
    compatibility: { kind, baseURL: 'https://cms.example.com/api/' }
  }
  const site: SiteView = {
    id: 'site-a',
    configId: 'config-a',
    configName: '测试仓',
    key: 'site-a',
    name: '测试源',
    api: 'https://cms.example.com/api/',
    ...source,
    capabilities: deriveSourceCapabilities(source),
    runtimeSupport: { supported: true }
  }
  return renderToStaticMarkup(createElement(BrowseView, {
    site,
    categories,
      categoriesError: undefined,
      categoriesSupported: true,
      onRetryCategories: () => undefined,
      homeListUnavailable: false,
      latestSupported: true,
      canSearchCurrentSite: true,
      searchHistory: [],
      onFocusSearch: () => undefined,
      onSearch: () => undefined,
    selectedCategoryId: categoryFilterUnsupported ? '' : '1',
    categoryFilterUnsupported,
    onSelectCategory: () => undefined,
    page: null,
    keyword: '',
    loading: false,
    onRetryList: () => undefined,
    onOpenDetail: () => undefined,
    onPageChange: () => undefined,
    onSetSpiderEnabled: () => undefined
  }))
}

describe('BrowseView category filtering fallback', () => {
  it('keeps All, hides misleading categories and explains an unsupported source', () => {
    const markup = renderBrowse(true)

    expect(markup).toContain('data-testid="category-all"')
    expect(markup).toContain('data-testid="category-filter-unsupported"')
    expect(markup).toContain('该源接口不支持分类筛选，已显示全部最新内容')
    expect(markup).not.toContain('data-testid="category-1"')
    expect(markup).not.toContain('data-testid="category-2"')
    expect(markup).toContain('最新内容')
  })

  it.each(['appleCMSJSON', 'huyaLive'] as const)('preserves category tabs for a normal %s source', (kind) => {
    const markup = renderBrowse(false, kind)

    expect(markup).toContain('data-testid="category-all"')
    expect(markup).toContain('data-testid="category-1"')
    expect(markup).toContain('data-testid="category-2"')
    expect(markup).toContain('电影')
    expect(markup).toContain('电视剧')
    expect(markup).not.toContain('data-testid="category-filter-unsupported"')
  })
})
