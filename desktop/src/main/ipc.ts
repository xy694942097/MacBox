/**
 * Restricted IPC handlers. Every channel validates its payload and resolves
 * the target site from main-process state; the renderer cannot request
 * arbitrary URLs, files or shell commands.
 */

import { BrowserWindow, IpcMainInvokeEvent, dialog, ipcMain, nativeTheme, safeStorage } from 'electron'
import * as path from 'node:path'
import { IPC_CHANNELS, IpcResult, ResolvedPlaybackView } from '../shared/ipc'
import {
  CMSClient,
  SourceLibraryPreferencesPatch,
  WoggClient,
  buildHttpRequest,
  cloudPreviewNotice,
  cloudProviderLabel,
  createFetchHttpClient,
  formatCMSError,
  mediaFormatForCloudPlayback,
  redactSensitiveText,
  truncateMessage
} from '../core'
import { DEFAULT_POSTER_MAX_BYTES, isAllowedPosterContentType } from './cache'
import { CMSCache, normalizePosterURL } from './cmsCache'
import { CloudAuthManager } from './cloudAuth'
import { EncryptedFileCredentialStore } from './secureCredentialStore'
import { HuyaClient, huyaCategories } from '../core/huya'
import { StateStore } from './store'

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
  const wogg = new WoggClient(httpClient)
  const credentialStore = new EncryptedFileCredentialStore(
    path.join(path.dirname(store.getStatePath()), 'credentials'),
    {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plainText) => safeStorage.encryptString(plainText),
      decrypt: (encrypted) => safeStorage.decryptString(Buffer.from(encrypted))
    }
  )
  const cloudAuth = new CloudAuthManager({
    httpClient,
    credentialStore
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

  const resolveSite = (siteId: string) => {
    const found = store.findSite(siteId)
    if (!found) throw new Error('站点不存在或已失效，请刷新配置')
    return found.site
  }

  const resolveAppleCMSBaseURL = (siteId: string): string => {
    const site = resolveSite(siteId)
    if (site.compatibility.kind === 'appleCMSJSON') {
      return site.compatibility.baseURL
    }
    if (site.compatibility.kind === 'woggCloud') {
      throw new Error('该站点是玩偶哥哥云盘聚合站点，请使用搜索/详情接口')
    }
    if (site.compatibility.kind === 'huyaLive') throw new Error('虎牙直播仅支持分类浏览和房间播放')
    throw new Error(site.compatibility.reason.message)
  }

  const resolveWoggSiteId = (siteId: string): string => {
    const site = resolveSite(siteId)
    if (site.compatibility.kind !== 'woggCloud') {
      throw new Error('当前站点不是玩偶哥哥云盘聚合站点')
    }
    return siteId
  }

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
    for (const key of ['hiddenSiteIds', 'hiddenRepoIds', 'collapsedRepoIds'] as const) {
      if (key in record) {
        if (!Array.isArray(record[key]) || !(record[key] as unknown[]).every((item) => typeof item === 'string')) {
          throw new Error('偏好设置列表参数无效')
        }
        allowed[key] = record[key] as string[]
      }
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

  handle(IPC_CHANNELS.selectSite, async (_event, siteId) => {
    if (siteId === null || siteId === undefined) {
      await store.selectSite(null)
    } else {
      await store.selectSite(requireString(siteId, '站点 ID', 1024))
    }
    return store.bootstrapPayload()
  })

  handle(IPC_CHANNELS.cmsCategories, async (_event, siteId) => {
    const id = requireString(siteId, '站点 ID', 1024)
    const site = resolveSite(id)
    if (site.compatibility.kind === 'huyaLive') return huyaCategories
    if (site.compatibility.kind === 'woggCloud') return []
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
    const site = resolveSite(requireString(record.siteId, '站点 ID', 1024))
    if (site.compatibility.kind === 'woggCloud') {
      throw new Error('玩偶哥哥站点仅支持搜索，不支持分类列表浏览')
    }
    const categoryId = optionalString(record.categoryId, 200)
    const page = requirePage(record.page)
    if (site.compatibility.kind === 'huyaLive') return huya.fetchVideos(categoryId, page)
    const baseURL = resolveAppleCMSBaseURL(requireString(record.siteId, '站点 ID', 1024))
    return cacheThenLoad(
      () => cache.getVideos(baseURL, categoryId, page),
      (value) => cache.setVideos(baseURL, categoryId, page, value),
      () => cms.fetchVideos(baseURL, categoryId, page)
    )
  })

  handle(IPC_CHANNELS.cmsSearch, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    const siteId = requireString(record.siteId, '站点 ID', 1024)
    const site = resolveSite(siteId)
    const keyword = requireString(record.keyword, '搜索关键词', 200)
    if (site.compatibility.kind === 'woggCloud') {
      return wogg.search(keyword)
    }
    const baseURL = resolveAppleCMSBaseURL(siteId)
    const page = requirePage(record.page)
    return cacheThenLoad(
      () => cache.getSearch(baseURL, keyword, page),
      (value) => cache.setSearch(baseURL, keyword, page, value),
      () => cms.search(baseURL, keyword, page)
    )
  })

  handle(IPC_CHANNELS.cmsDetail, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    const siteId = requireString(record.siteId, '站点 ID', 1024)
    const site = resolveSite(siteId)
    const videoId = requireString(record.videoId, '影片 ID', 200)
    if (site.compatibility.kind === 'huyaLive') return huya.fetchDetail(videoId)
    if (site.compatibility.kind === 'woggCloud') {
      return wogg.fetchDetail(videoId)
    }
    const baseURL = resolveAppleCMSBaseURL(siteId)
    return cacheThenLoad(
      () => cache.getDetail(baseURL, videoId),
      (value) => cache.setDetail(baseURL, videoId, value),
      () => cms.fetchDetail(baseURL, videoId)
    )
  })

  handle(IPC_CHANNELS.cmsResolvePlayback, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    const siteId = requireString(record.siteId, '站点 ID', 1024)
    const rawUrl = requireString(record.rawUrl, '选集地址', 4096)
    if (resolveSite(siteId).compatibility.kind === 'huyaLive') {
      const view: ResolvedPlaybackView = {
        provider: 'huya', url: await huya.resolvePlayback(rawUrl), format: { kind: 'm3u8' },
        qualityLabel: '直播', officialPreviewNotice: ''
      }
      return view
    }
    resolveWoggSiteId(siteId)
    if (!rawUrl.toLowerCase().startsWith('wogg://')) {
      throw new Error('仅支持解析玩偶哥哥云盘选集地址')
    }
    const info = await wogg.resolveEpisodePlayback(rawUrl)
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
      officialPreviewNotice: cloudPreviewNotice(info.provider)
    }
    if (info.resolution !== undefined) view.resolution = info.resolution
    if (info.width !== undefined) view.width = info.width
    if (info.height !== undefined) view.height = info.height
    if (info.duration !== undefined) view.duration = info.duration
    if (info.size !== undefined) view.size = info.size
    if (info.codec !== undefined) view.codec = info.codec
    if (info.right !== undefined) view.right = info.right
    if (info.transcodingStatus !== undefined) view.transcodingStatus = info.transcodingStatus
    return view
  })

  handle(IPC_CHANNELS.cmsPoster, async (_event, query) => {
    if (!query || typeof query !== 'object') throw new Error('查询参数无效')
    const record = query as Record<string, unknown>
    const siteId = requireString(record.siteId, '站点 ID', 1024)
    const baseURL = resolveAppleCMSBaseURL(siteId)
    const rawURL = requireString(record.url, '海报地址', 4096)
    const normalized = normalizePosterURL(rawURL)
    if (!normalized) throw new Error('海报地址无效')
    if (!cache.isAllowedPosterURL(baseURL, normalized)) {
      throw new Error('海报地址不属于当前站点返回的数据')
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
}
