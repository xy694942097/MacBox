import { buildHttpRequest, createFetchHttpClient } from '../core'
import { isAllowedPosterContentType } from './cache'
import { normalizePosterURL, type CMSCache } from './cmsCache'
import { SourceLocator, spiderCacheKey } from './sourceLocator'
import { requireString } from './validation'

export class PosterLoader {
  constructor(
    private readonly locator: SourceLocator,
    private readonly cache: CMSCache,
    private readonly httpClient: ReturnType<typeof createFetchHttpClient>
  ) {}

  async load(siteId: string, rawURLValue: unknown) {
    const siteKind = this.locator.resolveSite(siteId).compatibility.kind
    const baseURL =
      siteKind === 'jsSpider' || siteKind === 'pythonSpider'
        ? spiderCacheKey(siteId)
        : this.locator.resolveAppleCMSBaseURL(siteId)
    const rawURL = requireString(rawURLValue, '海报地址', 4096)
    const normalized = normalizePosterURL(rawURL)
    if (!normalized) throw new Error('海报地址无效')
    if (!this.cache.isAllowedPosterURL(baseURL, normalized)) {
      throw new Error('海报地址不属于当前源返回的数据')
    }
    const cached = await this.cache.getPoster(baseURL, normalized)
    if (cached) {
      return { dataURL: `data:${cached.contentType};base64,${cached.bytes.toString('base64')}` }
    }
    const request = buildHttpRequest(normalized, 15_000)
    request.accept = 'image/avif,image/webp,image/png,image/jpeg,image/gif'
    const response = await this.httpClient.send(request)
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`海报请求失败：HTTP ${response.status}`)
    }
    const contentType = (response.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    if (!isAllowedPosterContentType(contentType)) {
      throw new Error('海报响应不是受支持的图片格式')
    }
    if (response.body.length === 0) throw new Error('海报响应为空')
    await this.cache.setPoster(baseURL, normalized, response.body, contentType)
    return { dataURL: `data:${contentType};base64,${Buffer.from(response.body).toString('base64')}` }
  }
}
