import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CMSCategory } from '../src/core/cmsModels'
import { deriveSourceCapabilities, deriveSourceRuntimeSupport } from '../src/core/sourceCapabilities'
import type { ScopedSearchResult } from '../src/core/scopedSearch'
import { BrowseView, type BrowseViewProps } from '../src/renderer/src/components/BrowseView'
import type { SiteView } from '../src/shared/ipc'

function makeSite(kind: 'appleCMSJSON' | 'huyaLive' | 'jsSpider', searchable = true): SiteView {
  const compatibility = kind === 'jsSpider'
    ? { kind }
    : kind === 'huyaLive'
      ? { kind, baseURL: 'https://www.huya.com' }
      : { kind, baseURL: 'https://cms.example.com/api/' }
  const source = { searchable, quickSearch: false, filterable: false, compatibility }
  return {
    id: 'site-a',
    configId: 'config-a',
    configName: '测试仓',
    key: 'site-a',
    name: '测试源',
    api: 'https://cms.example.com/api/',
    ...source,
    compatibility: source.compatibility as SiteView['compatibility'],
    capabilities: deriveSourceCapabilities(source as never),
    runtimeSupport: deriveSourceRuntimeSupport(source, 'darwin'),
    ...(kind === 'jsSpider' ? { spiderEnabled: true } : {})
  }
}

const categories: CMSCategory[] = [{ id: '1', name: '电影' }, { id: '2', name: '电视剧' }]
const emptySearch: ScopedSearchResult = { items: [], page: 1, pageCount: 1, failures: [], searchedRepositoryCount: 1 }

function render(overrides: Partial<BrowseViewProps> & { kind?: 'appleCMSJSON' | 'huyaLive' | 'jsSpider'; searchable?: boolean } = {}): string {
  const { kind = 'appleCMSJSON', searchable = true, ...props } = overrides
  return renderToStaticMarkup(createElement(BrowseView, {
    site: makeSite(kind, searchable),
    categories,
    categoriesError: undefined,
    categoriesSupported: true,
    onRetryCategories: () => undefined,
    homeListUnavailable: false,
    latestSupported: true,
    canSearchCurrentSite: searchable,
    searchHistory: [],
    onFocusSearch: () => undefined,
    onSearch: () => undefined,
    selectedCategoryId: '',
    categoryFilterUnsupported: false,
    onSelectCategory: () => undefined,
    page: null,
    keyword: '',
    loading: false,
    onRetryList: () => undefined,
    onOpenDetail: () => undefined,
    onPageChange: () => undefined,
    onSetSpiderEnabled: () => undefined,
    ...props
  }))
}

describe('BrowseView category request failures', () => {
  it('shows the reason with a retry instead of presenting the source as having no categories', () => {
    const markup = render({ categories: [], categoriesError: 'Spider 脚本下载失败：HTTP 404' })

    expect(markup).toContain('data-testid="categories-error"')
    expect(markup).toContain('分类加载失败')
    expect(markup).toContain('Spider 脚本下载失败：HTTP 404')
    expect(markup).toContain('data-testid="categories-retry"')
    expect(markup).not.toContain('data-testid="category-all"')
  })

  it('does not turn a failed list request into an empty page and offers a retry', () => {
    const markup = render({ error: 'Spider 首页列表执行超时' })

    expect(markup).toContain('data-testid="list-error"')
    expect(markup).toContain('Spider 首页列表执行超时')
    expect(markup).toContain('data-testid="list-retry"')
    expect(markup).not.toContain('data-testid="browse-empty"')
  })
})

describe('BrowseView source without a home list', () => {
  it('names the real category, selects it and hides the empty "全部" list', () => {
    const markup = render({
      kind: 'jsSpider',
      homeListUnavailable: true,
      selectedCategoryId: '1',
      page: { items: [{ id: 'v1', name: '分类影片' }], page: 1, pageCount: 2 }
    })

    expect(markup).toContain('data-testid="home-list-unavailable"')
    expect(markup).toContain('该源没有首页列表，以下为分类「电影」的内容')
    expect(markup).not.toContain('data-testid="category-all"')
    expect(markup).toContain('data-testid="category-1"')
    expect(markup).toContain('class="category-pill active" data-testid="category-1"')
    expect(markup).toContain('分类影片')
    // A category page is never presented as a recommendation list.
    expect(markup).not.toContain('推荐')
  })

  it('keeps "全部" for sources that do have a home list', () => {
    expect(render()).toContain('data-testid="category-all"')
  })
})

