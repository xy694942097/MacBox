import type { JSX } from 'react'
import type { CMSVideoSummary } from '../../../core/cmsModels'
import type { ScopedSearchVideo } from '../../../core/scopedSearch'
import type { SiteView } from '../../../shared/ipc'
import { CachedPoster } from './CachedPoster'
import { Icon } from './Icon'
import { displayRemarks } from '../../../shared/videoMeta'

interface VideoGridProps {
  site: SiteView
  items: Array<CMSVideoSummary | ScopedSearchVideo>
  onOpenDetail: (summary: CMSVideoSummary, repositoryId?: string) => void
}

export function VideoGrid({ site, items, onOpenDetail }: VideoGridProps): JSX.Element {
  return (
    <div className="video-grid">
      {items.map((summary) => {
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
              <CachedPoster
                siteId={repositoryId}
                direct={!scoped && site.compatibility.kind === 'huyaLive'}
                summary={summary}
                className="poster"
                fallbackClassName="poster-fallback"
                lazy
              />
              <span className="poster-play" aria-hidden="true">
                <Icon name="play" size={16} />
              </span>
            </div>
            <div className="video-card-body">
              <div className="video-card-title">{summary.name}</div>
              <div className="video-card-sub">
                {[summary.typeName, summary.year, displayRemarks(summary.remarks)].filter(Boolean).join(' · ') || summary.id}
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
  )
}
