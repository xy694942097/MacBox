/**
 * Tolerant parser for Apple CMS JSON responses (ac=list, ac=videolist,
 * ac=detail).
 */

import {
  JsonObject,
  JsonValue,
  asArray,
  asObject,
  getInt,
  intValue,
  isNull,
  nonEmptyString
} from './jsonValue'
import { CMSCategory, CMSError, CMSPage, CMSVideoSummary } from './cmsModels'
import { checkApiError, decodeJson, firstString, parseSummary } from './cmsParsingSupport'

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

export { decodeJson as decodeCMSJson } from './cmsParsingSupport'
export {
  parseResourceDetail as parseCMSDetail,
  parseResourcePlaySources as parsePlaySources
} from './resourceDetailParsing'
