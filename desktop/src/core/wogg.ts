/**
 * Wogg / 玩偶哥哥 provider: public HTML search/detail parser, episode URL
 * codec and cloud-link resolution through CloudDriveShareProvider instances.
 * Wogg HTML requests never carry cookies and never bypass origin access
 * checks (e.g. Cloudflare challenges).
 */

import type { CMSPage, CMSVideoSummary } from './cmsModels'
import type { SourceCategory } from './catalog'
import type { ResourceDetail, ResourceEpisode, ResourcePlaySource } from './resourceDetail'
import { CMSError } from './cmsModels'
import { htmlToPlain } from './htmlText'
import { decodeTextBytes } from './jsonValue'
import { HttpClient, createFetchHttpClient } from './http'
import { redactSensitiveText } from './redaction'
import { naturalCompare } from './shareCloudCore'
import { AliyunClient } from './aliyunClient'
import { QuarkClient } from './quarkClient'
import { UCClient } from './ucClient'
import {
  CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES,
  CloudDrivePlaybackInfo,
  CloudDrivePlaybackOptions,
  CloudDriveProviderError,
  CloudDriveProviderKind,
  CloudDriveShareFile
} from './cloudDrive'

export type WoggProvider = 'quark' | 'aliyun' | 'uc'

export interface WoggCloudLink {
  id: string
  provider: string
  urlString: string
  title: string
  shareID?: string
  passcode?: string
}

export interface WoggRawDetail {
  summary: CMSVideoSummary
  content?: string
  director?: string
  actors?: string
  area?: string
  language?: string
  score?: string
  updatedAt?: string
  cloudLinks: WoggCloudLink[]
}

export interface WoggResolvedPlayback {
  url: string
  format: string
  qualityLabel: string
  width?: number
  height?: number
  duration?: number
  usedQuarkSession: boolean
}

/**
 * Error thrown when the Wogg origin answers with an anti-bot/access check
 * (for example Cloudflare 403). MacBox reports this honestly and never
 * attempts to bypass the protection.
 */
export class WoggAccessRestrictedError extends Error {
  readonly status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'WoggAccessRestrictedError'
    if (status !== undefined) this.status = status
  }
}

export class WoggNotImplementedError extends Error {
  constructor(message = 'Wogg 玩偶哥哥云盘聚合模块接口已预留，当前版本尚未接入。') {
    super(message)
    this.name = 'WoggNotImplementedError'
  }
}

export interface WoggService {
  categories(signal?: AbortSignal): Promise<SourceCategory[]>
  videos(categoryID: string | undefined, page: number, signal?: AbortSignal): Promise<CMSPage>
  search(keyword: string, signal?: AbortSignal): Promise<CMSPage>
  fetchRawDetail(videoID: string): Promise<WoggRawDetail>
  fetchDetail(videoID: string): Promise<ResourceDetail>
  resolvePlayback(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    options?: CloudDrivePlaybackOptions
  ): Promise<CloudDrivePlaybackInfo>
}

/** Kept for compatibility with phase-1 imports; no longer used by main. */
export class PlaceholderWoggService implements WoggService {
  async categories(_signal?: AbortSignal): Promise<SourceCategory[]> {
    throw new WoggNotImplementedError()
  }
  async videos(
    _categoryID: string | undefined,
    _page: number,
    _signal?: AbortSignal
  ): Promise<CMSPage> {
    throw new WoggNotImplementedError()
  }
  async search(_keyword: string): Promise<CMSPage> {
    throw new WoggNotImplementedError()
  }
  async fetchRawDetail(_videoID: string): Promise<WoggRawDetail> {
    throw new WoggNotImplementedError()
  }
  async fetchDetail(_videoID: string): Promise<ResourceDetail> {
    throw new WoggNotImplementedError()
  }
  async resolvePlayback(
    _file: CloudDriveShareFile,
    _shareID: string,
    _passcode: string,
    _options?: CloudDrivePlaybackOptions
  ): Promise<CloudDrivePlaybackInfo> {
    throw new WoggNotImplementedError()
  }
}

