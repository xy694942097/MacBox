/**
 * CMS-specific facade over BoundedDiskCache.
 *
 * Only public Apple CMS metadata (categories, video lists, search results,
 * detail metadata) and poster images discovered in those responses are cached.
 * Wogg/cloud responses, cmsResolvePlayback results, media files and HLS
 * fragments never pass through this cache. Playback URLs carrying credentials
 * or non-HTTP schemes make the detail non-cacheable.
 */

import type { CMSCategory, CMSPage, CMSVideoDetail } from '../core'
import { BoundedDiskCache, isSensitivePlaybackURL, type BoundedCacheOptions, type CacheStats } from './cache'

export type CMSMetadataKind = 'categories' | 'videos' | 'search' | 'detail'

const POSTER_ALLOWLIST_LIMIT = 2048
const POSTER_SCAN_MAX_NODES = 10_000

export function canonicalCMSSource(baseURL: string): string {
  const trimmed = baseURL.trim()
  if (trimmed === '') return ''
  try {
    const url = new URL(trimmed)
    url.hash = ''
    url.protocol = url.protocol.toLowerCase()
    url.hostname = url.hostname.toLowerCase()
    return url.toString()
  } catch {
    return trimmed
  }
}

export function normalizePosterURL(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username !== '' || url.password !== '') return undefined
  url.hash = ''
  const normalized = url.toString()
  if (isSensitivePlaybackURL(normalized)) return undefined
  return normalized
}

export class CMSCache {
  private readonly cache: BoundedDiskCache
  /** Bounded in-process allowlist of poster URLs seen in CMS responses. */
  private readonly posterAllowlist = new Map<string, true>()

  constructor(options: BoundedCacheOptions) {
    this.cache = new BoundedDiskCache(options)
  }

  async init(): Promise<void> {
    await this.cache.init()
  }

  getStats(): CacheStats {
    return this.cache.getStats()
  }

  async clear(): Promise<CacheStats> {
    await this.cache.clear()
    this.posterAllowlist.clear()
    return this.cache.getStats()
  }

  rememberPosterURLs(baseURL: string, payload: unknown): void {
    const source = canonicalCMSSource(baseURL)
    if (source === '') return
    const stack: unknown[] = [payload]
    let visited = 0
    while (stack.length > 0 && visited < POSTER_SCAN_MAX_NODES) {
      const current = stack.pop()
      visited += 1
      if (!current || typeof current !== 'object') continue
      if (Array.isArray(current)) {
        for (const item of current) stack.push(item)
        continue
      }
      const record = current as Record<string, unknown>
      if (typeof record.posterURL === 'string') {
        const normalized = normalizePosterURL(record.posterURL)
        if (normalized) this.addAllowlistedPoster(source, normalized)
      }
      for (const value of Object.values(record)) {
        if (value && typeof value === 'object') stack.push(value)
      }
    }
  }

  isAllowedPosterURL(baseURL: string, rawPosterURL: string): boolean {
    const source = canonicalCMSSource(baseURL)
    const normalized = normalizePosterURL(rawPosterURL)
    if (source === '' || !normalized) return false
    return this.posterAllowlist.has(allowlistKey(source, normalized))
  }

  async getCategories(baseURL: string): Promise<CMSCategory[] | undefined> {
    const source = canonicalCMSSource(baseURL)
    const hit = await this.cache.getMetadata<CMSCategory[]>(source, 'categories', categoriesKey())
    if (hit !== undefined) this.rememberPosterURLs(baseURL, hit)
    return hit
  }

  async setCategories(baseURL: string, value: CMSCategory[]): Promise<boolean> {
    const source = canonicalCMSSource(baseURL)
    if (source === '') return false
    const stored = await this.cache.setMetadata(source, 'categories', categoriesKey(), value)
    if (stored) this.rememberPosterURLs(baseURL, value)
    return stored
  }

  async getVideos(baseURL: string, categoryId: string | undefined, page: number): Promise<CMSPage | undefined> {
    const source = canonicalCMSSource(baseURL)
    const hit = await this.cache.getMetadata<CMSPage>(source, 'videos', videosKey(categoryId, page))
    if (hit !== undefined) this.rememberPosterURLs(baseURL, hit)
    return hit
  }

