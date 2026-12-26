import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { deriveSourceCapabilities, deriveSourceRuntimeSupport } from '../src/core/sourceCapabilities'
import { defaultPlaybackPreferences } from '../src/core/playbackHistory'
import { normalizeSourceLibraryPreferences } from '../src/core/sourceLibrary'
import { BrowseView } from '../src/renderer/src/components/BrowseView'
import { Sidebar } from '../src/renderer/src/components/Sidebar'
import type { AppBootstrap, SiteView } from '../src/shared/ipc'

function bootstrap(platform: NodeJS.Platform, spiderEnabled: boolean): AppBootstrap {
  const source = {
    searchable: true,
    quickSearch: true,
    filterable: true,
    compatibility: { kind: 'pythonSpider' } as const
  }
  const site: SiteView = {
    id: 'config-python',
    configId: 'config',
    configName: '混合配置',
    key: 'python',
    name: 'Python 源',
    api: './rule.py',
    type: '3',
    ...source,
    capabilities: deriveSourceCapabilities(source, platform),
    runtimeSupport: deriveSourceRuntimeSupport(source, platform),
    spiderEnabled
  }
  return {
    configs: [{
      id: 'config',
      name: '混合配置',
      kind: 'local',
      origin: 'local',
      enabled: true,
      fileName: 'sources.json',
      fetchedAt: '2026-12-26T00:00:00.000Z',
      warnings: [],
      siteCount: 1,
      supportedCount: 1,
      unsupportedCount: 0
    }],
    sites: [site],
    selectedSiteId: site.id,
    preferences: normalizeSourceLibraryPreferences(undefined),
    playbackPreferences: defaultPlaybackPreferences(),
    searchHistory: [],
    playbackHistory: [],
    playback: {
      html5: { available: true, hlsJs: true, formats: ['mp4', 'm3u8'] },
      libmpv: { available: false, planned: true, reason: '测试中不使用播放器' }
    }
  }
}

function renderSidebar(current: AppBootstrap): string {
  return renderToStaticMarkup(createElement(Sidebar, {
    bootstrap: current,
    selectedSiteId: current.selectedSiteId,
    onSelectSite: () => undefined,
    onOpenSettings: () => undefined,
    onOpenVersion: () => undefined,
    onUpdatePreferences: () => undefined,
    onSetSpiderEnabled: () => undefined
  }))
}

function renderBrowse(site: SiteView): string {
  return renderToStaticMarkup(createElement(BrowseView, {
    site,
    categories: [],
    categoriesSupported: true,
    onRetryCategories: () => undefined,
    selectedCategoryId: '',
    categoryFilterUnsupported: false,
    onSelectCategory: () => undefined,
    homeListUnavailable: false,
    latestSupported: true,
    canSearchCurrentSite: true,
    searchHistory: [],
    onFocusSearch: () => undefined,
    onSearch: () => undefined,
    page: null,
    keyword: '',
    loading: false,
    onRetryList: () => undefined,
    onOpenDetail: () => undefined,
    onPageChange: () => undefined,
    onSetSpiderEnabled: () => undefined
  }))
}

describe('Python runtime support UI', () => {
  it('shows a configured and enabled Windows Python source as macOS-only without an authorization action', () => {
    const current = bootstrap('win32', true)
    const availableMarkup = renderSidebar(current)
    expect(availableMarkup).toContain('title="筛选：可用（0）"')
    expect(availableMarkup).toContain('无兼容源，已显示全部')

    const allMarkup = renderSidebar({
      ...current,
      preferences: { ...current.preferences, siteFilterMode: 'all' }
    })
    expect(allMarkup).toContain('data-testid="site-python"')
    expect(allMarkup).toContain('仅 macOS')
    expect(allMarkup).toContain('Python Spider 当前仅支持 macOS')
    expect(allMarkup).not.toContain('Python 待启用')
    expect(allMarkup).not.toContain('data-testid="site-spider-toggle-python"')
  })

  it('keeps the existing macOS source row and authorization action', () => {
    const markup = renderSidebar(bootstrap('darwin', false))
    expect(markup).toContain('data-testid="site-python"')
    expect(markup).toContain('Python 待启用')
    expect(markup).toContain('data-testid="site-spider-toggle-python"')
    expect(markup).not.toContain('仅 macOS')
  })

  it('blocks the Spider panel on Windows even for stale authorized state', () => {
    const markup = renderBrowse(bootstrap('win32', true).sites[0])
    expect(markup).toContain('data-testid="runtime-unsupported-banner"')
    expect(markup).toContain('当前平台不支持：Python 源')
    expect(markup).toContain('Python Spider 当前仅支持 macOS')
    expect(markup).not.toContain('data-testid="spider-enable"')
    expect(markup).not.toContain('明确启用此源')
  })

  it('preserves the macOS Spider authorization panel', () => {
    const markup = renderBrowse(bootstrap('darwin', false).sites[0])
    expect(markup).toContain('data-testid="spider-enable"')
    expect(markup).toContain('明确启用此源')
    expect(markup).not.toContain('data-testid="runtime-unsupported-banner"')
  })
})
