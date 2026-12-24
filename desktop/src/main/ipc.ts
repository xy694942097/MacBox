/**
 * Restricted IPC handlers. Every channel validates its payload and resolves
 * the target site from main-process state; the renderer cannot request
 * arbitrary URLs, files or shell commands.
 */

import { BrowserWindow, IpcMainInvokeEvent, dialog, ipcMain, nativeTheme, safeStorage, session } from 'electron'
import * as path from 'node:path'
import { IPC_CHANNELS, IpcResult } from '../shared/ipc'
import {
  BilibiliDanmakuProvider,
  DANMAKU_DISPLAY_AREAS,
  DanmakuSources,
  DandanplayDanmakuProvider,
  DANMAKU_POSITIONS,
  DanmakuQuery,
  danmakuModesFrom,
  danmakuServersFrom,
  type DanmakuPosition,
  PlaybackPreferencesPatch,
  PlaybackProgressInput,
  SourceLibraryPreferencesPatch,
  aggregateScopedSearch,
  buildScopedSearchTargets,
  createFetchHttpClient,
  formatCMSError,
  redactSensitiveText,
  truncateMessage
} from '../core'
import { parseSpiderProxy } from '../core/spiderProxy'
import { CloudAuthManager } from './cloudAuth'
import { CloudMediaRequestAuthorizer } from './cloudMediaRequestAuthorizer'
import { createBundledMediaRemuxService } from './mediaTools'
import { CMSCache } from './cmsCache'
import { EncryptedFileCredentialStore } from './secureCredentialStore'
import { PlaybackResolver } from './playbackResolver'
import { PosterLoader } from './posterLoader'
import { SourceGateway } from './sourceGateway'
import { SourceLocator } from './sourceLocator'
import { setSpiderProxy } from './proxyConfig'
import { createSourceRuntimeServices } from './sourceRuntime'
import { StateStore } from './store'
import { TemporaryPlaybackSessions } from './temporaryPlayback'
import { optionalString, requireFiniteNumber, requireIndex, requirePage, requireString } from './validation'

function ok<T>(value: T): IpcResult<T> {
  return { ok: true, value }
}

function fail(error: unknown): IpcResult<never> {
  const message =
    error instanceof Error
      ? error.message
      : formatCMSError('invalidResponse', String(error))
  return { ok: false, error: message }
}