export interface WoggEpisodeParsed {
  provider: WoggProvider
  shareID: string
  fid: string
  fidToken: string
  pdirFID?: string
  fileName: string
  driveID?: string
  passcode?: string
}

function encodeQuery(items: Array<[string, string]>): string {
  return items.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')
}

function buildWoggURL(
  provider: WoggProvider,
  shareID: string,
  fid: string,
  items: Array<[string, string]>
): string {
  return `wogg://${provider}/${encodeURIComponent(shareID)}/${encodeURIComponent(fid)}?${encodeQuery(items)}`
}

export const WoggEpisodeURL = {
  make(shareID: string, fid: string, fidToken: string, pdirFID: string | null | undefined, fileName: string): string {
    const items: Array<[string, string]> = [['token', fidToken]]
    if (pdirFID) items.push(['pdir', pdirFID])
    items.push(['name', fileName])
    return buildWoggURL('quark', shareID, fid, items)
  },

  makeQuark(shareID: string, fid: string, fidToken: string, pdirFID: string | null | undefined, fileName: string): string {
    return this.make(shareID, fid, fidToken, pdirFID, fileName)
  },

  makeAliyun(shareID: string, fileID: string, driveID: string, fileName: string, passcode = ''): string {
    const items: Array<[string, string]> = [['name', fileName]]
    if (driveID !== '') items.push(['drive', driveID])
    if (passcode !== '') items.push(['pwd', passcode])
    return buildWoggURL('aliyun', shareID, fileID, items)
  },

  makeUC(
    shareID: string,
    fid: string,
    fidToken: string,
    pdirFID: string | null | undefined,
    fileName: string,
    passcode = ''
  ): string {
    const items: Array<[string, string]> = [['token', fidToken]]
    if (pdirFID) items.push(['pdir', pdirFID])
    items.push(['name', fileName])
    if (passcode !== '') items.push(['pwd', passcode])
    return buildWoggURL('uc', shareID, fid, items)
  },

  parse(raw: string): WoggEpisodeParsed | undefined {
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return undefined
    }
    if (url.protocol.toLowerCase() !== 'wogg:') return undefined
    const provider = url.hostname.toLowerCase()
    if (provider !== 'quark' && provider !== 'aliyun' && provider !== 'uc') return undefined
    const parts = url.pathname.split('/').filter((part) => part !== '')
    if (parts.length < 2) return undefined
    const [shareID, fid] = parts
    const token = url.searchParams.get('token') ?? ''
    const pdir = url.searchParams.get('pdir')
    const name = url.searchParams.get('name') ?? ''
    const drive = url.searchParams.get('drive')
    const passcode = url.searchParams.get('pwd') ?? url.searchParams.get('passcode') ?? undefined
    if ((provider === 'quark' || provider === 'uc') && token === '') return undefined
    const parsed: WoggEpisodeParsed = {
      provider,
      shareID,
      fid,
      fidToken: token,
      fileName: name
    }
    if (pdir) parsed.pdirFID = pdir
    if (drive) parsed.driveID = drive
    if (passcode !== undefined) parsed.passcode = passcode
    return parsed
  }
}

export function cloudFileFromWoggEpisode(
  rawURL: string
): { file: CloudDriveShareFile; shareID: string; passcode: string } | undefined {
  const parsed = WoggEpisodeURL.parse(rawURL)
  if (!parsed) return undefined
  const passcode = parsed.passcode ?? ''
  if (parsed.provider === 'quark') {
    return {
      shareID: parsed.shareID,
      passcode,
      file: {
        provider: 'quark',
        fileID: parsed.fid,
        fileName: parsed.fileName,
        isDirectory: false,
        isVideo: true,
        relativePath: parsed.fileName,
        parentID: parsed.pdirFID,
        fileToken: parsed.fidToken
      }
    }
  }
  if (parsed.provider === 'aliyun') {
    const file: CloudDriveShareFile = {
      provider: 'aliyun',
      fileID: parsed.fid,
      fileName: parsed.fileName,
      isDirectory: false,
      isVideo: true,
      relativePath: parsed.fileName,
      driveID: parsed.driveID
    }
    return { shareID: parsed.shareID, passcode, file }
  }
  return {
    shareID: parsed.shareID,
    passcode,
    file: {
      provider: 'uc',
      fileID: parsed.fid,
      fileName: parsed.fileName,
      isDirectory: false,
      isVideo: true,
      relativePath: parsed.fileName,
      parentID: parsed.pdirFID,
      fileToken: parsed.fidToken
    }
  }
}

