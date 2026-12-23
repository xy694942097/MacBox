/**
 * Apple CMS JSON API client and remote config service; transport is injected
 * through the HttpClient interface.
 */

import {
  DEFAULT_TIMEOUT_MS,
  HttpClient,
  buildHttpRequest,
  createFetchHttpClient
} from './http'
import { CMSError, CMSPage, CMSCategory } from './cmsModels'
import type { ResourceDetail } from './resourceDetail'
import { CMSRequestBuilder } from './cmsRequestBuilder'
import { parseCMSCategories, parseCMSList } from './cmsParsing'
import { parseResourceDetail } from './resourceDetailParsing'
import { TVBoxConfig, TVBoxConfigError } from './tvbox'
import { ConfigDocument, MultiRepoConfigError, MultiRepoLoader } from './multiRepo'

function mapTransportError(error: unknown): never {
  if (error instanceof CMSError) throw error
  if (error instanceof Error) {
    if (error.name === 'HttpNetworkError') throw new CMSError('network', error.message)
    const message = error.message || String(error)
    if (/仅支持 http\/https/.test(message) || /接口地址无效/.test(message)) {
      throw new CMSError('invalidURL', message)
    }
    throw new CMSError('network', message)
  }
  throw new CMSError('network', String(error))
}

export class CMSClient {
  readonly httpClient: HttpClient

  constructor(httpClient: HttpClient = createFetchHttpClient()) {
    this.httpClient = httpClient
  }

  async fetchCategories(baseURL: string): Promise<CMSCategory[]> {
    let url: string
    try {
      url = CMSRequestBuilder.categoriesURL(baseURL)
    } catch (error) {
      throw new CMSError('invalidURL', error instanceof Error ? error.message : String(error))
    }
    const data = await this.fetch(url)
    return parseCMSCategories(data)
  }

  async fetchVideos(baseURL: string, categoryId: string | undefined, page: number): Promise<CMSPage> {
    let url: string
    try {
      url = CMSRequestBuilder.videosURL(baseURL, categoryId, page)
    } catch (error) {
      throw new CMSError('invalidURL', error instanceof Error ? error.message : String(error))
    }
    const data = await this.fetch(url)
    return parseCMSList(data, baseURL)
  }

  async search(baseURL: string, keyword: string, page: number, signal?: AbortSignal): Promise<CMSPage> {
    const trimmed = keyword.trim()
    if (trimmed === '') throw new CMSError('invalidKeyword')
    let url: string
    try {
      url = CMSRequestBuilder.searchURL(baseURL, trimmed, page)
    } catch (error) {
      if (error instanceof Error && /关键词/.test(error.message)) {
        throw new CMSError('invalidKeyword')
      }
      throw new CMSError('invalidURL', error instanceof Error ? error.message : String(error))
    }
    const data = await this.fetch(url, signal)
    return parseCMSList(data, baseURL)
  }

  async fetchDetail(baseURL: string, videoID: string): Promise<ResourceDetail> {
    const id = videoID.trim()
    if (id === '') throw new CMSError('invalidVideoID')
    let primaryURL: string
    let legacyURL: string
    try {
      primaryURL = CMSRequestBuilder.detailURL(baseURL, id)
      legacyURL = CMSRequestBuilder.legacyDetailURL(baseURL, id)
    } catch (error) {
      throw new CMSError('invalidURL', error instanceof Error ? error.message : String(error))
    }

    let primaryResult: { ok: true; detail: ResourceDetail } | { ok: false; error: unknown }
    try {
      primaryResult = { ok: true, detail: await this.fetchDetailOnce(primaryURL, baseURL) }
    } catch (error) {
      primaryResult = { ok: false, error }
    }

    if (primaryResult.ok) {
      if (primaryResult.detail.playSources.length > 0) return primaryResult.detail
      try {
        const legacy = await this.fetchDetailOnce(legacyURL, baseURL)
        if (legacy.playSources.length > 0) return legacy
      } catch {
        // ignore legacy failures, return primary detail
      }
      return primaryResult.detail
    }

    const error = primaryResult.error
    if (error instanceof CMSError) {
      switch (error.code) {
        case 'network':
        case 'httpStatus':
        case 'invalidURL':
        case 'invalidKeyword':
        case 'invalidVideoID':
          throw error
        default:
          break
      }
    } else if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    return await this.fetchDetailOnce(legacyURL, baseURL)
  }

  private async fetchDetailOnce(url: string, baseURL: string): Promise<ResourceDetail> {
    const data = await this.fetch(url)
    return parseResourceDetail(data, baseURL)
  }

  private async fetch(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    const request = { ...buildHttpRequest(url, DEFAULT_TIMEOUT_MS), signal }
    let response
    try {
      response = await this.httpClient.send(request)
    } catch (error) {
      mapTransportError(error)
    }
    if (response.status < 200 || response.status >= 300) {
      throw new CMSError('httpStatus', response.status)
    }
    return response.body
  }
}

/**
 * Compatibility facade over the canonical repository document loader.
 * New repository-management code should use MultiRepoLoader directly so it can
 * retain directory children; fetchConfig remains for single-config consumers.
 */
export class RemoteConfigService {
  readonly httpClient: HttpClient

  constructor(httpClient: HttpClient = createFetchHttpClient()) {
    this.httpClient = httpClient
  }

  async fetchDocument(urlString: string): Promise<{ rawContent: string; document: ConfigDocument }> {
    let url: URL
    try {
      url = new URL(urlString)
    } catch {
      throw new CMSError('invalidURL', '远程配置必须是有效的 HTTP(S) 地址')
    }
    const scheme = url.protocol.replace(/:$/, '').toLowerCase()
    if ((scheme !== 'http' && scheme !== 'https') || !url.hostname) {
      throw new CMSError('invalidURL', '远程配置必须是有效的 HTTP(S) 地址')
    }
    try {
      return await new MultiRepoLoader(this.httpClient, { timeoutMs: 25_000 }).fetchDocument(url.toString())
    } catch (error) {
      if (error instanceof TVBoxConfigError) throw error
      if (error instanceof MultiRepoConfigError) {
        if (error.code === 'httpStatus') throw new CMSError('httpStatus', error.detail)
        if (error.code === 'missingContent') throw new TVBoxConfigError('emptyContent')
        throw new CMSError('invalidURL', '远程配置必须是有效的 HTTP(S) 地址')
      }
      mapTransportError(error)
    }
  }

  async fetchConfig(urlString: string): Promise<{ rawContent: string; config: TVBoxConfig }> {
    const { rawContent, document } = await this.fetchDocument(urlString)
    if (document.kind !== 'config') {
      throw new TVBoxConfigError('unsupportedContent', '该地址是多仓目录，请通过多仓配置管理展开子配置')
    }
    return { rawContent, config: document.config }
  }
}