export function registerIpcHandlers(
  store: StateStore,
  getMainWindow: () => BrowserWindow | null,
  cache: CMSCache
): void {
  setSpiderProxy(store.getPreferences().spiderProxy)
  const sourceServices = createSourceRuntimeServices()
  const sourceLocator = new SourceLocator(store)
  const sourceGateway = new SourceGateway(sourceLocator, cache, sourceServices)
  const posterLoader = new PosterLoader(sourceLocator, cache, sourceServices.posterHttpClient)
  const danmakuHttpClient = createFetchHttpClient({ maxBytes: 4 * 1024 * 1024 })
  const danmaku = new DanmakuSources(
    new BilibiliDanmakuProvider(danmakuHttpClient),
    new DandanplayDanmakuProvider(danmakuHttpClient)
  )
  const applyDanmakuServers = (): void => {
    danmaku.setServers(store.getPlaybackPreferences().danmakuServers)
  }
  applyDanmakuServers()
  const danmakuRequests = new Map<number, AbortController>()
  const scopedSearches = new Map<number, AbortController>()
  const credentialStore = new EncryptedFileCredentialStore(
    path.join(path.dirname(store.getStatePath()), 'credentials'),
    {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plainText) => safeStorage.encryptString(plainText),
      decrypt: (encrypted) => safeStorage.decryptString(Buffer.from(encrypted))
    }
  )
  const cloudAuth = new CloudAuthManager({ httpClient: sourceServices.httpClient, credentialStore })
  const temporaryPlayback = new TemporaryPlaybackSessions()
  const cloudMediaRequests = new CloudMediaRequestAuthorizer(session.defaultSession.webRequest)
  const playbackResolver = new PlaybackResolver({
    locator: sourceLocator,
    services: sourceServices,
    cloudAuth,
    temporaryPlayback,
    cloudMediaRequests,
    mediaRemux: createBundledMediaRemuxService()
  })

  const handle = <T>(channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<T>) => {
    ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<T>> => {
      try {
        const win = getMainWindow()
        if (!win || event.sender.id !== win.webContents.id) {
          throw new Error('拒绝来自未知窗口的请求')
        }
        return ok(await handler(event, ...args))
      } catch (error) {
        const rawMessage = error instanceof Error ? error.message : String(error)
        console.error(`[macbox] IPC ${channel} failed:`, truncateMessage(redactSensitiveText(rawMessage), 300))
        return fail(error)
      }
    })
  }

  handle(IPC_CHANNELS.bootstrap, async () => store.bootstrapPayload())

  handle(IPC_CHANNELS.addRemoteConfig, async (_event, rawUrl, rawAlias) => {
    const url = requireString(rawUrl, '配置地址', 2048)
    const alias = optionalString(rawAlias, 200)
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('请输入有效的 HTTP(S) 配置地址')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('仅支持 HTTP(S) 配置地址')
    }
    await store.addRemoteConfig(url, alias)
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.importLocalConfig, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? getMainWindow()
    if (!win) throw new Error('主窗口不可用')
    const result = await dialog.showOpenDialog(win, {
      title: '导入本地 TVBox 配置',
      properties: ['openFile'],
      filters: [
        { name: 'TVBox 配置 (*.json, *.jsonc, *.txt)', extensions: ['json', 'jsonc', 'txt', 'conf'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) {
      return store.bootstrapPayload()
    }
    await store.importLocalConfig(result.filePaths[0])
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.refreshConfigs, async () => {
    await store.refreshConfigs()
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.refreshConfig, async (_event, configId) => {
    await store.refreshConfig(requireString(configId, '配置 ID', 512))
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.setConfigEnabled, async (_event, configId, enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('启用状态参数无效')
    await store.setConfigEnabled(requireString(configId, '配置 ID', 512), enabled)
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.removeConfig, async (_event, configId) => {
    await store.removeConfig(requireString(configId, '配置 ID', 512))
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.updatePreferences, async (_event, patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('偏好设置参数无效')
    }
    const record = patch as Record<string, unknown>
    const allowed: SourceLibraryPreferencesPatch = {}
    if ('spiderProxy' in record) {
      const proxy = parseSpiderProxy(record.spiderProxy)
      if (!proxy) throw new Error('代理设置无效，请检查协议、地址和端口')
      allowed.spiderProxy = proxy
    }
    if ('sidebarCollapsed' in record) {
      if (typeof record.sidebarCollapsed !== 'boolean') throw new Error('侧栏折叠参数无效')
      allowed.sidebarCollapsed = record.sidebarCollapsed
    }
    for (const key of ['hiddenSiteIds', 'hiddenRepoIds', 'collapsedRepoIds', 'searchSourceIds'] as const) {
      if (key in record) {
        if (!Array.isArray(record[key]) || !(record[key] as unknown[]).every((item) => typeof item === 'string')) {
          throw new Error('偏好设置列表参数无效')
        }
        allowed[key] = record[key] as string[]
      }
    }
    if ('searchScopeMode' in record) {
      if (record.searchScopeMode !== 'follow' && record.searchScopeMode !== 'custom') {
        throw new Error('搜索范围模式参数无效')
      }
      allowed.searchScopeMode = record.searchScopeMode
    }
    if ('siteSelectionMode' in record) {
      if (record.siteSelectionMode !== 'single' && record.siteSelectionMode !== 'all') {
        throw new Error('源选择模式参数无效')
      }
      allowed.siteSelectionMode = record.siteSelectionMode
    }
    if ('sortMode' in record) {
      if (typeof record.sortMode !== 'string') throw new Error('排序设置参数无效')
      allowed.sortMode = record.sortMode as SourceLibraryPreferencesPatch['sortMode']
    }
    if ('siteFilterMode' in record) {
      if (typeof record.siteFilterMode !== 'string') throw new Error('筛选设置参数无效')
      allowed.siteFilterMode = record.siteFilterMode as SourceLibraryPreferencesPatch['siteFilterMode']
    }
    if ('appearanceMode' in record) {
      if (typeof record.appearanceMode !== 'string') throw new Error('外观设置参数无效')
      allowed.appearanceMode = record.appearanceMode as SourceLibraryPreferencesPatch['appearanceMode']
    }
    if ('accentTheme' in record) {
      if (typeof record.accentTheme !== 'string') throw new Error('主题色设置参数无效')
      allowed.accentTheme = record.accentTheme as SourceLibraryPreferencesPatch['accentTheme']
    }
    if ('configAliases' in record) {
      const value = record.configAliases
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('配置别名参数无效')
      for (const [configId, alias] of Object.entries(value as Record<string, unknown>)) {
        if (configId.trim().length === 0 || configId.length > 1024 || typeof alias !== 'string' || alias.length > 200) {
          throw new Error('配置别名参数无效')
        }
      }
      allowed.configAliases = value as Record<string, string>
    }
    if ('siteOrderByRepo' in record) {
      const value = record.siteOrderByRepo
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('手动排序参数无效')
      for (const [configId, ids] of Object.entries(value as Record<string, unknown>)) {
        if (!Array.isArray(ids) || !ids.every((item) => typeof item === 'string')) {
          throw new Error('手动排序参数无效')
        }
        if (configId.length > 512) throw new Error('手动排序参数无效')
      }
      allowed.siteOrderByRepo = value as Record<string, string[]>
    }
    await store.updatePreferences(allowed)
    if (allowed.spiderProxy) setSpiderProxy(store.getPreferences().spiderProxy)
    nativeTheme.themeSource = store.getPreferences().appearanceMode
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.updatePlaybackPreferences, async (_event, patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('播放偏好参数无效')
    }
    const record = patch as Record<string, unknown>
    const allowed: PlaybackPreferencesPatch = {}
    if ('playbackRate' in record) {
      allowed.playbackRate = requireFiniteNumber(record.playbackRate, '倍速', 0.25, 4)
    }
    if ('volume' in record) {
      allowed.volume = requireFiniteNumber(record.volume, '音量', 0, 1)
    }
    if ('muted' in record) {
      if (typeof record.muted !== 'boolean') throw new Error('静音参数无效')
      allowed.muted = record.muted
    }
    if ('forwardBufferSeconds' in record) {
      allowed.forwardBufferSeconds = requireFiniteNumber(record.forwardBufferSeconds, '提前缓冲秒数', 10, 120)
    }
    if ('danmakuEnabled' in record) {
      if (typeof record.danmakuEnabled !== 'boolean') throw new Error('弹幕开关参数无效')
      allowed.danmakuEnabled = record.danmakuEnabled
    }
    if ('danmakuOpacity' in record) {
      allowed.danmakuOpacity = requireFiniteNumber(record.danmakuOpacity, '弹幕不透明度', 0.1, 1)
    }
    if ('danmakuFontScale' in record) {
      allowed.danmakuFontScale = requireFiniteNumber(record.danmakuFontScale, '弹幕字号', 0.7, 1.6)
    }
    if ('danmakuSpeed' in record) {
      allowed.danmakuSpeed = requireFiniteNumber(record.danmakuSpeed, '弹幕速度', 0.5, 2)
    }
    if ('danmakuDisplayArea' in record) {
      if (!(DANMAKU_DISPLAY_AREAS as readonly number[]).includes(record.danmakuDisplayArea as number)) {
        throw new Error('弹幕显示区域参数无效')
      }
      allowed.danmakuDisplayArea = record.danmakuDisplayArea as number
    }
    if ('danmakuPosition' in record) {
      if (!DANMAKU_POSITIONS.includes(record.danmakuPosition as DanmakuPosition)) {
        throw new Error('弹幕显示位置参数无效')
      }
      allowed.danmakuPosition = record.danmakuPosition as DanmakuPosition
    }
    if ('danmakuBlockedModes' in record) {
      // Incoming patches must name known types only; loading older stored data is more lenient.
      const modes = danmakuModesFrom(record.danmakuBlockedModes)
      const requested = record.danmakuBlockedModes
      if (!modes || !Array.isArray(requested) || modes.length !== requested.length) {
        throw new Error('弹幕类型参数无效')
      }
      allowed.danmakuBlockedModes = modes
    }
    if ('danmakuServers' in record) {
      const servers = danmakuServersFrom(record.danmakuServers)
      const requested = record.danmakuServers
      if (!servers || !Array.isArray(requested) || servers.length !== requested.length) {
        throw new Error('弹幕接口地址无效：每行填写一个 http/https 地址')
      }
      allowed.danmakuServers = servers
    }
    await store.updatePlaybackPreferences(allowed)
    applyDanmakuServers()
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.recordSearch, async (_event, keyword) => {
    await store.recordSearch(requireString(keyword, '搜索关键词', 200))
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.removeSearchHistory, async (_event, keyword) => {
    await store.removeSearchHistory(requireString(keyword, '搜索关键词', 200))
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.clearSearchHistory, async () => {
    await store.clearSearchHistory()
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.savePlaybackProgress, async (_event, progress) => {
    if (!progress || typeof progress !== 'object' || Array.isArray(progress)) {
      throw new Error('播放进度参数无效')
    }
    const record = progress as Record<string, unknown>
    if (record.ended !== undefined && typeof record.ended !== 'boolean') {
      throw new Error('播放结束状态无效')
    }
    const input: PlaybackProgressInput = {
      siteId: requireString(record.siteId, '源 ID', 1024),
      siteName: requireString(record.siteName, '源名称', 300),
      videoId: requireString(record.videoId, '影片 ID', 200),
      videoTitle: requireString(record.videoTitle, '影片名称', 300),
      sourceIndex: requireIndex(record.sourceIndex, '线路'),
      sourceName: requireString(record.sourceName, '线路名称', 300),
      episodeIndex: requireIndex(record.episodeIndex, '选集'),
      episodeTitle: requireString(record.episodeTitle, '选集名称', 300),
      positionSeconds: requireFiniteNumber(record.positionSeconds, '播放位置', 0, 365 * 24 * 3600),
      durationSeconds: requireFiniteNumber(record.durationSeconds, '媒体时长', 0, 365 * 24 * 3600)
    }
    if (record.ended === true) input.ended = true
    await store.savePlaybackProgress(input)
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.removePlaybackHistory, async (_event, id) => {
    await store.removePlaybackHistory(requireString(id, '播放记录 ID', 4096))
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.clearPlaybackHistory, async () => {
    await store.clearPlaybackHistory()
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.selectSite, async (_event, siteId) => {
    if (siteId === null || siteId === undefined) {
      await store.selectSite(null)
    } else {
      await store.selectSite(requireString(siteId, '源 ID', 1024))
    }
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.setSpiderEnabled, async (_event, siteId, enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('Spider 启用状态参数无效')
    await store.setSpiderEnabled(requireString(siteId, '源 ID', 1024), enabled)
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.cmsCategories, async (_event, siteId) => {
    return sourceGateway.categories(requireString(siteId, '源 ID', 1024))
  })

  handle(IPC_CHANNELS.cmsVideos, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    return sourceGateway.videos({
      siteId: requireString(record.siteId, '源 ID', 1024),
      categoryId: record.categoryId,
      page: record.page
    })
  })

  handle(IPC_CHANNELS.cmsSearch, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    return sourceGateway.search({
      siteId: requireString(record.siteId, '源 ID', 1024),
      keyword: record.keyword,
      page: record.page
    })
  })

  handle(IPC_CHANNELS.cmsSearchScoped, async (event, query) => {
    if (!query || typeof query !== 'object' || Array.isArray(query)) throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    if (!Array.isArray(record.sourceIds) || record.sourceIds.length === 0) {
      throw new Error('请选择至少一个搜索源')
    }
    const sourceIds = [...new Set(record.sourceIds.map((id) => requireString(id, '源 ID', 1024)))]
    if (sourceIds.length > 100) throw new Error('搜索源数量过多')
    const keyword = requireString(record.keyword, '搜索关键词', 200)
    const page = requirePage(record.page)

    scopedSearches.get(event.sender.id)?.abort()
    const controller = new AbortController()
    scopedSearches.set(event.sender.id, controller)
    const abortOnDestroy = (): void => controller.abort()
    event.sender.once('destroyed', abortOnDestroy)
    try {
      const bootstrap = store.bootstrapPayload()
      const { sources, repositories } = store.scopedSearchInputs(bootstrap.sites)
      const currentRepositoryConfigId = bootstrap.sites.find(
        (site) => site.id === bootstrap.selectedSiteId
      )?.configId
      // The current warehouse is trusted main-process state, never a renderer argument.
      const targets = buildScopedSearchTargets(sourceIds, currentRepositoryConfigId, sources, repositories)
      if (targets.length === 0) throw new Error('当前配置的所选源不可搜索')
      return await aggregateScopedSearch({
        targets,
        keyword,
        page,
        signal: controller.signal,
        search: async (target, signal) => sourceGateway.search({
          siteId: target.repositoryId,
          keyword,
          page
        }, signal)
      })
    } finally {
      event.sender.removeListener('destroyed', abortOnDestroy)
      if (scopedSearches.get(event.sender.id) === controller) scopedSearches.delete(event.sender.id)
    }
  })

  handle(IPC_CHANNELS.cancelScopedSearch, async (event) => {
    scopedSearches.get(event.sender.id)?.abort()
    scopedSearches.delete(event.sender.id)
  })

  handle(IPC_CHANNELS.cmsDetail, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    return sourceGateway.detail({
      siteId: requireString(record.siteId, '源 ID', 1024),
      videoId: record.videoId,
      videoName: typeof record.videoName === 'string' ? record.videoName.trim().slice(0, 512) : undefined
    })
  })

  handle(IPC_CHANNELS.cmsResolvePlayback, async (event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    return playbackResolver.resolve({
      siteId: requireString(record.siteId, '源 ID', 1024),
      rawUrl: requireString(record.rawUrl, '选集地址', 4096),
      flag: record.flag,
      videoId: record.videoId
    }, event.sender)
  })

  handle(IPC_CHANNELS.cmsClearSpiderPlayback, async (event) => {
    playbackResolver.clear(event.sender.id)
  })

  handle(IPC_CHANNELS.cloudCleanupTemporaryPlayback, async (_event, sessionID) => {
    return playbackResolver.cleanupTemporaryPlayback(requireString(sessionID, '临时播放会话 ID', 128))
  })

  handle(IPC_CHANNELS.cmsPoster, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    return posterLoader.load(requireString(record.siteId, '源 ID', 1024), record.url)
  })

  handle(IPC_CHANNELS.danmakuLoad, async (event, rawQuery) => {
    if (!rawQuery || typeof rawQuery !== 'object' || Array.isArray(rawQuery)) throw new Error('弹幕查询参数无效')
    const record = rawQuery as Record<string, unknown>
    const episodeNumber = requireFiniteNumber(record.episodeNumber, '选集', 1, 10000)
    if (!Number.isInteger(episodeNumber)) throw new Error('弹幕匹配选集必须是整数')
    const query: DanmakuQuery = {
      title: requireString(record.title, '影片名称', 300),
      episodeNumber
    }
    const episodeTitle = optionalString(record.episodeTitle, 300)
    const keyword = optionalString(record.keyword, 100)
    if (episodeTitle) query.episodeTitle = episodeTitle
    if (keyword) query.keyword = keyword

    // One public-source request chain per window. Episode changes and teardown
    // abort all obsolete network work before it can reach the renderer.
    danmakuRequests.get(event.sender.id)?.abort()
    const controller = new AbortController()
    danmakuRequests.set(event.sender.id, controller)
    const abortOnDestroy = (): void => controller.abort()
    event.sender.once('destroyed', abortOnDestroy)
    try {
      return await danmaku.load(query, controller.signal)
    } finally {
      event.sender.removeListener('destroyed', abortOnDestroy)
      if (danmakuRequests.get(event.sender.id) === controller) danmakuRequests.delete(event.sender.id)
    }
  })

  handle(IPC_CHANNELS.danmakuCancel, async (event) => {
    danmakuRequests.get(event.sender.id)?.abort()
    danmakuRequests.delete(event.sender.id)
  })

  handle(IPC_CHANNELS.cacheStats, async () => cache.getStats())

  handle(IPC_CHANNELS.clearCache, async () => {
    await cache.clear()
    return cache.getStats()
  })

  handle(IPC_CHANNELS.cloudAuthStatus, async () => cloudAuth.getStatus())
  handle(IPC_CHANNELS.cloudQuarkQrStart, async () => cloudAuth.startQuarkQrLogin())
  handle(IPC_CHANNELS.cloudQuarkQrPoll, async () => cloudAuth.pollQuarkQrLogin())
  handle(IPC_CHANNELS.cloudQuarkQrCancel, async () => cloudAuth.cancelQuarkQrLogin())
  handle(IPC_CHANNELS.cloudQuarkLogout, async () => cloudAuth.logoutQuark())
  handle(IPC_CHANNELS.cloudAliyunQrStart, async () => cloudAuth.startAliyunQrLogin())
  handle(IPC_CHANNELS.cloudAliyunQrPoll, async () => cloudAuth.pollAliyunQrLogin())
  handle(IPC_CHANNELS.cloudAliyunQrCancel, async () => cloudAuth.cancelAliyunQrLogin())
  handle(IPC_CHANNELS.cloudAliyunLogout, async () => cloudAuth.logoutAliyun())
}