// MARK: - HTML parser

const WOGG_CATEGORY_PAGE_SIZE = 72

function firstCapture(pattern: string, text: string): string | undefined {
  let regex: RegExp
  try {
    regex = new RegExp(pattern, 'is')
  } catch {
    return undefined
  }
  const match = regex.exec(text)
  if (!match || match.length < 2 || match[1] === undefined) return undefined
  return match[1]
}

function allCaptures(pattern: string, text: string): string[] {
  let regex: RegExp
  try {
    regex = new RegExp(pattern, 'gis')
  } catch {
    return []
  }
  const results: string[] = []
  for (;;) {
    const match = regex.exec(text)
    if (!match) break
    if (match.length > 1 && match[1] !== undefined) results.push(match[1])
    if (match[0] === '') regex.lastIndex += 1
  }
  return results
}

function decodeHTML(raw: string): string {
  return htmlToPlain(raw).trim()
}

function valueAttribute(patterns: string[], text: string): string | undefined {
  for (const pattern of patterns) {
    const raw = firstCapture(pattern, text)
    if (raw !== undefined) {
      const plain = htmlToPlain(raw)
      if (plain !== '') return plain
    }
  }
  return undefined
}

function imageURL(text: string): string | undefined {
  const lazy = firstCapture('<img[^>]+(?:data-src|data-original)="([^"]+)"', text)
  if (lazy !== undefined) {
    const decoded = decodeHTML(lazy)
    if (decoded.toLowerCase().startsWith('http')) return decoded
  }
  const direct = firstCapture('<img[^>]+src="([^"]+)"', text)
  if (direct !== undefined) {
    const decoded = decodeHTML(direct)
    if (decoded.toLowerCase().startsWith('http')) return decoded
  }
  return undefined
}

function parseSynopsis(html: string): string | undefined {
  for (const cls of ['sqjj_a', 'zkjj_a']) {
    const raw = firstCapture(`<p[^>]*class="${cls}"[^>]*>(.*?)</p>`, html)
    if (raw === undefined) continue
    let text = htmlToPlain(raw, true)
    text = text.replace(/\[收起部分\]/g, '').replace(/\[展开全部\]/g, '').trim()
    if (text !== '') return text
  }
  return undefined
}

function parseActors(label: string, html: string): string | undefined {
  const pattern = `>\\s*${label}：</span>(.*?)(?=<div class="video-info-items"|</div></div></div>)`
  const raw = firstCapture(pattern, html)
  if (raw === undefined) return undefined
  const names = allCaptures('<a[^>]*>(.*?)</a>', raw)
    .map((item) => htmlToPlain(item))
    .filter((item) => item !== '')
  if (names.length > 0) return names.join(' / ')
  const plain = htmlToPlain(raw)
    .replace(/：/g, '')
    .replace(/^[ /]+|[ /]+$/g, '')
  return plain === '' ? undefined : plain
}

function parseAuxArea(html: string): string | undefined {
  const raw = firstCapture('<div class="video-info-aux">(.*?)</div>', html)
  if (raw === undefined) return undefined
  const anchors = allCaptures('<a[^>]*>(.*?)</a>', raw).map((item) => htmlToPlain(item))
  const known = ['中国大陆', '中国香港', '中国台湾', '美国', '日本', '韩国', '英国', '泰国', '其他']
  for (const anchor of anchors) {
    if (known.some((area) => anchor.includes(area))) return anchor
  }
  return undefined
}

