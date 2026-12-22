import type { JSX } from 'react'
import type { CMSCategory, CMSPage, CMSVideoSummary } from '../../../core/cmsModels'
import type { ScopedSearchVideo } from '../../../core/scopedSearch'
import type { SiteView } from '../../../shared/ipc'
import { requiresSpiderAuthorization } from '../../../core/tvbox'
import { CachedPoster } from './CachedPoster'
import { Icon } from './Icon'

interface BrowseViewProps {
  site: SiteView
  categories: CMSCategory[]
  selectedCategoryId: string
  categoryFilterUnsupported: boolean
  onSelectCategory: (categoryId: string) => void
  page: CMSPage<CMSVideoSummary | ScopedSearchVideo> | null
  keyword: string
  loading: boolean
  error?: string
  searchWarning?: string
  onOpenDetail: (summary: CMSVideoSummary, repositoryId?: string) => void
  onPageChange: (page: number) => void
  onSetSpiderEnabled: (siteId: string, enabled: boolean) => void
}

function Poster({
  siteId,
  direct,
  summary
}: {
  siteId: string
  direct: boolean
  summary: CMSVideoSummary
}): JSX.Element {
  return (
    <CachedPoster
      siteId={siteId}
      direct={direct}
      summary={summary}
      className="poster"
      fallbackClassName="poster-fallback"
      lazy
    />
  )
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
  searchWarning,
  onOpenDetail,
  onPageChange,
  onSetSpiderEnabled
}: BrowseViewProps): JSX.Element {
  const isSearch = keyword !== ''
  const isAndroidSpider = site.compatibility.kind === 'androidSpider'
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

  const isWogg = site.compatibility.kind === 'woggCloud'
  let requestHost = ''
  if ('baseURL' in site.compatibility) {
    try {
      requestHost = new URL(site.compatibility.baseURL).host
    } catch {
      requestHost = '地址无效'
    }
  }

  if (site.compatibility.kind === 'woggCloud' && !isSearch) {
    return (
      <div className="banner warn" data-testid="wogg-banner">
        <strong>玩偶哥哥</strong>
        <div className="banner-line">在上方搜索影片；公开分享解析本身无需登录，不转存。</div>
        <details className="banner-details">
          <summary>格式与限制</summary>
          <div className="banner-details-body">
            支持闪电/夸克/阿里云盘/UC 公开分享预览（可能有时长限制）；已登录的夸克会临时转存当前选集用于完整播放，源站访问校验会直接报错。
            HTML5 + hls.js 仅支持 MP4 / M3U8，不支持 MKV / ASS。
          </div>
        </details>
        <div className="banner-meta">基础地址：{site.compatibility.baseURL}</div>
      </div>
    )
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
          <div className="video-grid">
            {page.items.map((summary) => {
              const scoped = 'repositoryId' in summary ? summary : undefined
              const repositoryId = scoped?.repositoryId ?? site.id
              return (
              <button
                key={scoped?.searchKey ?? JSON.stringify([repositoryId, summary.id, summary.name])}
                type="button"
                className="video-card"
                onClick={() => onOpenDetail(summary, repositoryId)}
                data-testid="video-card"
                data-repository-id={repositoryId}
                title={summary.name}
              >
                <div className="poster-frame">
                  <Poster
                    siteId={repositoryId}
                    direct={!scoped && site.compatibility.kind === 'huyaLive'}
                    summary={summary}
                  />
                  <span className="poster-play" aria-hidden="true">
                    <Icon name="play" size={16} />
                  </span>
                </div>
                <div className="video-card-body">
                  <div className="video-card-title">{summary.name}</div>
                  <div className="video-card-sub">
                    {[summary.typeName, summary.year, summary.remarks].filter(Boolean).join(' · ') || summary.id}
                  </div>
                  {scoped && (
                    <div className="video-card-origin">
                      <span>{scoped.sourceName}</span>
                      <span aria-hidden="true">/</span>
                      <span>{scoped.repositoryName}</span>
                    </div>
                  )}
                </div>
              </button>
              )
            })}
          </div>

          {(!isWogg || isSearch) && (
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
              disabled={page.page >= page.pageCount || loading}
              onClick={() => onPageChange(page.page + 1)}
            >
              下一页
            </button>
          </div>
          )}
        </>
      )}
    </div>
  )
}
