import { htmlToPlain } from './htmlText'
import {
  type JsonObject,
  type JsonValue,
  asObject,
  getInt,
  looseString,
  nonEmptyString
} from './jsonValue'
import { CMSError, type CMSVideoSummary } from './cmsModels'

/** Shared by CMS list and resource-detail parsing; not a public Core entry point. */
export function decodeJson(input: Uint8Array | string): JsonObject {
  let text: string
  if (typeof input === 'string') {
    text = input
  } else {
    if (!input || input.length === 0) {
      throw new CMSError('invalidJSON', '响应内容为空')
    }
    let decoded = new TextDecoder('utf-8').decode(input)
    // If UTF-8 produced mostly replacement chars, try UTF-16 fallback.
    if (decoded.includes('\uFFFD') && input.length >= 2) {
      try {
        const utf16 = new TextDecoder('utf-16').decode(input)
        if (!utf16.includes('\uFFFD')) decoded = utf16
      } catch {
        // keep utf-8 text
      }
    }
    text = decoded
  }
  if (text.startsWith('\uFEFF')) text = text.slice(1)
  let trimmed = text.trim()
  if (trimmed === '') throw new CMSError('invalidJSON', '响应内容为空')

  // JSONP wrappers such as `callback({...});`
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    const open = trimmed.indexOf('(')
    const close = trimmed.lastIndexOf(')')
    if (open !== -1 && close !== -1 && open < close) {
      const prefix = trimmed.slice(0, open).trim()
      if (prefix !== '' && /^[A-Za-z0-9_$.]+$/.test(prefix)) {
        trimmed = trimmed.slice(open + 1, close).trim()
      }
    }
  }

  const first = trimmed[0]
  if (first !== '{' && first !== '[') {
    const lower = trimmed.toLowerCase()
    if (lower.startsWith('<!doctype html') || lower.startsWith('<html') || lower.startsWith('<')) {
      throw new CMSError('invalidJSON', '接口返回了 HTML 页面而不是 JSON（可能是错误页、防盗链或接口地址错误）')
    }
    if (trimmed.length <= 120 && !trimmed.includes('\n')) {
      throw new CMSError('apiError', `接口返回：${trimmed}`)
    }
    throw new CMSError('invalidJSON', '接口返回内容不是 JSON（格式错误）')
  }

  let parsed: JsonValue
  try {
    parsed = JSON.parse(trimmed) as JsonValue
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new CMSError('invalidJSON', `JSON 解析失败（${detail}）`)
  }
  const root = asObject(parsed)
  if (!root) throw new CMSError('invalidJSON', 'JSON 根节点不是对象')
  return root
}

export function firstString(
  object: JsonObject,
  keys: string[],
  stripHTML = false,
  preserveLineBreaks = false
): string | undefined {
  for (const key of keys) {
    if (!(key in object)) continue
    const raw = looseString(object[key])
    if (raw === undefined) continue
    const trimmed = raw.trim()
    if (trimmed === '') continue
    const text = stripHTML ? htmlToPlain(trimmed, preserveLineBreaks) : trimmed
    if (text !== '') return text
  }
  return undefined
}

export function checkApiError(root: JsonObject): void {
  if (getInt(root, 'code') === 0) {
    const message =
      nonEmptyString(root.msg) ?? nonEmptyString(root.message) ?? nonEmptyString(root.error) ?? 'code=0'
    throw new CMSError('apiError', message)
  }
  const hasAnyKnown = 'list' in root || 'class' in root || 'classes' in root || 'data' in root
  if (!hasAnyKnown) {
    const error = nonEmptyString(root.error) ?? nonEmptyString(root.err)
    if (error !== undefined) throw new CMSError('apiError', error)
  }
}

function resolveURLString(raw: string, baseURL?: string): string | undefined {
  let text = raw.trim()
  if (text === '') return undefined
  if (text.startsWith('//')) text = `https:${text}`
  text = text.replace(/ /g, '%20')
  try {
    const url = new URL(text)
    if (url.protocol) return url.toString()
  } catch {
    // try relative
  }
  if (baseURL) {
    try {
      return new URL(text, baseURL).toString()
    } catch {
      return undefined
    }
  }
  return undefined
}

export function parseSummary(value: JsonValue, baseURL?: string): CMSVideoSummary | undefined {
  const object = asObject(value)
  if (!object) return undefined
  const id = firstString(object, ['vod_id', 'id', 'video_id', 'vid', 'vodId'])
  if (id === undefined) return undefined
  const name = firstString(object, ['vod_name', 'name', 'title', 'vodName'], true)
  if (name === undefined) return undefined
  const summary: CMSVideoSummary = { id, name }
  const rawPoster = firstString(object, [
    'vod_pic',
    'pic',
    'cover',
    'vod_pic_thumb',
    'poster',
    'img',
    'vodPic'
  ])
  if (rawPoster !== undefined) {
    const poster = resolveURLString(rawPoster, baseURL)
    if (poster !== undefined) summary.posterURL = poster
  }
  const remarks = firstString(object, ['vod_remarks', 'remarks', 'note', 'vod_note', 'vod_serial', 'state'], true)
  if (remarks !== undefined) summary.remarks = remarks
  const year = firstString(object, ['vod_year', 'year'], true)
  if (year !== undefined) summary.year = year
  const typeName = firstString(object, ['type_name', 'typeName', 'vod_class'], true)
  if (typeName !== undefined) summary.typeName = typeName
  const categoryId = firstString(object, ['type_id', 'typeId'])
  if (categoryId !== undefined) summary.categoryId = categoryId
  return summary
}