export const WoggHTMLParser = {
  parseCategories(html: string): SourceCategory[] {
    const categories: SourceCategory[] = []
    const seen = new Set<string>()
    const links = html.matchAll(/<a\b[^>]*href="\/vodtype\/(\w+)\.html"[^>]*>(.*?)<\/a>/gis)
    for (const link of links) {
      const id = link[1]
      if (!id || seen.has(id)) continue
      const name = htmlToPlain(link[2] ?? '') || firstCapture('title="([^"]+)"', link[0])
      if (!name) continue
      seen.add(id)
      categories.push({ id, name: decodeHTML(name) })
    }
    return categories
  },

  parseVideos(html: string, page: number, paginated = true): CMSPage {
    const starts = [...html.matchAll(/<div\s+class="module-item(?:\s[^"]*)?"[^>]*>/gi)]
      .map((match) => match.index)
      .filter((index): index is number => index !== undefined)
    const items: CMSVideoSummary[] = []
    const seen = new Set<string>()
    for (const [index, start] of starts.entries()) {
      const end = starts[index + 1] ?? Math.min(html.length, start + 20_000)
      const block = html.slice(start, end)
      const id = firstCapture('/voddetail/(\\d+)\\.html', block)
      if (!id || seen.has(id)) continue
      seen.add(id)
      const name = valueAttribute([
        '<a[^>]*href="/voddetail/\\d+\\.html"[^>]*title="([^"]*)"',
        '<a[^>]*title="([^"]*)"[^>]*href="/voddetail/\\d+\\.html"',
        '<div[^>]*class="video-name"[^>]*>(.*?)</div>'
      ], block) ?? `影片 ${id}`
      const summary: CMSVideoSummary = { id, name }
      const poster = imageURL(block)
      const rawRemarks = firstCapture('<div[^>]*class="module-item-text"[^>]*>(.*?)</div>', block)
      const rawType = firstCapture('<a[^>]*href="/vodtype/\\w+\\.html"[^>]*>(.*?)</a>', block)
      const categoryId = firstCapture('/vodtype/(\\w+)\\.html', block)
      if (poster) summary.posterURL = poster
      if (rawRemarks) summary.remarks = decodeHTML(rawRemarks)
      if (rawType) summary.typeName = decodeHTML(rawType)
      if (categoryId) summary.categoryId = categoryId
      items.push(summary)
    }

    const totalText =
      firstCapture('<[^>]*class="mac_total"[^>]*>\\s*(\\d+)\\s*<', html) ??
      firstCapture(`\\$\\(["']\\.mac_total["']\\)\\.text\\(["'](\\d+)["']\\)`, html)
    const total = totalText === undefined ? undefined : Number(totalText)
    const hasNext = /<a\b[^>]*>\s*下一页\s*<\/a>/i.test(html)
    const pageCount = !paginated
      ? 1
      : total !== undefined
        ? Math.max(page, Math.ceil(total / WOGG_CATEGORY_PAGE_SIZE))
        : hasNext ? page + 1 : Math.max(1, page)
    const result: CMSPage = { items, page, pageCount }
    if (paginated && total !== undefined) {
      result.total = total
      result.limit = WOGG_CATEGORY_PAGE_SIZE
    }
    return result
  },

  parseSearch(html: string, _baseURL?: string): CMSVideoSummary[] {
    const marker = '<div class="module-search-item">'
    const ranges: number[] = []
    let searchStart = 0
    while (searchStart < html.length) {
      const index = html.indexOf(marker, searchStart)
      if (index === -1) break
      ranges.push(index)
      searchStart = index + marker.length
    }
    if (ranges.length === 0) return []
    const results: CMSVideoSummary[] = []
    const seen = new Set<string>()
    ranges.forEach((start, index) => {
      const end = index + 1 < ranges.length ? ranges[index + 1] : Math.min(html.length, start + 20_000)
      const block = html.slice(start, Math.max(start, end))
      const id = firstCapture('/voddetail/(\\d+)\\.html', block)
      if (!id || seen.has(id)) return
      seen.add(id)
      const title =
        valueAttribute(
          [
            '<h3>\\s*<a[^>]*title="([^"]*)"',
            '<h3>.*?<a[^>]*>([^<]+)</a>',
            '<a[^>]*class="video-serial"[^>]*>(.*?)</a>'
          ],
          block
        ) ?? `影片 ${id}`
      const poster = imageURL(block)
      const rawRemarks = firstCapture('<a[^>]*class="video-serial"[^>]*>(.*?)</a>', block)
      const remarks = rawRemarks !== undefined ? decodeHTML(rawRemarks) : undefined
      const rawType = firstCapture(
        '<a[^>]*href="/vodtype/\\d+\\.html"[^>]*title="([^"]*)"',
        block
      )
      const typeName = rawType !== undefined ? decodeHTML(rawType) : undefined
      const year =
        firstCapture('/vodsearch/-------------((?:19|20)\\d{2})\\.html', block) ??
        firstCapture('>\\s*((?:19|20)\\d{2})\\s*<', block)
      const summary: CMSVideoSummary = { id, name: title }
      if (poster !== undefined && poster !== '') summary.posterURL = poster
      if (remarks !== undefined && remarks !== '') summary.remarks = remarks
      if (year !== undefined) summary.year = year
      if (typeName !== undefined && typeName !== '') summary.typeName = typeName
      results.push(summary)
    })
    return results
  },

  parseDetail(html: string, _baseURL: string, videoID: string): WoggRawDetail {
    const titleRaw = firstCapture('<h1[^>]*class="page-title"[^>]*>(.*?)</h1>', html)
    if (titleRaw === undefined) {
      throw new CMSError('invalidResponse', '玩偶哥哥详情页缺少影片标题')
    }
    const title = htmlToPlain(titleRaw)
    if (title === '') {
      throw new CMSError('emptyDetail', '玩偶哥哥详情页没有可识别的影片标题')
    }
    const coverIndex = html.indexOf('<div class="video-cover">')
    const coverBlock =
      coverIndex >= 0 ? html.slice(coverIndex, coverIndex + 6000) : html.slice(0, 20_000)
    const poster = imageURL(coverBlock)
    const rawType = firstCapture(
      '<a[^>]*href="/vodtype/\\d+\\.html"[^>]*title="([^"]*)"',
      html
    )
    const typeName = rawType !== undefined ? decodeHTML(rawType) : undefined
    const year =
      firstCapture('年代：</span>.*?<a[^>]*>\\s*((?:19|20)\\d{2})\\s*</a>', html) ??
      firstCapture('/vodsearch/-------------((?:19|20)\\d{2})\\.html', html)
    const rawArea = firstCapture(
      '<span class="video-info-itemtitle">地区：</span>.*?<a[^>]*>(.*?)</a>',
      html
    )
    const area = rawArea !== undefined ? htmlToPlain(rawArea) : parseAuxArea(html)
    const rawRemarks = firstCapture('集数：</span>\\s*<div[^>]*>(.*?)</div>', html)
    const remarks = rawRemarks !== undefined ? htmlToPlain(rawRemarks) : undefined
    const director = parseActors('导演', html)
    const actors = parseActors('主演', html)
    const content = parseSynopsis(html)
    const cloudLinks = WoggHTMLParser.parseCloudLinks(html)

    const summary: CMSVideoSummary = { id: videoID, name: title }
    if (poster !== undefined && poster !== '') summary.posterURL = poster
    if (remarks !== undefined && remarks !== '') summary.remarks = remarks
    if (year !== undefined) summary.year = year
    if (typeName !== undefined && typeName !== '') summary.typeName = typeName
    const detail: WoggRawDetail = { summary, cloudLinks }
    if (content !== undefined) detail.content = content
    if (director !== undefined) detail.director = director
    if (actors !== undefined) detail.actors = actors
    if (area !== undefined) detail.area = area
    return detail
  },

  parseCloudLinks(html: string): WoggCloudLink[] {
    const clipboardMatches = allCaptures('data-clipboard-text="([^"]+)"', html)
    const rawURLs =
      clipboardMatches.length > 0
        ? clipboardMatches
        : allCaptures('href="(https://pan\\.[^"]+)"', html)
    const results: WoggCloudLink[] = []
    const seen = new Set<string>()
    for (const raw of rawURLs) {
      const decoded = decodeHTML(raw)
      if (!decoded.toLowerCase().startsWith('http')) continue
      if (seen.has(decoded)) continue
      seen.add(decoded)
      let url: URL
      try {
        url = new URL(decoded)
      } catch {
        continue
      }
      const host = url.hostname.toLowerCase()
      let provider: string
      if (host.includes('quark.cn')) provider = CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES.quark
      else if (host.includes('baidu.com')) provider = '百度网盘'
      else if (host.includes('aliyundrive.com') || host.includes('alipan.com')) {
        provider = CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES.aliyun
      } else if (host.includes('uc.cn')) provider = CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES.uc
      else provider = host
      const shareMatch = /\/s\/([A-Za-z0-9]+)/.exec(url.pathname)
      const shareID = shareMatch?.[1]
      let passcode: string | undefined
      for (const [key, value] of url.searchParams.entries()) {
        const lowered = key.toLowerCase()
        if (lowered === 'pwd' || lowered === 'passcode' || lowered === 'code') {
          passcode = value
          break
        }
      }
      const link: WoggCloudLink = {
        id: `${provider}|${shareID ?? decoded}|${results.length}`,
        provider,
        urlString: decoded,
        title: ''
      }
      if (shareID !== undefined) link.shareID = shareID
      if (passcode !== undefined) link.passcode = passcode
      results.push(link)
    }
    return results
  }
}