  async setVideos(
    baseURL: string,
    categoryId: string | undefined,
    page: number,
    value: CMSPage
  ): Promise<boolean> {
    const source = canonicalCMSSource(baseURL)
    if (source === '') return false
    const stored = await this.cache.setMetadata(source, 'videos', videosKey(categoryId, page), value)
    if (stored) this.rememberPosterURLs(baseURL, value)
    return stored
  }

  async getSearch(baseURL: string, keyword: string, page: number): Promise<CMSPage | undefined> {
    const source = canonicalCMSSource(baseURL)
    const hit = await this.cache.getMetadata<CMSPage>(source, 'search', searchKey(keyword, page))
    if (hit !== undefined) this.rememberPosterURLs(baseURL, hit)
    return hit
  }

  async setSearch(baseURL: string, keyword: string, page: number, value: CMSPage): Promise<boolean> {
    const source = canonicalCMSSource(baseURL)
    if (source === '') return false
    const stored = await this.cache.setMetadata(source, 'search', searchKey(keyword, page), value)
    if (stored) this.rememberPosterURLs(baseURL, value)
    return stored
  }

  async getDetail(baseURL: string, videoId: string): Promise<CMSVideoDetail | undefined> {
    const source = canonicalCMSSource(baseURL)
    const hit = await this.cache.getMetadata<CMSVideoDetail>(source, 'detail', detailKey(videoId))
    if (hit !== undefined) this.rememberPosterURLs(baseURL, hit)
    return hit
  }

  async setDetail(baseURL: string, videoId: string, value: CMSVideoDetail): Promise<boolean> {
    const source = canonicalCMSSource(baseURL)
    if (source === '') return false
    if (detailContainsSensitivePlaybackURL(value)) return false
    const stored = await this.cache.setMetadata(source, 'detail', detailKey(videoId), value)
    if (stored) this.rememberPosterURLs(baseURL, value)
    return stored
  }

  async getPoster(
    baseURL: string,
    rawPosterURL: string
  ): Promise<{ bytes: Buffer; contentType: string } | undefined> {
    const source = canonicalCMSSource(baseURL)
    const normalized = normalizePosterURL(rawPosterURL)
    if (source === '' || !normalized) return undefined
    return this.cache.getPoster(source, normalized)
  }

  async setPoster(
    baseURL: string,
    rawPosterURL: string,
    bytes: Uint8Array,
    contentType: string
  ): Promise<boolean> {
    const source = canonicalCMSSource(baseURL)
    const normalized = normalizePosterURL(rawPosterURL)
    if (source === '' || !normalized) return false
    return this.cache.setPoster(source, normalized, bytes, contentType)
  }

  private addAllowlistedPoster(source: string, posterURL: string): void {
    const key = allowlistKey(source, posterURL)
    this.posterAllowlist.delete(key)
    this.posterAllowlist.set(key, true)
    while (this.posterAllowlist.size > POSTER_ALLOWLIST_LIMIT) {
      const oldest = this.posterAllowlist.keys().next().value
      if (oldest === undefined) break
      this.posterAllowlist.delete(oldest)
    }
  }
}

function allowlistKey(source: string, posterURL: string): string {
  return `${source}\u0000${posterURL}`
}

function categoriesKey(): string {
  return JSON.stringify(['categories'])
}

function videosKey(categoryId: string | undefined, page: number): string {
  return JSON.stringify(['videos', categoryId?.trim() ?? '', Math.trunc(page)])
}

function searchKey(keyword: string, page: number): string {
  return JSON.stringify(['search', keyword.trim(), Math.trunc(page)])
}

function detailKey(videoId: string): string {
  return JSON.stringify(['detail', videoId.trim()])
}

function detailContainsSensitivePlaybackURL(detail: CMSVideoDetail): boolean {
  for (const source of detail.playSources ?? []) {
    for (const episode of source.episodes ?? []) {
      const raw = typeof episode.rawURL === 'string' ? episode.rawURL.trim() : ''
      if (raw === '') continue
      if (isSensitivePlaybackURL(raw)) return true
    }
  }
  return false
}
