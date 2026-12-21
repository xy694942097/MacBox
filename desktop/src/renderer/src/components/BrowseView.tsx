import type { JSX } from 'react'
import type { CMSCategory, CMSPage, CMSVideoSummary } from '../../../core/cmsModels'
import type { SiteView } from '../../../shared/ipc'
import { CachedPoster } from './CachedPoster'
import { Icon } from './Icon'

interface BrowseViewProps {
  site: SiteView
  categories: CMSCategory[]
  selectedCategoryId: string
  onSelectCategory: (categoryId: string) => void
  page: CMSPage | null
  keyword: string
  loading: boolean
  error?: string
  onOpenDetail: (summary: CMSVideoSummary) => void
  onPageChange: (page: number) => void
}

function Poster({ site, summary }: { site: SiteView; summary: CMSVideoSummary }): JSX.Element {
  return (
    <CachedPoster
      siteId={site.id}
      direct={site.compatibility.kind === 'huyaLive'}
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
  onSelectCategory,
  page,
  keyword,
  loading,
  error,
  onOpenDetail,
  onPageChange
}: BrowseViewProps): JSX.Element {
  if (site.compatibility.kind === 'unsupported') {
    const reason = site.compatibility.reason
    return (
      <div className="banner error" data-testid="unsupported-banner">
        <strong>不支持：{reason.code}</strong>
        <div style={{ marginTop: 6 }}>{reason.message}</div>
        <div style={{ marginTop: 6, fontSize: 12 }}>
          当前站点：{site.name}（{site.api || '无 api'}）
        </div>
      </div>
    )
  }

  const isWogg = site.compatibility.kind === 'woggCloud'
  const isSearch = keyword !== ''

  if (isWogg && !isSearch) {
    return (
      <div className="banner warn" data-testid="wogg-banner">
        <strong>玩偶哥哥</strong>
        <div className="banner-line">在上方搜索影片；仅解析公开分享，不登录、不转存。</div>
        <details className="banner-details">
          <summary>格式与限制</summary>
          <div className="banner-details-body">
            支持闪电/夸克/阿里云盘/UC 公开分享预览（可能有时长限制）；源站访问校验会直接报错。
            HTML5 + hls.js 仅支持 MP4 / M3U8，不支持 MKV / ASS。
          </div>
        </details>
        <div className="banner-meta">基础地址：{site.compatibility.baseURL}</div>
      </div>
    )
  }

  return (
    <div data-testid="browse-view">
      {!isSearch && categories.length > 0 && (
        <div className="category-row">
          <button
            type="button"
            className={`category-pill${selectedCategoryId === '' ? ' active' : ''}`}
            onClick={() => onSelectCategory('')}
          >
            全部
          </button>
          {categories.map((category) => (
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
          {error}
        </div>
      )}

      {!loading && !error && page && page.items.length === 0 && (
        <div className="empty-state">暂无内容。</div>
      )}

      {page && page.items.length > 0 && (
        <>
          <div className="video-grid">
            {page.items.map((summary) => (
              <button
                key={`${summary.id}-${summary.name}`}
                type="button"
                className="video-card"
                onClick={() => onOpenDetail(summary)}
                data-testid="video-card"
                title={summary.name}
              >
                <div className="poster-frame">
                  <Poster site={site} summary={summary} />
                  <span className="poster-play" aria-hidden="true">
                    <Icon name="play" size={16} />
                  </span>
                </div>
                <div className="video-card-body">
                  <div className="video-card-title">{summary.name}</div>
                  <div className="video-card-sub">
                    {[summary.typeName, summary.year, summary.remarks].filter(Boolean).join(' · ') || summary.id}
                  </div>
                </div>
              </button>
            ))}
          </div>

          {!isWogg && (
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
