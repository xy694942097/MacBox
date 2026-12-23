/** CMS list models and shared response errors. Detail aliases keep IPC and persisted data compatible. */

import type { MediaFormat } from './media'

export type {
  ResourceDetail as CMSVideoDetail,
  ResourceEpisode as CMSEpisode,
  ResourcePlaySource as CMSPlaySource
} from './resourceDetail'

export interface CMSCategory {
  id: string
  name: string
}

export interface CMSVideoSummary {
  id: string
  name: string
  posterURL?: string
  remarks?: string
  year?: string
  typeName?: string
  categoryId?: string
}

export interface CMSPage<T extends CMSVideoSummary = CMSVideoSummary> {
  items: T[]
  page: number
  pageCount: number
  total?: number
  limit?: number
  /** Main-process capability hint; never supplied by or cached as upstream data. */
  categoryFilterUnsupported?: boolean
}

export function pageHasMore(page: Pick<CMSPage, 'page' | 'pageCount'>): boolean {
  return page.page < page.pageCount
}

export type CMSErrorCode =
  | 'invalidURL'
  | 'invalidKeyword'
  | 'invalidVideoID'
  | 'network'
  | 'httpStatus'
  | 'invalidJSON'
  | 'invalidResponse'
  | 'apiError'
  | 'emptyDetail'

export class CMSError extends Error {
  readonly code: CMSErrorCode
  readonly detail?: string | number

  constructor(code: CMSErrorCode, detail?: string | number) {
    super(formatCMSError(code, detail))
    this.name = 'CMSError'
    this.code = code
    this.detail = detail
  }
}

export function formatCMSError(code: CMSErrorCode, detail?: string | number): string {
  switch (code) {
    case 'invalidURL':
      return `接口地址无效：${detail ?? ''}`
    case 'invalidKeyword':
      return '请输入搜索关键词'
    case 'invalidVideoID':
      return '影片 ID 不能为空'
    case 'network':
      return `网络请求失败：${detail ?? ''}`
    case 'httpStatus':
      return `服务器返回 HTTP ${detail}`
    case 'invalidJSON':
      return `接口返回格式错误：${detail ?? ''}`
    case 'invalidResponse':
      return `接口响应无法识别：${detail ?? ''}`
    case 'apiError':
      return `接口返回错误：${detail ?? ''}`
    case 'emptyDetail':
      return `${detail ?? '接口未返回影片详情'}`
  }
}

export interface EpisodeMediaInfo {
  format: MediaFormat
  playable: boolean
}
