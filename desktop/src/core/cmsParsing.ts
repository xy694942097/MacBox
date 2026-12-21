/**
 * Tolerant parser for Apple CMS JSON responses (ac=list, ac=videolist,
 * ac=detail), ported from CMSParsing.swift.
 */

import {
  JsonObject,
  JsonValue,
  asArray,
  asObject,
  getInt,
  intValue,
  isNull,
  looseString,
  nonEmptyString
} from './jsonValue'
import { htmlToPlain } from './htmlText'
import {
  CMSCategory,
  CMSEpisode,
  CMSError,
  CMSPage,
  CMSPlaySource,
  CMSVideoDetail,
  CMSVideoSummary
} from './cmsModels'

function decodeJson(input: Uint8Array | string): JsonObject {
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

function firstString(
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

function hasKeys(object: JsonObject, keys: string[]): boolean {
  return keys.some((key) => key in object)
}

function checkApiError(root: JsonObject): void {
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

// MARK: - Categories

function findClassValue(root: JsonObject): JsonValue | undefined {
  const keys = ['class', 'classes', 'types', 'type_list']
  for (const key of keys) {
    if (key in root && !isNull(root[key])) return root[key]
  }
  const data = asObject(root.data)
  if (data) {
    for (const key of keys) {
      if (key in data && !isNull(data[key])) return data[key]
    }
  }
  return undefined
}

export function parseCMSCategories(input: Uint8Array | string): CMSCategory[] {
  const root = decodeJson(input)
  checkApiError(root)

  const classValue = findClassValue(root)
  let rawItems: JsonValue[]
  if (classValue !== undefined) {
    const array = asArray(classValue)
    if (!array) throw new CMSError('invalidResponse', 'class 字段不是数组')
    rawItems = array
  } else if (asArray(root.data)) {
    rawItems = asArray(root.data) as JsonValue[]
  } else {
    return []
  }

  const categories: CMSCategory[] = []
  const seen = new Set<string>()
  for (const item of rawItems) {
    const object = asObject(item)
    if (!object) continue
    const id = firstString(object, ['type_id', 'typeId', 'id', 'tid', 'value'])
    if (id === undefined) continue
    const rawName = firstString(object, ['type_name', 'typeName', 'name', 'title', 'label'], true)
    const name = rawName && rawName !== '' ? rawName : `分类 ${id}`
    if (!seen.has(id)) {
      seen.add(id)
      categories.push({ id, name })
    }
  }
  return categories
}

// MARK: - List / search

interface LocatedList {
  elements: JsonValue[]
  metadataContainer: JsonObject
}

function locateList(root: JsonObject): LocatedList | undefined {
  if ('list' in root) {
    const array = asArray(root.list)
    if (!array) throw new CMSError('invalidResponse', 'list 字段不是数组')
    return { elements: array, metadataContainer: root }
  }
  if ('data' in root) {
    const dataValue = root.data
    const array = asArray(dataValue)
    if (array) return { elements: array, metadataContainer: root }
    const dataObject = asObject(dataValue)
    if (dataObject) {
      if ('list' in dataObject) {
        const listArray = asArray(dataObject.list)
        if (!listArray) throw new CMSError('invalidResponse', 'data.list 字段不是数组')
        return { elements: listArray, metadataContainer: dataObject }
      }
      if ('videos' in dataObject) {
        const videosArray = asArray(dataObject.videos)
        if (!videosArray) throw new CMSError('invalidResponse', 'data.videos 字段不是数组')
        return { elements: videosArray, metadataContainer: dataObject }
      }
      return undefined
    }
    return undefined
  }
  const resultObject = asObject(root.result)
  if (resultObject && 'list' in resultObject) {
    const listArray = asArray(resultObject.list)
    if (!listArray) throw new CMSError('invalidResponse', 'result.list 字段不是数组')
    return { elements: listArray, metadataContainer: resultObject }
  }
  return undefined
}

function metaInt(container: JsonObject, root: JsonObject, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = getInt(container, key)
    if (value !== undefined) return value
  }
  for (const key of keys) {
    const value = getInt(root, key)
    if (value !== undefined) return value
  }
  const data = asObject(root.data)
  if (data) {
    for (const key of keys) {
      const value = getInt(data, key)
      if (value !== undefined) return value
    }
  }
  return undefined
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

function parseSummary(value: JsonValue, baseURL?: string): CMSVideoSummary | undefined {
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

export function parseCMSList(input: Uint8Array | string, baseURL?: string): CMSPage {
  const root = decodeJson(input)
  checkApiError(root)

  const located = locateList(root)
  let rawItems: JsonValue[]
  let metadataContainer: JsonObject = root
  if (located) {
    rawItems = located.elements
    metadataContainer = located.metadataContainer
  } else if ('class' in root || 'classes' in root) {
    rawItems = []
  } else {
    const error = nonEmptyString(root.error) ?? nonEmptyString(root.err)
    if (error !== undefined) throw new CMSError('apiError', error)
    throw new CMSError('invalidResponse', '响应缺少 list 数组')
  }

  const items: CMSVideoSummary[] = []
  for (const raw of rawItems) {
    const summary = parseSummary(raw, baseURL)
    if (summary) items.push(summary)
  }
  if (rawItems.length > 0 && items.length === 0) {
    throw new CMSError('invalidResponse', '列表条目缺少可识别的影片字段（需要 id 与名称）')
  }

  const page = Math.max(
    1,
    metaInt(metadataContainer, root, ['page', 'pageindex', 'current_page', 'curpage']) ?? 1
  )
  const limit = metaInt(metadataContainer, root, ['limit', 'page_size', 'pagesize'])
  const total = metaInt(metadataContainer, root, ['total', 'recordcount', 'total_count', 'count'])
  let pageCount =
    metaInt(metadataContainer, root, ['pagecount', 'page_count', 'pages', 'totalpages', 'total_pages']) ?? 0
  if (pageCount === 0 && total !== undefined && limit !== undefined && limit > 0) {
    pageCount = Math.ceil(total / limit)
  }
  if (pageCount < page) pageCount = page

  const result: CMSPage = { items, page, pageCount }
  if (total !== undefined) result.total = total
  if (limit !== undefined) result.limit = limit
  return result
}

// MARK: - Detail

function looksLikeVideo(object: JsonObject): boolean {
  const hasID = firstString(object, ['vod_id', 'id', 'video_id', 'vid', 'vodId']) !== undefined
  const hasName = firstString(object, ['vod_name', 'name', 'title', 'vodName'], true) !== undefined
  return hasID && hasName
}

function locateDetail(root: JsonObject): JsonValue | undefined {
  if ('list' in root) {
    const listValue = root.list
    const array = asArray(listValue)
    if (!array) {
      if (asObject(listValue)) {
        return listValue
      }
      throw new CMSError('invalidResponse', 'list 字段不是数组或对象')
    }
    if (array.length === 0) throw new CMSError('emptyDetail', '接口未返回该影片详情')
    return array[0]
  }
  if ('data' in root) {
    const dataValue = root.data
    const array = asArray(dataValue)
    if (array) {
      if (array.length === 0) throw new CMSError('emptyDetail', '接口未返回该影片详情')
      return array[0]
    }
    const dataObject = asObject(dataValue)
    if (dataObject) {
      if ('list' in dataObject) {
        const listArray = asArray(dataObject.list)
        if (!listArray) throw new CMSError('invalidResponse', 'data.list 字段不是数组')
        if (listArray.length === 0) throw new CMSError('emptyDetail', '接口未返回该影片详情')
        return listArray[0]
      }
      if (looksLikeVideo(dataObject)) return dataObject
      const vodObject = asObject(dataObject.vod)
      if (vodObject) return vodObject
      return undefined
    }
    return undefined
  }
  if (looksLikeVideo(root)) return root
  return undefined
}

// MARK: - Play URLs

function parseEpisodes(group: string): CMSEpisode[] {
  const lines = group.split('#')
  const episodes: CMSEpisode[] = []
  const seen = new Set<string>()
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line === '') continue
    const number = String(episodes.length + 1).padStart(2, '0')
    let title: string
    let url: string
    const dollarIndex = line.indexOf('$')
    if (dollarIndex !== -1) {
      const rawTitle = line.slice(0, dollarIndex)
      const rawURL = line.slice(dollarIndex + 1)
      title = htmlToPlain(rawTitle)
      url = rawURL.trim()
    } else if (line.includes('://') || line.startsWith('//')) {
      title = number
      url = line
    } else {
      title = htmlToPlain(line)
      url = ''
    }
    const finalTitle = title === '' ? number : title
    const identity = `${finalTitle}\u001F${url}`
    if (seen.has(identity)) continue
    seen.add(identity)
    episodes.push({ id: episodes.length, title: finalTitle, rawURL: url })
  }
  return episodes
}

export function parsePlaySources(playFrom?: string | null, playURL?: string | null): CMSPlaySource[] {
  const rawURL = (playURL ?? '').trim()
  if (rawURL === '') return []
  const fromParts = (playFrom ?? '').split('$$$').map((part) => htmlToPlain(part))
  const urlGroups = rawURL.split('$$$')
  const sources: CMSPlaySource[] = []
  urlGroups.forEach((group, groupIndex) => {
    const episodes = parseEpisodes(group)
    if (episodes.length === 0) return
    let name = groupIndex < fromParts.length ? fromParts[groupIndex] : ''
    if (name === '') name = `线路 ${sources.length + 1}`
    sources.push({ id: sources.length, name, episodes })
  })
  return sources
}

function looseJoinedString(value: JsonValue | undefined): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return looseString(value)
  if (Array.isArray(value)) {
    return value
      .map((item) => looseString(item))
      .filter((item): item is string => item !== undefined)
      .join('$$$')
  }
  return undefined
}

export function parseCMSDetail(input: Uint8Array | string, baseURL?: string): CMSVideoDetail {
  const root = decodeJson(input)
  checkApiError(root)

  const videoValue = locateDetail(root)
  if (videoValue === undefined) throw new CMSError('invalidResponse', '响应缺少影片详情')
  const object = asObject(videoValue)
  if (!object) throw new CMSError('invalidResponse', '影片详情不是 JSON 对象')
  const summary = parseSummary(videoValue, baseURL)
  if (!summary) throw new CMSError('invalidResponse', '详情缺少影片 ID 或名称')

  const detail: CMSVideoDetail = {
    summary,
    playSources: parsePlaySources(
      looseJoinedString(object.vod_play_from ?? object.play_from ?? object.playFrom),
      looseJoinedString(object.vod_play_url ?? object.play_url ?? object.playUrl)
    )
  }
  const content = firstString(
    object,
    ['vod_content', 'content', 'vod_blurb', 'vod_des', 'description', 'intro'],
    true,
    true
  )
  if (content !== undefined) detail.content = content
  const director = firstString(object, ['vod_director', 'director'], true)
  if (director !== undefined) detail.director = director
  const actors = firstString(object, ['vod_actor', 'actor', 'actors'], true)
  if (actors !== undefined) detail.actors = actors
  const area = firstString(object, ['vod_area', 'area', 'vod_country'], true)
  if (area !== undefined) detail.area = area
  const language = firstString(object, ['vod_lang', 'lang', 'language'], true)
  if (language !== undefined) detail.language = language
  const score = firstString(object, ['vod_score', 'score', 'rating'])
  if (score !== undefined) detail.score = score
  const updatedAt = firstString(object, [
    'vod_time',
    'update_time',
    'vod_pubdate',
    'pubdate',
    'vod_addtime',
    'last'
  ])
  if (updatedAt !== undefined) detail.updatedAt = updatedAt
  return detail
}

export { decodeJson as decodeCMSJson }
