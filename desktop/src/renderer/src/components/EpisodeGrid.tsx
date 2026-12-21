import { useEffect, useState, type JSX } from 'react'
import type { CMSEpisode } from '../../../core/cmsModels'
import {
  EPISODE_PAGE_SIZE,
  episodePageCount,
  episodePageForSelection,
  episodePageRange,
  clampEpisodePage
} from '../../../core/episodePagination'

export interface EpisodePresentation {
  playable: boolean
  tooltip: string
}

interface EpisodeGridProps {
  episodes: CMSEpisode[]
  resetKey: string
  selectedEpisodeIndex?: number
  getPresentation: (episode: CMSEpisode) => EpisodePresentation
  onSelect: (episodeIndex: number) => void
  buttonTestId: string
  gridTestId?: string
  className?: string
}

export function EpisodeGrid({
  episodes,
  resetKey,
  selectedEpisodeIndex,
  getPresentation,
  onSelect,
  buttonTestId,
  gridTestId,
  className
}: EpisodeGridProps): JSX.Element {
  const [pageIndex, setPageIndex] = useState(() => episodePageForSelection(selectedEpisodeIndex))
  const pageCount = episodePageCount(episodes.length)
  const currentPage = clampEpisodePage(pageIndex, episodes.length)
  const range = episodePageRange(currentPage, episodes.length)
  const visibleEpisodes = episodes.slice(range.start - 1, range.end)

  useEffect(() => {
    setPageIndex(episodePageForSelection(selectedEpisodeIndex))
  }, [resetKey, selectedEpisodeIndex])

  return (
    <>
      {pageCount > 1 && (
        <div className="source-tabs episode-page-tabs" role="group" aria-label="选集分页">
          {Array.from({ length: pageCount }, (_, index) => {
            const pageRange = episodePageRange(index, episodes.length)
            const active = index === currentPage
            return (
              <button
                key={pageRange.start}
                type="button"
                className={`source-tab${active ? ' active' : ''}`}
                aria-label={`第 ${pageRange.start} 至 ${pageRange.end} 集`}
                aria-pressed={active}
                onClick={() => setPageIndex(index)}
                data-testid="episode-page-tab"
                data-page-index={index}
              >
                {pageRange.start}–{pageRange.end}
              </button>
            )
          })}
        </div>
      )}
      <div
        className={`episode-grid${className ? ` ${className}` : ''}`}
        data-testid={gridTestId}
        data-page-size={EPISODE_PAGE_SIZE}
      >
        {visibleEpisodes.map((episode, visibleIndex) => {
          const episodeIndex = range.start - 1 + visibleIndex
          const present = getPresentation(episode)
          const active = episodeIndex === selectedEpisodeIndex
          return (
            <button
              key={episode.id}
              type="button"
              className={`episode-button${active ? ' active' : ''}`}
              disabled={!present.playable}
              title={`${episode.title}\n${present.tooltip}`}
              aria-label={`${episode.title}${active ? '，当前选集' : ''}${present.playable ? '' : '，不可播放'}`}
              aria-current={active ? 'true' : undefined}
              onClick={() => onSelect(episodeIndex)}
              data-testid={buttonTestId}
              data-playable={present.playable ? 'true' : 'false'}
              data-episode-index={episodeIndex}
            >
              <span className="episode-title">{episode.title}</span>
            </button>
          )
        })}
      </div>
    </>
  )
}