describe('BrowseView empty search', () => {
  it('offers searching again but no latest list for a Spider source whose home never loaded', () => {
    const markup = render({ kind: 'jsSpider', latestSupported: false, page: emptySearch, keyword: '影片' })

    expect(markup).toContain('没有找到与“影片”相关的内容')
    expect(markup).toContain('data-testid="empty-search-again"')
    expect(markup).not.toContain('data-testid="empty-show-latest"')
  })

  it('offers the latest list only when the source really has one and was part of this search', () => {
    const offered = render({ page: emptySearch, keyword: '影片' })
    expect(offered).toContain('data-testid="empty-show-latest"')
    expect(offered).toContain('查看最新内容')

    const outsideScope = render({ page: emptySearch, keyword: '影片', canSearchCurrentSite: false })
    expect(outsideScope).not.toContain('data-testid="empty-show-latest"')
    // Searching again stays available: it is the search scope that is searchable.
    expect(outsideScope).toContain('data-testid="empty-search-again"')
  })

  it('uses the live wording for a live source', () => {
    const markup = render({ kind: 'huyaLive', page: emptySearch, keyword: '球' })

    expect(markup).toContain('查看全部直播')
    expect(markup).not.toContain('查看最新内容')
  })

  it('suggests only real search history and real category names', () => {
    const markup = render({ page: emptySearch, keyword: '影片', searchHistory: ['庆余年', '流浪地球', '影片'] })

    expect(markup).toContain('data-testid="empty-history-suggestions"')
    expect(markup).toContain('庆余年')
    expect(markup).toContain('data-testid="empty-category-suggestions"')
    expect(markup).toContain('电视剧')
    const suggestions = markup.slice(markup.indexOf('data-testid="browse-empty"'))
    const chips = suggestions.match(/<button[^>]*class="category-pill"[^>]*>[^<]*<\/button>/g) ?? []
    expect(chips.map((chip) => chip.replace(/<[^>]+>/g, ''))).toEqual(['庆余年', '流浪地球', '电影', '电视剧'])
  })

  it('generates no suggestions when there is no history and no category', () => {
    const markup = render({ categories: [], page: emptySearch, keyword: '影片' })

    expect(markup).toContain('data-testid="browse-empty"')
    expect(markup).not.toContain('data-testid="empty-history-suggestions"')
    expect(markup).not.toContain('data-testid="empty-category-suggestions"')
  })
})

describe('BrowseView empty browse lists', () => {
  const emptyPage = { items: [], page: 1, pageCount: 1 }

  it('points a source without any list to its real search entry', () => {
    const markup = render({ categories: [], page: emptyPage })

    expect(markup).toContain('该源暂时没有可浏览的内容')
    expect(markup).toContain('data-testid="empty-search-source"')
    expect(markup).toContain('class="btn primary" data-testid="empty-search-source"')
    expect(markup).not.toContain('data-testid="empty-show-latest"')
  })

  it('offers nothing made up when the source has no list and cannot be searched', () => {
    const markup = render({ categories: [], page: emptyPage, searchable: false })

    expect(markup).toContain('该源暂时没有可浏览的内容')
    expect(markup).not.toContain('data-testid="empty-search-source"')
    expect(markup).not.toContain('data-testid="empty-show-latest"')
    expect(markup).not.toContain('data-testid="empty-history-suggestions"')
    expect(markup).not.toContain('也可以直接搜索')
  })

  it('distinguishes a source kind that cannot list categories', () => {
    const markup = render({ categories: [], page: emptyPage, categoriesSupported: false, searchable: false })

    expect(markup).toContain('此源不支持分类，也没有可浏览的首页列表。')
  })

  it('offers the latest list from an empty category only where it exists', () => {
    const withLatest = render({ selectedCategoryId: '2', page: emptyPage })
    expect(withLatest).toContain('分类「电视剧」暂无内容')
    expect(withLatest).toContain('data-testid="empty-show-latest"')

    const spider = render({ kind: 'jsSpider', latestSupported: false, selectedCategoryId: '2', page: emptyPage })
    expect(spider).toContain('分类「电视剧」暂无内容')
    expect(spider).not.toContain('data-testid="empty-show-latest"')
  })

  it('does not show empty-state actions under a list that has content', () => {
    const markup = render({ page: { items: [{ id: 'v1', name: '影片' }], page: 1, pageCount: 1 } })

    expect(markup).not.toContain('data-testid="browse-empty"')
  })
})