// MARK: - Client + cloud resolver

const WOGG_BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'

function pathWithoutExtension(fileName: string): string {
  const slash = Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\'))
  const dot = fileName.lastIndexOf('.')
  return dot > slash && dot > 0 ? fileName.slice(0, dot) : fileName
}

function resourceDetailFromWoggRaw(raw: WoggRawDetail, sources: ResourcePlaySource[]): ResourceDetail {
  const detail: ResourceDetail = { summary: raw.summary, playSources: sources }
  if (raw.content !== undefined) detail.content = raw.content
  if (raw.director !== undefined) detail.director = raw.director
  if (raw.actors !== undefined) detail.actors = raw.actors
  if (raw.area !== undefined) detail.area = raw.area
  if (raw.language !== undefined) detail.language = raw.language
  if (raw.score !== undefined) detail.score = raw.score
  if (raw.updatedAt !== undefined) detail.updatedAt = raw.updatedAt
  return detail
}

export class WoggClient implements WoggService {
  readonly baseURL: string
  readonly httpClient: HttpClient
  readonly quark: QuarkClient
  readonly aliyun: AliyunClient
  readonly uc: UCClient

  constructor(
    httpClient: HttpClient = createFetchHttpClient(),
    baseURL = 'https://www.wogg.net',
    cloudHttpClient?: HttpClient
  ) {
    this.baseURL = baseURL.replace(/\/+$/, '')
    this.httpClient = httpClient
    const cloud = cloudHttpClient ?? httpClient
    this.quark = new QuarkClient(cloud)
    this.aliyun = new AliyunClient(cloud)
    this.uc = new UCClient(cloud)
  }

