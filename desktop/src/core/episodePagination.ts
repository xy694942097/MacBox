export const EPISODE_PAGE_SIZE = 50

export interface EpisodePageRange {
  pageIndex: number
  start: number
  end: number
}

export function episodePageCount(episodeCount: number): number {
  return Math.ceil(Math.max(0, episodeCount) / EPISODE_PAGE_SIZE)
}

/** A missing selection means a new film/source, which always starts at page one. */
export function episodePageForSelection(selectedEpisodeIndex?: number): number {
  if (selectedEpisodeIndex === undefined || selectedEpisodeIndex < 0) return 0
  return Math.floor(selectedEpisodeIndex / EPISODE_PAGE_SIZE)
}

export function clampEpisodePage(pageIndex: number, episodeCount: number): number {
  const lastPage = Math.max(0, episodePageCount(episodeCount) - 1)
  return Math.min(lastPage, Math.max(0, pageIndex))
}

export function episodePageRange(pageIndex: number, episodeCount: number): EpisodePageRange {
  const clampedPage = clampEpisodePage(pageIndex, episodeCount)
  const startOffset = clampedPage * EPISODE_PAGE_SIZE
  return {
    pageIndex: clampedPage,
    start: startOffset + 1,
    end: Math.min(startOffset + EPISODE_PAGE_SIZE, episodeCount)
  }
}
