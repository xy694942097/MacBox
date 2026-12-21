import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CMSEpisode } from '../src/core/cmsModels'
import {
  EPISODE_PAGE_SIZE,
  clampEpisodePage,
  episodePageCount,
  episodePageForSelection,
  episodePageRange
} from '../src/core/episodePagination'
import { EpisodeGrid } from '../src/renderer/src/components/EpisodeGrid'

function episodes(count: number): CMSEpisode[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index,
    title: `第${index + 1}集`,
    rawURL: `https://cdn.example.com/${index + 1}.mp4`
  }))
}

function renderGrid(count: number, selectedEpisodeIndex?: number): string {
  return renderToStaticMarkup(
    createElement(EpisodeGrid, {
      episodes: episodes(count),
      resetKey: 'site:video:0',
      selectedEpisodeIndex,
      getPresentation: () => ({ playable: true, tooltip: '云盘公开分享选集' }),
      onSelect: () => undefined,
      buttonTestId: 'episode-button',
      gridTestId: 'episode-grid'
    })
  )
}

describe('episode pagination', () => {
  it('uses ranges of 50 and clamps stale page state after a source changes', () => {
    expect(EPISODE_PAGE_SIZE).toBe(50)
    expect(episodePageCount(39)).toBe(1)
    expect(episodePageCount(120)).toBe(3)
    expect(episodePageRange(0, 120)).toEqual({ pageIndex: 0, start: 1, end: 50 })
    expect(episodePageRange(1, 120)).toEqual({ pageIndex: 1, start: 51, end: 100 })
    expect(episodePageRange(2, 120)).toEqual({ pageIndex: 2, start: 101, end: 120 })
    expect(clampEpisodePage(2, 39)).toBe(0)
  })

  it('resets a new source to page one or locates the current playing episode', () => {
    expect(episodePageForSelection(undefined)).toBe(0)
    expect(episodePageForSelection(49)).toBe(0)
    expect(episodePageForSelection(50)).toBe(1)
    expect(episodePageForSelection(100)).toBe(2)
  })
})

describe('compact episode grid', () => {
  it('omits pagination for a small source and renders no per-episode format badge', () => {
    const markup = renderGrid(39)
    expect(markup.match(/data-testid="episode-button"/g)).toHaveLength(39)
    expect(markup).not.toContain('data-testid="episode-page-tab"')
    expect(markup).not.toContain('episode-format')
    expect(markup).not.toContain('>云盘</span>')
    expect(markup).toContain('title="第1集\n云盘公开分享选集"')
    expect(markup).toContain('aria-label="第1集"')
  })

  it('renders range tabs and highlights the selected episode on its own page', () => {
    const markup = renderGrid(120, 74)
    expect(markup.match(/data-testid="episode-button"/g)).toHaveLength(50)
    expect(markup).toContain('1–50')
    expect(markup).toContain('51–100')
    expect(markup).toContain('101–120')
    expect(markup).toContain('aria-label="第 51 至 100 集" aria-pressed="true"')
    expect(markup).toContain('aria-label="第75集，当前选集"')
    expect(markup).toContain('aria-current="true"')
    expect(markup).not.toContain('aria-label="第1集"')
    expect(markup).not.toContain('episode-format')
  })
})