  private async fetchHTML(url: string, signal?: AbortSignal): Promise<string> {
    const request = {
      url,
      signal,
      method: 'GET' as const,
      timeoutMs: 30_000,
      headers: {
        'User-Agent': WOGG_BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Referer: `${this.baseURL}/`
      }
    }
    let response
    try {
      response = await this.httpClient.send(request)
    } catch (error) {
      if (error instanceof CMSError || error instanceof WoggAccessRestrictedError) throw error
      const detail = error instanceof Error ? error.message : String(error)
      throw new CMSError('network', detail)
    }
    if (response.status < 200 || response.status >= 300) {
      const preview = decodeTextBytes(response.body) ?? ''
      if (
        (response.status === 403 || response.status === 503) &&
        /cloudflare|cf-chl|just a moment|attention required/i.test(preview)
      ) {
        throw new WoggAccessRestrictedError(
          `玩偶哥哥源站返回 HTTP ${response.status}（Cloudflare 访问校验）；MacBox 不会绕过防护，请稍后重试或改用其他站点`,
          response.status
        )
      }
      throw new CMSError('httpStatus', response.status)
    }
    const html = decodeTextBytes(response.body)
    if (html === undefined) {
      throw new CMSError('invalidResponse', '玩偶哥哥页面不是有效的文本')
    }
    return html
  }

