import type { JSX } from 'react'
import { pageHasMore } from '../../../core/cmsModels'
import type { CMSCategory, CMSPage, CMSVideoSummary } from '../../../core/cmsModels'
import type { ScopedSearchResult, ScopedSearchVideo } from '../../../core/scopedSearch'
import type { SiteView } from '../../../shared/ipc'
import { requiresSpiderAuthorization } from '../../../core/tvbox'
import { VideoGrid } from './VideoGrid'

interface BrowseViewProps {
  site: SiteView
  categories: CMSCategory[]
  selectedCategoryId: string
  categoryFilterUnsupported: boolean
  onSelectCategory: (categoryId: string) => void
  page: CMSPage<CMSVideoSummary | ScopedSearchVideo> | ScopedSearchResult | null
  keyword: string
  loading: boolean
  error?: string
  onOpenDetail: (summary: CMSVideoSummary, repositoryId?: string) => void
  onPageChange: (page: number) => void
  onSetSpiderEnabled: (siteId: string, enabled: boolean) => void
}

export function BrowseView({
  site,
  categories,
  selectedCategoryId,
  categoryFilterUnsupported,
  onSelectCategory,
  page,
  keyword,
  loading,
  error,
  onOpenDetail,
  onPageChange,
  onSetSpiderEnabled
}: BrowseViewProps): JSX.Element {
  const isSearch = keyword !== ''
  const isAndroidSpider = site.compatibility.kind === 'androidSpider'
  const searchWarning =
    page && 'failures' in page && !loading && !error &&
    page.failures.length > 0 && page.failures.length < page.searchedRepositoryCount
      ? `${page.failures.length} / ${page.searchedRepositoryCount} 个源搜索失败，已显示其他源的结果。`
      : undefined
  if (requiresSpiderAuthorization(site.compatibility) && site.spiderEnabled !== true && !isSearch) {
    return (
      <div className="banner warn" data-testid="spider-enable-banner">
        <strong>启用“{site.name}”的 {isAndroidSpider ? 'Android Spider' : 'JS Spider'}</strong>
        {isAndroidSpider ? (
          <>
            <div className="banner-line">
              此源需要下载并执行远程 JAR/DEX 扩展。MacBox 仅在独立 Java 17 helper 中转换和加载，并限制执行时间、内存、请求数和响应大小。
            </div>
            <div className="banner-line">
              扩展不能直接使用网络、用户文件、Shell、Node、云盘凭证或系统权限；HTTP(S) 请求由 MacBox 受限网络桥执行。原生 .so、Android 界面和 DRM 不在支持范围内。请仅启用你信任的源。
            </div>
          </>
        ) : (
          <>
            <div className="banner-line">
              此源需要下载并执行远程规则脚本。MacBox 仅在主进程 QuickJS/WASM 沙箱中运行，并限制执行时间、内存、请求数和响应大小。
            </div>
            <div className="banner-line">
              脚本可通过受限 HTTP(S) 网络桥联网；仅当播放规则返回 parse/jx 时，播放页才会在临时隔离网页中解析。没有文件系统、进程、Shell、Node、云盘凭证或系统权限。请仅启用你信任的源。
            </div>
          </>
        )}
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
      {!isSearch && (categories.length > 0 || categoryFilterUnsupported) && (
        <div className="category-row">
          <button
            type="button"
            className={`category-pill${selectedCategoryId === '' ? ' active' : ''}`}
            onClick={() => onSelectCategory('')}
            data-testid="category-all"
          >
            全部
          </button>
          {!categoryFilterUnsupported && categories.map((category) => (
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
      )}
      {!isSearch && categoryFilterUnsupported && (
        <div className="banner warn compact" data-testid="category-filter-unsupported">
          该源接口不支持分类筛选，已显示全部最新内容
        </div>
      )}

      <div className="section-head">
        <div className="section-title">
          {isSearch
            ? `搜索 “${keyword}”`
            : selectedCategoryId !== ''
              ? categories.find((category) => category.id === selectedCategoryId)?.name ?? '分类内容'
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
        </div>
      )}

      {searchWarning && !error && (
        <div className="banner warn compact" data-testid="search-partial-warning">
          {searchWarning}
        </div>
      )}

      {!loading && !error && page && page.items.length === 0 && (
        <div className="empty-state">暂无内容。</div>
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
