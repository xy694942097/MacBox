import type { JSX } from 'react'
import { pageHasMore } from '../../../core/cmsModels'
import type { CMSCategory, CMSPage, CMSVideoSummary } from '../../../core/cmsModels'
import type { ScopedSearchResult, ScopedSearchVideo } from '../../../core/scopedSearch'
import type { SiteView } from '../../../shared/ipc'
import { requiresSpiderAuthorization } from '../../../core/tvbox'
import { VideoGrid } from './VideoGrid'

export interface BrowseViewProps {
  site: SiteView
  categories: CMSCategory[]
  /** Reason the category request failed; a failed request is not "no categories". */
  categoriesError?: string
  /** False when the source kind cannot list categories at all (not a failed request). */
  categoriesSupported: boolean
  onRetryCategories: () => void
  selectedCategoryId: string
  categoryFilterUnsupported: boolean
  onSelectCategory: (categoryId: string) => void
  /** The source has no home list, so its content is browsed by category only. */
  homeListUnavailable: boolean
  /** True only where the source really has an unfiltered "latest" list. */
  latestSupported: boolean
  /** The selected source can be searched with the current search scope. */
  canSearchCurrentSite: boolean
  /** Real search history; suggestions are never generated. */
  searchHistory: string[]
  onFocusSearch: () => void
  onSearch: (keyword: string) => void
  page: CMSPage<CMSVideoSummary | ScopedSearchVideo> | ScopedSearchResult | null
  keyword: string
  loading: boolean
  error?: string
  onRetryList: () => void
  onOpenDetail: (summary: CMSVideoSummary, repositoryId?: string) => void
  onPageChange: (page: number) => void
  onSetSpiderEnabled: (siteId: string, enabled: boolean) => void
}

/** What each remote-rule kind needs from the user before its code may run. */
const SPIDER_BANNERS = {
  jsSpider: {
    title: 'JS Spider',
    lines: [
      '此源需要下载并执行远程规则脚本。MacBox 仅在主进程 QuickJS/WASM 沙箱中运行，并限制执行时间、内存、请求数和响应大小。',
      '脚本可通过受限 HTTP(S) 网络桥联网；仅当播放规则返回 parse/jx 时，播放页才会在临时隔离网页中解析。没有文件系统、进程、Shell、Node、云盘凭证或系统权限。请仅启用你信任的源。'
    ]
  },
  androidSpider: {
    title: 'Android Spider',
    lines: [
      '此源需要下载并执行远程 JAR/DEX 扩展。MacBox 仅在独立 Java 17 helper 中转换和加载，并限制执行时间、内存、请求数和响应大小。',
      '扩展不能直接使用网络、用户文件、Shell、Node、云盘凭证或系统权限；HTTP(S) 请求由 MacBox 受限网络桥执行。原生 .so、Android 界面和 DRM 不在支持范围内。请仅启用你信任的源。'
    ]
  },
  pythonSpider: {
    title: 'Python Spider',
    lines: [
      '此源需要下载并执行远程 Python 脚本。MacBox 仅在独立的 macOS 沙箱进程中运行它，并限制执行时间、内存、请求数和响应大小。',
      '脚本没有文件系统、进程、Shell、Node、云盘凭证或系统权限。MacBox 代发 HTTP(S) 请求并校验 TLS，可在「设置 → 网络代理」中指定代理。暂不支持脚本自建代理、直播和弹幕。请仅启用你信任的源。'
    ]
  }
} as const

// Categories shown as main tabs; the rest go to a second, quieter row.
const PRIMARY_CATEGORY_COUNT = 4