  async categories(signal?: AbortSignal): Promise<SourceCategory[]> {
    const html = await this.fetchHTML(`${this.baseURL}/`, signal)
    return WoggHTMLParser.parseCategories(html)
  }

  async videos(categoryID: string | undefined, page: number, signal?: AbortSignal): Promise<CMSPage> {
    const category = categoryID?.trim()
    const url = category
      ? `${this.baseURL}/vodshow/${encodeURIComponent(category)}--------${page}---.html`
      : `${this.baseURL}/`
    const html = await this.fetchHTML(url, signal)
    const result = WoggHTMLParser.parseVideos(html, page, Boolean(category))
    if (
      result.items.length === 0 &&
      !html.includes('module-list') &&
      !html.includes('module-items') &&
      !html.includes('mac_total')
    ) {
      throw new CMSError('invalidResponse', '玩偶哥哥首页或分类页面未返回可识别的列表结构')
    }
    return result
  }

  async search(keyword: string, signal?: AbortSignal): Promise<CMSPage> {
    const trimmed = keyword.trim()
    if (trimmed === '') throw new CMSError('invalidKeyword')
    const url = `${this.baseURL}/vodsearch/-------------.html?wd=${encodeURIComponent(trimmed)}`
    const html = await this.fetchHTML(url, signal)
    const items = WoggHTMLParser.parseSearch(html, this.baseURL)
    if (items.length === 0) {
      const hasSearchMarker =
        html.includes('search-stat') ||
        html.includes('mac_total') ||
        html.includes('<title>搜索结果')
      if (!hasSearchMarker) {
        if (html.includes('lang="en"') && html.length < 4000) {
          throw new CMSError('invalidResponse', '玩偶哥哥站点触发了访问校验，请稍后重试搜索')
        }
        throw new CMSError('invalidResponse', `玩偶哥哥搜索页面未返回可识别的结果结构 [${trimmed}]`)
      }
    }
    return { items, page: 1, pageCount: 1 }
  }

  async fetchRawDetail(videoID: string): Promise<WoggRawDetail> {
    const id = videoID.trim()
    if (id === '') throw new CMSError('invalidVideoID')
    if (!/^\d+$/.test(id)) throw new CMSError('invalidVideoID')
    const url = `${this.baseURL}/voddetail/${id}.html`
    const html = await this.fetchHTML(url)
    return WoggHTMLParser.parseDetail(html, this.baseURL, id)
  }

