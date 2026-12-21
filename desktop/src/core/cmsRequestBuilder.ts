/**
 * Apple CMS JSON API URL builder. Mirrors CMSRequestBuilder.swift: managed
 * query keys (ac, t, pg, wd, ids) are replaced while extra provider params
 * (at, from, custom tokens...) are preserved.
 */

import { CMSError } from './cmsModels'

const MANAGED_KEYS = new Set(['ac', 't', 'pg', 'wd', 'ids'])

export class CMSURLBuilderError extends Error {
  readonly code: 'invalidBaseURL' | 'emptyKeyword' | 'emptyVideoID'
  constructor(code: 'invalidBaseURL' | 'emptyKeyword' | 'emptyVideoID', detail?: string) {
    super(formatBuilderError(code, detail))
    this.name = 'CMSURLBuilderError'
    this.code = code
  }
}

function formatBuilderError(code: string, detail?: string): string {
  switch (code) {
    case 'invalidBaseURL':
      return `站点接口地址无效：${detail ?? ''}`
    case 'emptyKeyword':
      return '请输入搜索关键词'
    case 'emptyVideoID':
      return '影片 ID 不能为空'
    default:
      return detail ?? code
  }
}

function encodeQueryComponent(value: string): string {
  return encodeURIComponent(value)
}

function buildURL(baseURL: string, query: Array<[string, string]>): string {
  let url: URL
  try {
    url = new URL(baseURL)
  } catch {
    throw new CMSURLBuilderError('invalidBaseURL', baseURL)
  }
  const scheme = url.protocol.replace(/:$/, '').toLowerCase()
  if (scheme !== 'http' && scheme !== 'https') {
    throw new CMSURLBuilderError('invalidBaseURL', '仅支持 http/https 地址')
  }
  if (!url.hostname) {
    throw new CMSURLBuilderError('invalidBaseURL', '缺少主机名')
  }
  const preserved: Array<[string, string]> = []
  if (url.search && url.search.length > 1) {
    for (const part of url.search.slice(1).split('&')) {
      if (part === '') continue
      const eq = part.indexOf('=')
      const rawName = eq === -1 ? part : part.slice(0, eq)
      const rawValue = eq === -1 ? '' : part.slice(eq + 1)
      let name: string
      let value: string
      try {
        name = decodeURIComponent(rawName.replace(/\+/g, ' '))
        value = decodeURIComponent(rawValue.replace(/\+/g, ' '))
      } catch {
        name = rawName
        value = rawValue
      }
      if (!MANAGED_KEYS.has(name.toLowerCase())) {
        preserved.push([name, value])
      }
    }
  }
  const all = [...preserved, ...query]
  const queryString = all
    .map(([name, value]) => `${encodeQueryComponent(name)}=${encodeQueryComponent(value)}`)
    .join('&')
  url.search = queryString === '' ? '' : `?${queryString}`
  url.hash = ''
  return url.toString()
}

export const CMSRequestBuilder = {
  categoriesURL(baseURL: string): string {
    return buildURL(baseURL, [['ac', 'list']])
  },

  videosURL(baseURL: string, categoryId: string | undefined, page: number): string {
    const query: Array<[string, string]> = [['ac', 'videolist']]
    const category = categoryId?.trim()
    if (category) query.push(['t', category])
    query.push(['pg', String(Math.max(1, Math.trunc(page)))])
    return buildURL(baseURL, query)
  },

  searchURL(baseURL: string, keyword: string, page: number): string {
    const trimmed = keyword.trim()
    if (trimmed === '') throw new CMSURLBuilderError('emptyKeyword')
    return buildURL(baseURL, [
      ['ac', 'videolist'],
      ['wd', trimmed],
      ['pg', String(Math.max(1, Math.trunc(page)))]
    ])
  },

  detailURL(baseURL: string, videoId: string): string {
    const id = videoId.trim()
    if (id === '') throw new CMSURLBuilderError('emptyVideoID')
    return buildURL(baseURL, [
      ['ac', 'detail'],
      ['ids', id]
    ])
  },

  legacyDetailURL(baseURL: string, videoId: string): string {
    const id = videoId.trim()
    if (id === '') throw new CMSURLBuilderError('emptyVideoID')
    return buildURL(baseURL, [
      ['ac', 'videolist'],
      ['ids', id]
    ])
  }
}

export { CMSError }
