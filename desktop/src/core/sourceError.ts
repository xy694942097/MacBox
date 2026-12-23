/** Source-independent response errors shared by source adapters and parsers. */

export type SourceErrorCode =
  | 'invalidURL'
  | 'invalidKeyword'
  | 'invalidVideoID'
  | 'network'
  | 'httpStatus'
  | 'invalidJSON'
  | 'invalidResponse'
  | 'apiError'
  | 'emptyDetail'

export class SourceError extends Error {
  readonly code: SourceErrorCode
  readonly detail?: string | number

  constructor(code: SourceErrorCode, detail?: string | number) {
    super(formatSourceError(code, detail))
    // Preserve the public runtime name used by existing CMS/IPC consumers.
    this.name = 'CMSError'
    this.code = code
    this.detail = detail
  }
}

export function formatSourceError(code: SourceErrorCode, detail?: string | number): string {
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
