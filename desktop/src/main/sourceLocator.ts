import type { TVBoxSite } from '../core'
import type { CspSpiderTarget } from './cspSpider'
import type { JSSpiderTarget } from './jsSpider'
import type { PythonSpiderTarget } from './pythonSpider'
import type { StateStore } from './store'

export interface SourceLocatorStore {
  findSite: StateStore['findSite']
  isSpiderEnabled: StateStore['isSpiderEnabled']
}

export function spiderCacheKey(siteId: string): string {
  return `spider:${siteId}`
}

/** Resolves renderer-facing source IDs to trusted main-process targets. */
export class SourceLocator {
  constructor(private readonly store: SourceLocatorStore) {}

  resolveSite(siteId: string): TVBoxSite {
    const found = this.store.findSite(siteId)
    if (!found) throw new Error('源不存在或已失效，请刷新仓配置')
    return found.site
  }

  resolveAppleCMSBaseURL(siteId: string): string {
    const site = this.resolveSite(siteId)
    if (site.compatibility.kind === 'appleCMSJSON') {
      return site.compatibility.baseURL
    }
    if (site.compatibility.kind === 'woggCloud') {
      throw new Error('该源是玩偶哥哥云盘聚合源，请使用玩偶哥哥分类/搜索/详情接口')
    }
    if (site.compatibility.kind === 'huyaLive') throw new Error('虎牙直播仅支持分类浏览和房间播放')
    if (site.compatibility.kind === 'jsSpider') throw new Error('JS Spider 请使用隔离 Spider 接口')
    if (site.compatibility.kind === 'androidSpider') throw new Error('Android Spider 请使用独立 helper 接口')
    if (site.compatibility.kind === 'pythonSpider') throw new Error('Python Spider 请使用独立沙箱接口')
    throw new Error(site.compatibility.reason.message)
  }

  resolveWoggSiteId(siteId: string): string {
    const site = this.resolveSite(siteId)
    if (site.compatibility.kind !== 'woggCloud') {
      throw new Error('当前源不是玩偶哥哥云盘聚合源')
    }
    return siteId
  }

  resolveJSSpiderTarget(siteId: string): JSSpiderTarget {
    const found = this.store.findSite(siteId)
    if (!found || found.site.compatibility.kind !== 'jsSpider') {
      throw new Error('当前源不是 JS Spider')
    }
    if (!this.store.isSpiderEnabled(siteId)) {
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

  resolveCspSpiderTarget(siteId: string): CspSpiderTarget {
    const found = this.store.findSite(siteId)
    if (!found || found.site.compatibility.kind !== 'androidSpider') {
      throw new Error('当前源不是 Android Spider')
    }
    if (!this.store.isSpiderEnabled(siteId)) {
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

  resolvePythonSpiderTarget(siteId: string): PythonSpiderTarget {
    const found = this.store.findSite(siteId)
    if (!found || found.site.compatibility.kind !== 'pythonSpider') {
      throw new Error('当前源不是 Python Spider')
    }
    if (!this.store.isSpiderEnabled(siteId)) {
      throw new Error('该 Python Spider 尚未启用；请明确授权后才会下载或执行远程脚本')
    }
    const target: PythonSpiderTarget = {
      siteId,
      name: found.site.name,
      api: found.site.api,
      ext: found.site.ext
    }
    if (found.config.url) target.configURL = found.config.url
    if (found.config.sourcePath) target.configPath = found.config.sourcePath
    return target
  }
}