  async fetchDetail(videoID: string): Promise<ResourceDetail> {
    const raw = await this.fetchRawDetail(videoID)
    const providers: Array<{
      kind: CloudDriveProviderKind
      client: QuarkClient | AliyunClient | UCClient
    }> = [
      { kind: 'quark', client: this.quark },
      { kind: 'aliyun', client: this.aliyun },
      { kind: 'uc', client: this.uc }
    ]
    const sources: ResourcePlaySource[] = []
    const failures: string[] = []
    for (const provider of providers) {
      const displayName = CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES[provider.kind]
      const links = raw.cloudLinks.filter(
        (link) => link.provider === displayName && link.shareID !== undefined && link.shareID !== ''
      )
      for (const link of links) {
        const shareID = link.shareID
        if (!shareID) continue
        const passcode = link.passcode ?? ''
        try {
          const listing = await provider.client.loadShareListing(shareID, passcode)
          if (listing.files.length === 0) {
            failures.push(`${displayName} ${shareID}：分享中没有可识别的视频文件`)
            continue
          }
          const episodes = this.makeEpisodes(listing, shareID, passcode)
          if (episodes.length === 0) continue
          sources.push({
            id: sources.length,
            name: `${displayName} · ${listing.title}`,
            episodes
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          failures.push(
            `${displayName} ${shareID}：${redactSensitiveText(message, [passcode])}`
          )
        }
      }
    }
    if (sources.length === 0) {
      const supportedNames = new Set<string>(Object.values(CLOUD_DRIVE_PROVIDER_DISPLAY_NAMES))
      const supportedLinks = raw.cloudLinks.filter(
        (link) => link.shareID !== undefined && supportedNames.has(link.provider)
      )
      if (supportedLinks.length === 0 && raw.cloudLinks.length > 0) {
        const providerNames = [...new Set(raw.cloudLinks.map((link) => link.provider))]
          .sort()
          .join('、')
        throw new CMSError(
          'emptyDetail',
          `该影片仅提供暂不支持的网盘链接：${providerNames}；当前版本支持夸克网盘、阿里云盘与UC网盘公开分享`
        )
      }
      if (supportedLinks.length > 0 && failures.length > 0) {
        throw new CMSError('emptyDetail', `未能解析云盘分享：${failures[0]}`)
      }
    }
    return resourceDetailFromWoggRaw(raw, sources)
  }

  private makeEpisodes(
    listing: { files: CloudDriveShareFile[] },
    shareID: string,
    passcode: string
  ): ResourceEpisode[] {
    const usedTitles = new Map<string, number>()
    const episodes: ResourceEpisode[] = []
    const files = [...listing.files].sort((lhs, rhs) =>
      naturalCompare(lhs.relativePath, rhs.relativePath)
    )
    for (const file of files) {
      const baseTitle = pathWithoutExtension(file.fileName)
      const count = (usedTitles.get(baseTitle) ?? 0) + 1
      usedTitles.set(baseTitle, count)
      let title: string
      if (count > 1) {
        const parts = file.relativePath.split('/')
        const folder = parts.length >= 2 ? parts[parts.length - 2] : ''
        title = folder === '' ? `${baseTitle} (${count})` : `${baseTitle} · ${folder}`
      } else {
        title = baseTitle
      }
      let rawURL: string
      switch (file.provider) {
        case 'quark':
          rawURL = WoggEpisodeURL.make(
            shareID,
            file.fileID,
            file.fileToken ?? '',
            file.parentID,
            file.fileName
          )
          break
        case 'uc':
          rawURL = WoggEpisodeURL.makeUC(
            shareID,
            file.fileID,
            file.fileToken ?? '',
            file.parentID,
            file.fileName,
            passcode
          )
          break
        case 'aliyun':
          rawURL = WoggEpisodeURL.makeAliyun(
            shareID,
            file.fileID,
            file.driveID ?? '',
            file.fileName,
            passcode
          )
          break
      }
      episodes.push({ id: episodes.length, title, rawURL })
    }
    return episodes
  }

  async resolvePlayback(
    file: CloudDriveShareFile,
    shareID: string,
    passcode: string,
    options: CloudDrivePlaybackOptions = {}
  ): Promise<CloudDrivePlaybackInfo> {
    switch (file.provider) {
      case 'quark':
        return this.quark.playbackInfo(file, shareID, passcode, options)
      case 'aliyun':
        if (!file.driveID) {
          throw new CloudDriveProviderError(
            'aliyun',
            'invalidResponse',
            '阿里云盘选集缺少 drive 标识'
          )
        }
        return this.aliyun.playbackInfo(file, shareID, passcode, options)
      case 'uc':
        return this.uc.playbackInfo(file, shareID, passcode, options)
    }
  }

  async resolveEpisodePlayback(
    rawURL: string,
    options: CloudDrivePlaybackOptions = {}
  ): Promise<CloudDrivePlaybackInfo> {
    const request = cloudFileFromWoggEpisode(rawURL)
    if (!request) {
      throw new CMSError('invalidResponse', '无法识别的云盘选集地址')
    }
    return this.resolvePlayback(request.file, request.shareID, request.passcode, options)
  }
}

export type { CMSPlaySource } from './cmsModels'
