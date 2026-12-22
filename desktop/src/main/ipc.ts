/**
 * Restricted IPC handlers. Every channel validates its payload and resolves
 * the target site from main-process state; the renderer cannot request
 * arbitrary URLs, files or shell commands.
 */

import { BrowserWindow, IpcMainInvokeEvent, dialog, ipcMain, nativeTheme, safeStorage, session } from 'electron'
import * as path from 'node:path'
import { IPC_CHANNELS, IpcResult, ResolvedPlaybackView } from '../shared/ipc'
import {
  CMSClient,
  BilibiliDanmakuProvider,
  DanmakuQuery,
  CloudDrivePlaybackOptions,
  PlaybackPreferencesPatch,
  PlaybackProgressInput,
  SourceLibraryPreferencesPatch,
  WoggClient,
  aggregateScopedSearch,
  buildHttpRequest,
  buildScopedSearchTargets,
  cloudPreviewNotice,
  cloudProviderLabel,
  createFetchHttpClient,
  formatCMSError,
  mediaFormatForCloudPlayback,
  redactSensitiveText,
  truncateMessage
} from '../core'
import { AliyunTransferChallenges } from './aliyunTransferChallenges'
import { DEFAULT_POSTER_MAX_BYTES, isAllowedPosterContentType } from './cache'
import { CloudAuthManager } from './cloudAuth'
import { CloudMediaRequestAuthorizer } from './cloudMediaRequestAuthorizer'
import { AliyunTransferConfirmationRequiredError } from '../core/aliyunClient'
import { CMSCache, normalizePosterURL } from './cmsCache'
import { CMSCategoryFilterFallback } from './categoryFilterFallback'
import { EncryptedFileCredentialStore } from './secureCredentialStore'
import { HuyaClient, huyaCategories } from '../core/huya'
import { JSSpiderService, type JSSpiderTarget } from './jsSpider'
import { CspSpiderService, type CspSpiderTarget } from './cspSpider'
import { sniffSpiderPlayback } from './spiderSniffer'
import {
  beginSpiderPlaybackResolution,
  clearSpiderPlaybackHeaders,
  destroySpiderPlaybackHeaders,
  registerSpiderPlaybackHeaders,
  resolveSpiderPlaybackProxyURL
} from './spiderPlaybackHeaders'
import { StateStore } from './store'
import { TemporaryPlaybackSessions } from './temporaryPlayback'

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

function requireString(value: unknown, name: string, maxLength = 2048): string {
  if (typeof value !== 'string') throw new Error(`参数 ${name} 无效`)
  const trimmed = value.trim()
  if (trimmed === '') throw new Error(`参数 ${name} 不能为空`)
  if (trimmed.length > maxLength) throw new Error(`参数 ${name} 过长`)
  return trimmed
}

function requirePage(value: unknown): number {
  const page = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(page)) return 1
  return Math.min(100000, Math.max(1, Math.trunc(page)))
}

function optionalString(value: unknown, maxLength = 200): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error('参数无效')
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (trimmed.length > maxLength) throw new Error('参数过长')
  return trimmed
}

function requireFiniteNumber(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`参数 ${name} 无效`)
  }
  return value
}

function requireIndex(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10000) {
    throw new Error(`参数 ${name} 无效`)
  }
  return value
}