export function BrowseView({
  site,
  categories,
  categoriesError,
  categoriesSupported,
  onRetryCategories,
  selectedCategoryId,
  categoryFilterUnsupported,
  onSelectCategory,
  homeListUnavailable,
  latestSupported,
  canSearchCurrentSite,
  searchHistory,
  onFocusSearch,
  onSearch,
  page,
  keyword,
  loading,
  error,
  onRetryList,
  onOpenDetail,
  onPageChange,
  onSetSpiderEnabled
}: BrowseViewProps): JSX.Element {
  const isSearch = keyword !== ''
  const spiderKind = site.compatibility.kind === 'androidSpider' || site.compatibility.kind === 'pythonSpider'
    ? site.compatibility.kind
    : 'jsSpider'
  const spiderBanner = SPIDER_BANNERS[spiderKind]
  const searchWarning =
    page && 'failures' in page && !loading && !error &&
    page.failures.length > 0 && page.failures.length < page.searchedRepositoryCount
      ? `${page.failures.length} / ${page.searchedRepositoryCount} 个源搜索失败，已显示其他源的结果。`
      : undefined
  if (!site.runtimeSupport.supported) {
    return (
      <div className="banner error" data-testid="runtime-unsupported-banner">
        <strong>当前平台不支持：{site.name}</strong>
        <div className="banner-line">{site.runtimeSupport.reason ?? '此源无法在当前平台运行'}</div>
      </div>
    )
  }
  if (requiresSpiderAuthorization(site.compatibility) && site.spiderEnabled !== true && !isSearch) {
    return (
      <div className="banner warn" data-testid="spider-enable-banner">
        <strong>启用“{site.name}”的 {spiderBanner.title}</strong>
        {spiderBanner.lines.map((line) => (
          <div className="banner-line" key={line}>
            {line}
          </div>
        ))}
        <button
          type="button"
          className="btn primary"
          style={{ marginTop: 10 }}
          onClick={() => onSetSpiderEnabled(site.id, true)}
          data-testid="spider-enable"
        >
          明确启用此源
        </button>
      </div>
    )
  }
  if (!isSearch && site.compatibility.kind === 'unsupported') {
    const reason = site.compatibility.reason
    return (
      <div className="banner error" data-testid="unsupported-banner">
        <strong>不支持：{reason.code}</strong>
        <div style={{ marginTop: 6 }}>{reason.message}</div>
        <div style={{ marginTop: 6, fontSize: 12 }}>
          当前源：{site.name}（{site.api || '无 api'}）
        </div>
      </div>
    )
  }

  const isLive = site.compatibility.kind === 'huyaLive'
  const latestLabel = isLive ? '查看全部直播' : '查看最新内容'
  const isLatestList = !isSearch && selectedCategoryId === ''
  const primaryCategories = categories.slice(0, PRIMARY_CATEGORY_COUNT)
  const moreCategories = categories.slice(PRIMARY_CATEGORY_COUNT)
  // A source that cannot list categories and has no home list has nothing to browse.
  const selectedCategoryName = categories.find((category) => category.id === selectedCategoryId)?.name ?? '分类内容'
  // Suggestions come only from this MacBox's real search history and the real
  // category names of this source.
  // Searching the keyword that just returned nothing again is no help.
  const historySuggestions = searchHistory.filter((item) => item !== keyword).slice(0, 6)
  const categorySuggestions = categories.slice(0, 6).map((category) => category.name)

  let requestHost = ''
  if ('baseURL' in site.compatibility) {
    try {
      requestHost = new URL(site.compatibility.baseURL).host
    } catch {
      requestHost = '地址无效'
    }
  }

  return (
    <div data-testid="browse-view">
      {!isSearch && categoriesError && (
        <div className="banner error compact" data-testid="categories-error">
          <strong>分类加载失败</strong>
          <span data-testid="categories-error-reason">：{categoriesError}</span>
          <button type="button" className="btn small banner-retry" data-testid="categories-retry" onClick={onRetryCategories}>
            重试
          </button>
        </div>
      )}

      {!isSearch && (categories.length > 0 || categoryFilterUnsupported) && (
        <div className="category-block">
        <div className="category-row">
          {/* A source without a home list has no "全部" content to show. */}
          {!homeListUnavailable && (
            <button
              type="button"
              className={`category-pill${selectedCategoryId === '' ? ' active' : ''}`}
              onClick={() => onSelectCategory('')}
              data-testid="category-all"
            >
              全部
            </button>
          )}
          {!categoryFilterUnsupported && primaryCategories.map((category) => (
            <button
              key={category.id}
              type="button"
              className={`category-pill${selectedCategoryId === category.id ? ' active' : ''}`}
              onClick={() => onSelectCategory(category.id)}
              data-testid={`category-${category.id}`}
            >
              {category.name}
            </button>
          ))}
        </div>
        {/* Sources often list dozens of narrow categories (NBA, 爽文短剧…). They get a quieter second
            row instead of pushing the main tabs off screen, the way Netflix keeps genres below its tabs. */}
        {moreCategories.length > 0 && (
          <div className="category-sub-row" data-testid="category-more">
            {moreCategories.map((category) => (
              <button
                key={category.id}
                type="button"
                className={`category-chip${selectedCategoryId === category.id ? ' active' : ''}`}
                onClick={() => onSelectCategory(category.id)}
                data-testid={`category-${category.id}`}
              >
                {category.name}
              </button>
            ))}
          </div>
        )}
        </div>
      )}
      {!isSearch && categoryFilterUnsupported && (
        <div className="banner warn compact" data-testid="category-filter-unsupported">
          该源接口不支持分类筛选，已显示全部最新内容
        </div>
      )}

      {!isSearch && homeListUnavailable && (
        <div className="banner warn compact" data-testid="home-list-unavailable">
          该源没有首页列表，以下为分类「{selectedCategoryName}」的内容
        </div>
      )}

      <div className="section-head">
        <div className="section-title">
          {isSearch
            ? `搜索 “${keyword}”`
            : selectedCategoryId !== ''
              ? selectedCategoryName
              : site.compatibility.kind === 'huyaLive' ? '正在直播' : '最新内容'}
        </div>
        <div className="section-meta">
          {loading ? (
            <span className="loading-inline">
              <span className="spinner" /> 加载中
            </span>
          ) : page ? (
            `第 ${page.page} / ${page.pageCount} 页${page.total !== undefined ? ` · 共 ${page.total} 条` : ''}`
          ) : (
            ''
          )}
        </div>
      </div>

      {error && (
        <div className="banner error" data-testid="list-error">
          <strong data-testid="list-error-site">
            站点“{site.name}”{requestHost ? `（${requestHost}）` : ''}请求失败
          </strong>
          <div className="banner-line" data-testid="list-error-reason">{error}</div>
          <div className="banner-meta" data-testid="list-error-switch-hint">
            可从左侧切换其他可用站点；当前站点的失败不会影响其他 CMS。
          </div>
          <button type="button" className="btn small banner-retry" data-testid="list-retry" style={{ marginTop: 10 }} onClick={onRetryList}>
            重试
          </button>
        </div>
      )}

      {searchWarning && !error && (
        <div className="banner warn compact" data-testid="search-partial-warning">
          {searchWarning}
        </div>
      )}

      {!loading && !error && page && page.items.length === 0 && (
        <EmptyBrowseState
          keyword={isSearch ? keyword : undefined}
          categoryName={isSearch || isLatestList ? undefined : selectedCategoryName}
          hasCategories={categories.length > 0}
          categoriesSupported={categoriesSupported}
          partialSearchFailure={Boolean(searchWarning)}
          // Never offered on the latest list itself: the user is already there.
          latestSupported={latestSupported && !isLatestList && (isSearch ? canSearchCurrentSite : true)}
          latestLabel={latestLabel}
          canSearch={canSearchCurrentSite}
          historySuggestions={historySuggestions}
          categorySuggestions={categorySuggestions}
          onFocusSearch={onFocusSearch}
          onSearch={onSearch}
          onShowLatest={() => onSelectCategory('')}
        />
      )}

      {page && page.items.length > 0 && (
        <>
          <VideoGrid site={site} items={page.items} onOpenDetail={onOpenDetail} />

          <div className="pagination">
            <button
              type="button"
              className="btn small"
              disabled={page.page <= 1 || loading}
              onClick={() => onPageChange(page.page - 1)}
            >
              上一页
            </button>
            <span>
              第 {page.page} / {page.pageCount} 页
            </span>
            <button
              type="button"
              className="btn small"
              disabled={!pageHasMore(page) || loading}
              onClick={() => onPageChange(page.page + 1)}
            >
              下一页
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/** What an empty list can honestly offer next: search again, browse what the source has, search this source. */
function EmptyBrowseState({
  keyword,
  categoryName,
  hasCategories,
  categoriesSupported,
  partialSearchFailure,
  latestSupported,
  latestLabel,
  canSearch,
  historySuggestions,
  categorySuggestions,
  onFocusSearch,
  onSearch,
  onShowLatest
}: {
  keyword?: string
  categoryName?: string
  hasCategories: boolean
  categoriesSupported: boolean
  partialSearchFailure: boolean
  latestSupported: boolean
  latestLabel: string
  canSearch: boolean
  historySuggestions: string[]
  categorySuggestions: string[]
  onFocusSearch: () => void
  onSearch: (keyword: string) => void
  onShowLatest: () => void
}): JSX.Element {
  const searching = keyword !== undefined
  const title = searching
    ? `没有找到与“${keyword}”相关的内容`
    : categoryName !== undefined
      ? `分类「${categoryName}」暂无内容`
      : '该源暂时没有可浏览的内容'

  let hint: string
  if (searching) {
    hint = partialSearchFailure ? '部分源搜索失败，可以稍后重试。' : '可以换个关键词再搜索。'
  } else if (categoryName !== undefined) {
    hint = '可以切换上方分类。'
  } else if (hasCategories) {
    hint = '此源没有首页列表，可以选择上方分类。'
  } else if (!categoriesSupported) {
    hint = '此源不支持分类，也没有可浏览的首页列表。'
  } else {
    hint = '此源没有可浏览的列表。'
  }
  if (canSearch && !searching) hint += '也可以直接搜索。'

  return (
    <div className="empty-state browse-empty" data-testid="browse-empty">
      <div className="browse-empty-title">{title}</div>
      <div className="browse-empty-hint">{hint}</div>
      <div className="browse-empty-actions">
        {searching && (
          <button
            type="button"
            className={`btn${latestSupported ? '' : ' primary'}`}
            data-testid="empty-search-again"
            onClick={onFocusSearch}
          >
            换个关键词搜索
          </button>
        )}
        {latestSupported && (
          <button type="button" className="btn" data-testid="empty-show-latest" onClick={onShowLatest}>
            {latestLabel}
          </button>
        )}
        {!searching && canSearch && (
          <button type="button" className="btn primary" data-testid="empty-search-source" onClick={onFocusSearch}>
            搜索此源
          </button>
        )}
      </div>
      {canSearch && historySuggestions.length > 0 && (
        <div className="browse-empty-suggestions" data-testid="empty-history-suggestions">
          <span>最近搜索</span>
          {historySuggestions.map((item) => (
            <button key={item} type="button" className="category-pill" onClick={() => onSearch(item)}>
              {item}
            </button>
          ))}
        </div>
      )}
      {canSearch && searching && categorySuggestions.length > 0 && (
        <div className="browse-empty-suggestions" data-testid="empty-category-suggestions">
          <span>搜索分类名</span>
          {categorySuggestions.map((name) => (
            <button key={name} type="button" className="category-pill" onClick={() => onSearch(name)}>
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
