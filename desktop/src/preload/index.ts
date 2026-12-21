/**
 * Preload: exposes a narrow, typed bridge to the renderer. No raw ipcRenderer,
 * no Node APIs, no filesystem or shell access.
 */

import { contextBridge, ipcRenderer } from 'electron'
import {
  AppBootstrap,
  CMSDetailQuery,
  CMSPosterQuery,
  CMSPosterView,
  CMSSearchQuery,
  CMSVideosQuery,
  CacheStatsView,
  IpcResult,
  MacBoxBridge,
  ResolvePlaybackQuery,
  ResolvedPlaybackView,
  ScopedSearchQuery
} from '../shared/ipc'
import type {
  CMSCategory,
  CMSPage,
  CMSVideoDetail,
  PlaybackPreferencesPatch,
  PlaybackProgressInput,
  ScopedSearchResult,
  SourceLibraryPreferencesPatch
} from '../core'

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>
  if (!result || typeof result !== 'object') {
    throw new Error('主进程返回了无效响应')
  }
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const bridge: MacBoxBridge = {
  platform: process.platform,
  bootstrap: () => invoke<AppBootstrap>('macbox:app:bootstrap'),
  addRemoteConfig: (url: string) => invoke<AppBootstrap>('macbox:config:add-remote', url),
  importLocalConfig: () => invoke<AppBootstrap>('macbox:config:import-local'),
  refreshConfigs: () => invoke<AppBootstrap>('macbox:config:refresh'),
  refreshConfig: (configId: string) => invoke<AppBootstrap>('macbox:config:refresh-one', configId),
  setConfigEnabled: (configId: string, enabled: boolean) =>
    invoke<AppBootstrap>('macbox:config:set-enabled', configId, enabled),
  removeConfig: (configId: string) => invoke<AppBootstrap>('macbox:config:remove', configId),
  updatePreferences: (patch: SourceLibraryPreferencesPatch) =>
    invoke<AppBootstrap>('macbox:preferences:update', patch),
  updatePlaybackPreferences: (patch: PlaybackPreferencesPatch) =>
    invoke<AppBootstrap>('macbox:playback:preferences:update', patch),
  recordSearch: (keyword: string) => invoke<AppBootstrap>('macbox:history:search:record', keyword),
  removeSearchHistory: (keyword: string) =>
    invoke<AppBootstrap>('macbox:history:search:remove', keyword),
  clearSearchHistory: () => invoke<AppBootstrap>('macbox:history:search:clear'),
  savePlaybackProgress: (progress: PlaybackProgressInput) =>
    invoke<AppBootstrap>('macbox:history:playback:save', progress),
  removePlaybackHistory: (id: string) => invoke<AppBootstrap>('macbox:history:playback:remove', id),
  clearPlaybackHistory: () => invoke<AppBootstrap>('macbox:history:playback:clear'),
  selectSite: (siteId: string | null) => invoke<AppBootstrap>('macbox:site:select', siteId),
  cmsCategories: (siteId: string) => invoke<CMSCategory[]>('macbox:cms:categories', siteId),
  cmsVideos: (query: CMSVideosQuery) => invoke<CMSPage>('macbox:cms:videos', query),
  cmsSearch: (query: CMSSearchQuery) => invoke<CMSPage>('macbox:cms:search', query),
  cmsSearchScoped: (query: ScopedSearchQuery) =>
    invoke<ScopedSearchResult>('macbox:cms:search-scoped', query),
  cancelScopedSearch: () => invoke<void>('macbox:cms:search-scoped-cancel'),
  cmsDetail: (query: CMSDetailQuery) => invoke<CMSVideoDetail>('macbox:cms:detail', query),
  cmsResolvePlayback: (query: ResolvePlaybackQuery) =>
    invoke<ResolvedPlaybackView>('macbox:cms:resolve-playback', query),
  cmsPoster: (query: CMSPosterQuery) => invoke<CMSPosterView>('macbox:cms:poster', query),
  cacheStats: () => invoke<CacheStatsView>('macbox:cache:stats'),
  clearCache: () => invoke<CacheStatsView>('macbox:cache:clear')
}

contextBridge.exposeInMainWorld('macbox', Object.freeze(bridge))