export function registerIpcHandlers(
  store: StateStore,
  getMainWindow: () => BrowserWindow | null,
  cache: CMSCache
): void {
  const httpClient = createFetchHttpClient()
  const posterHttpClient = createFetchHttpClient({ maxBytes: DEFAULT_POSTER_MAX_BYTES })
  const huya = new HuyaClient(createFetchHttpClient({
    fetchImpl: (url, init) => fetch(url, { ...init, redirect: 'error', credentials: 'omit' })
  }))
  const cms = new CMSClient(httpClient)
  const danmaku = new BilibiliDanmakuProvider(createFetchHttpClient({ maxBytes: 4 * 1024 * 1024 }))
  const danmakuRequests = new Map<number, AbortController>()
  const wogg = new WoggClient(httpClient)
  const jsSpider = new JSSpiderService({ sniffer: sniffSpiderPlayback })
  const cspSpider = new CspSpiderService({ sniffer: sniffSpiderPlayback })
  const scopedSearches = new Map<number, AbortController>()
  const monitoredSpiderSenders = new WeakSet<IpcMainInvokeEvent['sender']>()
  function beginSpiderPlayback(event: IpcMainInvokeEvent): number {
    if (!monitoredSpiderSenders.has(event.sender)) {
      monitoredSpiderSenders.add(event.sender)
      event.sender.once('destroyed', () => destroySpiderPlaybackHeaders(event.sender.id))
    }
    return beginSpiderPlaybackResolution(event.sender.id)
  }
  const credentialStore = new EncryptedFileCredentialStore(
    path.join(path.dirname(store.getStatePath()), 'credentials'),
    {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plainText) => safeStorage.encryptString(plainText),
      decrypt: (encrypted) => safeStorage.decryptString(Buffer.from(encrypted))
    }
  )
  const cloudAuth = new CloudAuthManager({ httpClient, credentialStore })
  const temporaryPlayback = new TemporaryPlaybackSessions()
  const cloudMediaRequests = new CloudMediaRequestAuthorizer(session.defaultSession.webRequest)
  const aliyunTransferChallenges = new AliyunTransferChallenges()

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

  const resolveSite = (siteId: string) => {
    const found = store.findSite(siteId)
    if (!found) throw new Error('源不存在或已失效，请刷新仓配置')
    return found.site
  }

  const resolveAppleCMSBaseURL = (siteId: string): string => {
    const site = resolveSite(siteId)
    if (site.compatibility.kind === 'appleCMSJSON') {
      return site.compatibility.baseURL
    }
    if (site.compatibility.kind === 'woggCloud') {
      throw new Error('该源是玩偶哥哥云盘聚合源，请使用搜索/详情接口')
    }
    if (site.compatibility.kind === 'huyaLive') throw new Error('虎牙直播仅支持分类浏览和房间播放')
    if (site.compatibility.kind === 'jsSpider') throw new Error('JS Spider 请使用隔离 Spider 接口')
    if (site.compatibility.kind === 'androidSpider') throw new Error('Android Spider 请使用独立 helper 接口')
    throw new Error(site.compatibility.reason.message)
  }

  const resolveWoggSiteId = (siteId: string): string => {
    const site = resolveSite(siteId)
    if (site.compatibility.kind !== 'woggCloud') {
      throw new Error('当前源不是玩偶哥哥云盘聚合源')
    }
    return siteId
  }

  const resolveJSSpiderTarget = (siteId: string): JSSpiderTarget => {
    const found = store.findSite(siteId)
    if (!found || found.site.compatibility.kind !== 'jsSpider') {
      throw new Error('当前源不是 JS Spider')
    }
    if (!store.isSpiderEnabled(siteId)) {
      throw new Error('该 JS Spider 尚未启用；请在源列表中明确启用后才会加载远程脚本')
    }
    const target: JSSpiderTarget = {
      siteId,
      name: found.site.name,
      api: found.site.api,
      ext: found.site.ext
    }
    if (found.config.url) target.configURL = found.config.url
    if (found.config.sourcePath) target.configPath = found.config.sourcePath
    return target
  }

  const resolveCspSpiderTarget = (siteId: string): CspSpiderTarget => {
    const found = store.findSite(siteId)
    if (!found || found.site.compatibility.kind !== 'androidSpider') {
      throw new Error('当前源不是 Android Spider')
    }
    if (!store.isSpiderEnabled(siteId)) {
      throw new Error('该 Android Spider 尚未启用；请明确授权后才会下载或执行远程 DEX')
    }
    const target: CspSpiderTarget = {
      siteId,
      name: found.site.name,
      api: found.site.api,
      jar: found.site.jar,
      spider: found.site.spider,
      ext: found.site.ext
    }
    if (found.config.url) target.configURL = found.config.url
    if (found.config.sourcePath) target.configPath = found.config.sourcePath
    return target
  }

  const spiderCacheKey = (siteId: string): string => `spider:${siteId}`
  const categoryFilterFallback = new CMSCategoryFilterFallback()

  const cacheThenLoad = async <T>(
    read: () => Promise<T | undefined>,
    write: (value: T) => Promise<boolean>,
    load: () => Promise<T>
  ): Promise<T> => {
    try {
      const cached = await read()
      if (cached !== undefined) return cached
    } catch {
      // Cache reads must never break a live request.
    }
    const value = await load()
    try {
      await write(value)
    } catch {
      // Cache writes must never break a live response.
    }
    return value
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
      if (![0.25, 0.5, 1].includes(record.danmakuDisplayArea as number)) throw new Error('弹幕显示区域参数无效')
      allowed.danmakuDisplayArea = record.danmakuDisplayArea as number
    }
    await store.updatePlaybackPreferences(allowed)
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
    const id = requireString(siteId, '源 ID', 1024)
    const site = resolveSite(id)
    if (site.compatibility.kind === 'huyaLive') return huyaCategories
    if (site.compatibility.kind === 'woggCloud') return []
    if (site.compatibility.kind === 'jsSpider') {
      const key = spiderCacheKey(id)
      return cacheThenLoad(
        () => cache.getCategories(key),
        (value) => cache.setCategories(key, value),
        () => jsSpider.categories(resolveJSSpiderTarget(id))
      )
    }
    if (site.compatibility.kind === 'androidSpider') {
      const key = spiderCacheKey(id)
      return cacheThenLoad(
        () => cache.getCategories(key),
        (value) => cache.setCategories(key, value),
        () => cspSpider.categories(resolveCspSpiderTarget(id))
      )
    }
    const baseURL = resolveAppleCMSBaseURL(id)
    return cacheThenLoad(
      () => cache.getCategories(baseURL),
      (value) => cache.setCategories(baseURL, value),
      () => cms.fetchCategories(baseURL)
    )
  })

  handle(IPC_CHANNELS.cmsVideos, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    const site = resolveSite(requireString(record.siteId, '源 ID', 1024))
    if (site.compatibility.kind === 'woggCloud') {
      throw new Error('玩偶哥哥源仅支持搜索，不支持分类列表浏览')
    }
    const categoryId = optionalString(record.categoryId, 200)
    const page = requirePage(record.page)
    if (site.compatibility.kind === 'huyaLive') return huya.fetchVideos(categoryId, page)
    if (site.compatibility.kind === 'jsSpider') {
      const siteId = requireString(record.siteId, '源 ID', 1024)
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => cache.getVideos(key, categoryId, page),
        (value) => cache.setVideos(key, categoryId, page, value),
        () => jsSpider.videos(resolveJSSpiderTarget(siteId), categoryId, page)
      )
    }
    if (site.compatibility.kind === 'androidSpider') {
      const siteId = requireString(record.siteId, '源 ID', 1024)
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => cache.getVideos(key, categoryId, page),
        (value) => cache.setVideos(key, categoryId, page, value),
        () => cspSpider.videos(resolveCspSpiderTarget(siteId), categoryId, page)
      )
    }
    const baseURL = resolveAppleCMSBaseURL(requireString(record.siteId, '源 ID', 1024))
    return categoryFilterFallback.load(baseURL, categoryId, page, (requestedCategoryId, requestedPage) =>
      cacheThenLoad(
        () => cache.getVideos(baseURL, requestedCategoryId, requestedPage),
        (value) => cache.setVideos(baseURL, requestedCategoryId, requestedPage, value),
        () => cms.fetchVideos(baseURL, requestedCategoryId, requestedPage)
      )
    )
  })

  handle(IPC_CHANNELS.cmsSearch, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    const siteId = requireString(record.siteId, '源 ID', 1024)
    const site = resolveSite(siteId)
    const keyword = requireString(record.keyword, '搜索关键词', 200)
    const page = requirePage(record.page)
    if (site.compatibility.kind === 'huyaLive') {
      return huya.search(keyword, page)
    }
    if (site.compatibility.kind === 'woggCloud') {
      return wogg.search(keyword)
    }
    if (site.compatibility.kind === 'jsSpider') {
      const key = spiderCacheKey(siteId)
      const page = requirePage(record.page)
      return cacheThenLoad(
        () => cache.getSearch(key, keyword, page),
        (value) => cache.setSearch(key, keyword, page, value),
        () => jsSpider.search(resolveJSSpiderTarget(siteId), keyword, page)
      )
    }
    if (site.compatibility.kind === 'androidSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => cache.getSearch(key, keyword, page),
        (value) => cache.setSearch(key, keyword, page, value),
        () => cspSpider.search(resolveCspSpiderTarget(siteId), keyword, page)
      )
    }
    const baseURL = resolveAppleCMSBaseURL(siteId)
    return cacheThenLoad(
      () => cache.getSearch(baseURL, keyword, page),
      (value) => cache.setSearch(baseURL, keyword, page, value),
      () => cms.search(baseURL, keyword, page)
    )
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
      const { sources, repositories } = store.scopedSearchInputs()
      const bootstrap = store.bootstrapPayload()
      const currentRepositoryConfigId = bootstrap.sites.find(
        (site) => site.id === bootstrap.selectedSiteId
      )?.configId
      // The current warehouse is trusted main-process state, never a renderer argument.
      const targets = buildScopedSearchTargets(sourceIds, currentRepositoryConfigId, sources, repositories)
      if (targets.length === 0) throw new Error('当前仓的所选源不可搜索')
      return await aggregateScopedSearch({
        targets,
        keyword,
        page,
        signal: controller.signal,
        search: async (target, signal) => {
          const site = resolveSite(target.repositoryId)
          if (site.compatibility.kind === 'woggCloud') return wogg.search(keyword, signal)
          // Public Huya room search; results are not cached because rooms change constantly.
          if (site.compatibility.kind === 'huyaLive') return huya.search(keyword, page)
          if (site.compatibility.kind === 'jsSpider') {
            const key = spiderCacheKey(target.repositoryId)
            return cacheThenLoad(
              () => cache.getSearch(key, keyword, page),
              (value) => cache.setSearch(key, keyword, page, value),
              () => jsSpider.search(resolveJSSpiderTarget(target.repositoryId), keyword, page, signal)
            )
          }
          if (site.compatibility.kind === 'androidSpider') {
            const key = spiderCacheKey(target.repositoryId)
            return cacheThenLoad(
              () => cache.getSearch(key, keyword, page),
              (value) => cache.setSearch(key, keyword, page, value),
              () => cspSpider.search(resolveCspSpiderTarget(target.repositoryId), keyword, page, signal)
            )
          }
          const baseURL = resolveAppleCMSBaseURL(target.repositoryId)
          return cacheThenLoad(
            () => cache.getSearch(baseURL, keyword, page),
            (value) => cache.setSearch(baseURL, keyword, page, value),
            () => cms.search(baseURL, keyword, page, signal)
          )
        }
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
    const siteId = requireString(record.siteId, '源 ID', 1024)
    const site = resolveSite(siteId)
    const videoId = requireString(record.videoId, '影片 ID', 200)
    if (site.compatibility.kind === 'huyaLive') return huya.fetchDetail(videoId)
    if (site.compatibility.kind === 'woggCloud') {
      return wogg.fetchDetail(videoId)
    }
    if (site.compatibility.kind === 'jsSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => cache.getDetail(key, videoId),
        (value) => cache.setDetail(key, videoId, value),
        () => jsSpider.detail(resolveJSSpiderTarget(siteId), videoId)
      )
    }
    if (site.compatibility.kind === 'androidSpider') {
      const key = spiderCacheKey(siteId)
      return cacheThenLoad(
        () => cache.getDetail(key, videoId),
        (value) => cache.setDetail(key, videoId, value),
        () => cspSpider.detail(resolveCspSpiderTarget(siteId), videoId)
      )
    }
    const baseURL = resolveAppleCMSBaseURL(siteId)
    return cacheThenLoad(
      () => cache.getDetail(baseURL, videoId),
      (value) => cache.setDetail(baseURL, videoId, value),
      () => cms.fetchDetail(baseURL, videoId)
    )
  })

  handle(IPC_CHANNELS.cmsResolvePlayback, async (event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    const siteId = requireString(record.siteId, '源 ID', 1024)
    const rawUrl = requireString(record.rawUrl, '选集地址', 4096)
    const site = resolveSite(siteId)
    const playbackGeneration = beginSpiderPlayback(event)
    if (site.compatibility.kind === 'jsSpider') {
      const flag = optionalString(record.flag, 300) ?? ''
      const videoId = optionalString(record.videoId, 200)
      const playback = await jsSpider.play(resolveJSSpiderTarget(siteId), flag, rawUrl, videoId)
      registerSpiderPlaybackHeaders(event.sender.id, playbackGeneration, playback.url, playback.headers)
      const view: ResolvedPlaybackView = {
        provider: 'jsSpider',
        url: await resolveSpiderPlaybackProxyURL(event.sender.id, playbackGeneration),
        format: playback.format,
        qualityLabel: 'Spider 解析',
        officialPreviewNotice: ''
      }
      return { type: 'playback' as const, playback: view }
    }
    if (site.compatibility.kind === 'androidSpider') {
      const flag = optionalString(record.flag, 300) ?? ''
      const videoId = optionalString(record.videoId, 200)
      const playback = await cspSpider.play(resolveCspSpiderTarget(siteId), flag, rawUrl, videoId)
      registerSpiderPlaybackHeaders(event.sender.id, playbackGeneration, playback.url, playback.headers)
      const view: ResolvedPlaybackView = {
        provider: 'androidSpider',
        url: await resolveSpiderPlaybackProxyURL(event.sender.id, playbackGeneration),
        format: playback.format,
        qualityLabel: 'Android Spider 解析',
        officialPreviewNotice: ''
      }
      return { type: 'playback' as const, playback: view }
    }
    if (site.compatibility.kind === 'huyaLive') {
      // The temporary line URL is resolved here and only kept in renderer memory.
      const resolved = await huya.resolvePlayback(rawUrl)
      const view: ResolvedPlaybackView = {
        provider: 'huya',
        url: resolved.url,
        format: resolved.format,
        qualityLabel: resolved.qualityLabel,
        isLive: resolved.isLive,
        officialPreviewNotice: ''
      }
      return { type: 'playback' as const, playback: view }
    }
    resolveWoggSiteId(siteId)
    if (!rawUrl.toLowerCase().startsWith('wogg://')) {
      throw new Error('仅支持解析玩偶哥哥云盘选集地址')
    }
    const options: CloudDrivePlaybackOptions = rawUrl.toLowerCase().startsWith('wogg://quark/')
      ? await cloudAuth.getQuarkPlaybackOptions()
      : await cloudAuth.getAliyunPlaybackOptions()
    try {
      const info = await wogg.resolveEpisodePlayback(rawUrl, options)
      return { type: 'playback' as const, playback: presentPlayback(info) }
    } catch (error) {
      if (!(error instanceof AliyunTransferConfirmationRequiredError)) throw error
      return {
        type: 'confirmationRequired' as const,
        challenge: aliyunTransferChallenges.create(event.sender.id, siteId, rawUrl, error.shareID, error.file)
      }
    }
  })

  handle(IPC_CHANNELS.cmsClearSpiderPlayback, async (event) => {
    clearSpiderPlaybackHeaders(event.sender.id)
  })

  function presentPlayback(info: import('../core').CloudDrivePlaybackInfo): ResolvedPlaybackView {
    const temporaryView = temporaryPlayback.register(info)
    if (temporaryView && info.mediaRequestHeaders) {
      try {
        cloudMediaRequests.authorize(temporaryView.sessionID, info.url, info.mediaRequestHeaders)
      } catch (error) {
        void temporaryPlayback.cleanup(temporaryView.sessionID).catch(() => undefined)
        throw error
      }
    }
    const format = mediaFormatForCloudPlayback(info)
    const display = cloudProviderLabel(info.provider)
    const qualityLabel =
      info.qualityLabel ||
      (info.width && info.height
        ? `${info.width}×${info.height}`
        : `${display}在线播放`)
    const view: ResolvedPlaybackView = {
      provider: info.provider,
      url: info.url,
      format,
      qualityLabel,
      officialPreviewNotice: info.notice ?? cloudPreviewNotice(info.provider)
    }
    if (info.resolution !== undefined) view.resolution = info.resolution
    if (info.width !== undefined) view.width = info.width
    if (info.height !== undefined) view.height = info.height
    if (info.duration !== undefined) view.duration = info.duration
    if (info.size !== undefined) view.size = info.size
    if (info.codec !== undefined) view.codec = info.codec
    if (info.right !== undefined) view.right = info.right
    if (info.transcodingStatus !== undefined) view.transcodingStatus = info.transcodingStatus
    if (temporaryView !== undefined) view.temporaryPlayback = temporaryView
    return view
  }

  handle(IPC_CHANNELS.cloudConfirmAliyunTransfer, async (event, query) => {
    if (!query || typeof query !== 'object') throw new Error('确认参数无效')
    const record = query as Record<string, unknown>
    const challengeID = requireString(record.challengeID, '确认 ID', 128)
    const siteId = requireString(record.siteId, '源 ID', 1024)
    const rawUrl = requireString(record.rawUrl, '选集地址', 4096)
    resolveWoggSiteId(siteId)
    let playback: ResolvedPlaybackView | undefined
    await aliyunTransferChallenges.confirm(event.sender.id, { challengeID, siteId, rawUrl }, async (transfer) => {
      // Only main owns the exact IDs and credentials. No renderer-provided file
      // ID, drive ID, path or boolean can authorize or retarget this write.
      if (!transfer.file.driveID) throw new Error('文件身份信息不完整，未创建副本')
      const options = await cloudAuth.getAliyunPlaybackOptions()
      if (!options?.ownDriveID || !options.accessToken) throw new Error('阿里云盘登录已失效，未创建副本，请重新登录')
      const info = await wogg.resolveEpisodePlayback(rawUrl, {
        ...options,
        temporaryTransfer: {
          confirmed: true,
          shareID: transfer.shareID,
          fileID: transfer.file.fileID,
          driveID: transfer.file.driveID,
          fileName: transfer.file.fileName,
          size: transfer.file.size ?? 0
        }
      })
      playback = presentPlayback(info)
    })
    if (!playback) throw new Error('未获得播放地址')
    return playback
  })

  handle(IPC_CHANNELS.cloudCancelAliyunTransfer, async (event, challengeID) => {
    aliyunTransferChallenges.cancel(event.sender.id, requireString(challengeID, '确认 ID', 128))
  })

  handle(IPC_CHANNELS.cloudCleanupTemporaryPlayback, async (_event, sessionID) => {
    const id = requireString(sessionID, '临时播放会话 ID', 128)
    try {
      return await temporaryPlayback.cleanup(id)
    } finally {
      cloudMediaRequests.revoke(id)
    }
  })

  handle(IPC_CHANNELS.cmsPoster, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    const siteId = requireString(record.siteId, '源 ID', 1024)
    const baseURL =
      resolveSite(siteId).compatibility.kind === 'jsSpider'
        ? spiderCacheKey(siteId)
        : resolveAppleCMSBaseURL(siteId)
    const rawURL = requireString(record.url, '海报地址', 4096)
    const normalized = normalizePosterURL(rawURL)
    if (!normalized) throw new Error('海报地址无效')
    if (!cache.isAllowedPosterURL(baseURL, normalized)) {
      throw new Error('海报地址不属于当前源返回的数据')
    }
    const cached = await cache.getPoster(baseURL, normalized)
    if (cached) {
      return { dataURL: `data:${cached.contentType};base64,${cached.bytes.toString('base64')}` }
    }
    const request = buildHttpRequest(normalized, 15_000)
    request.accept = 'image/avif,image/webp,image/png,image/jpeg,image/gif'
    const response = await posterHttpClient.send(request)
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`海报请求失败：HTTP ${response.status}`)
    }
    const contentType = (response.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    if (!isAllowedPosterContentType(contentType)) {
      throw new Error('海报响应不是受支持的图片格式')
    }
    if (response.body.length === 0) throw new Error('海报响应为空')
    await cache.setPoster(baseURL, normalized, response.body, contentType)
    return { dataURL: `data:${contentType};base64,${Buffer.from(response.body).toString('base64')}` }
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
