import type { JSX, RefObject } from 'react'
import type { CMSVideoDetail, CMSEpisode } from '../../../core/cmsModels'
import { EpisodeGrid, type EpisodePresentation } from './EpisodeGrid'
import { Icon } from './Icon'

interface EpisodeDrawerProps {
  open: boolean
  drawerRef: RefObject<HTMLDivElement | null>
  playSources: CMSVideoDetail['playSources']
  sourceIndex: number
  onSelectSource: (index: number) => void
  episodes: CMSEpisode[]
  resetKey: string
  selectedEpisodeIndex: number
  getPresentation: (episode: CMSEpisode) => EpisodePresentation
  onSelectEpisode: (episodeIndex: number) => void
  /** Live streams list lines to watch rather than episodes. */
  isLive: boolean
  onClose: () => void
}

/**
 * Playback sources and episodes, shown as a drawer over the right side of the
 * video so the player can keep the full width of the page.
 */
export function EpisodeDrawer({
  open,
  drawerRef,
  playSources,
  sourceIndex,
  onSelectSource,
  episodes,
  resetKey,
  selectedEpisodeIndex,
  getPresentation,
  onSelectEpisode,
  isLive,
  onClose
}: EpisodeDrawerProps): JSX.Element {
  return (
    <div
      ref={drawerRef}
      id="episode-drawer"
      className={`episode-drawer${open ? ' open' : ''}`}
      role="dialog"
      aria-label={isLive ? '播放线路' : '播放线路与选集'}
      aria-hidden={!open}
      data-testid="episode-drawer"
    >
      <div className="episode-drawer-head">
        <span className="episode-drawer-title">{isLive ? '线路' : '播放线路与选集'}</span>
        <button
          type="button"
          className="episode-drawer-close"
          onClick={onClose}
          aria-label="关闭"
          title="关闭（Esc）"
          data-testid="episode-drawer-close"
        >
          <Icon name="close" size={14} />
        </button>
      </div>

      <div className="episode-drawer-body">
        <div className="episode-drawer-section">
          <span className="episode-drawer-label">播放线路</span>
          <div className="source-tabs" role="group" aria-label="播放线路">
            {playSources.map((item, index) => (
              <button
                key={item.id}
                type="button"
                className={`source-tab${index === sourceIndex ? ' active' : ''}`}
                onClick={() => onSelectSource(index)}
                data-testid="player-source-tab"
              >
                {item.name}
              </button>
            ))}
          </div>
        </div>

        <div className="episode-drawer-section">
          <div className="episode-drawer-label-row">
            <span className="episode-drawer-label">{isLive ? '线路列表' : '选集'}</span>
            <span className="episode-drawer-count">{episodes.length}</span>
          </div>
          <EpisodeGrid
            episodes={episodes}
            resetKey={resetKey}
            selectedEpisodeIndex={selectedEpisodeIndex}
            getPresentation={getPresentation}
            onSelect={onSelectEpisode}
            buttonTestId="player-episode-button"
            gridTestId="player-episode-grid"
            className="player-episode-grid"
          />
        </div>
      </div>
    </div>
  )
}
