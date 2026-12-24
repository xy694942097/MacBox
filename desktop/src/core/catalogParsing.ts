/** Tolerant source-category, resource-summary and Catalog-page parsing. */

import type { CatalogPage, CatalogResourceSummary, SourceCategory } from './catalog'
import { SourceError } from './sourceError'
import { JsonObject, JsonValue, asArray, asObject, getInt, isNull, nonEmptyString } from './jsonValue'
import { checkApiError, decodeJson, firstString, resolveURLString } from './cmsParsingShared'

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

export function parseSourceCategories(input: Uint8Array | string): SourceCategory[] {
  const root = decodeJson(input)
  checkApiError(root)

  const classValue = findClassValue(root)
  let rawItems: JsonValue[]
  if (classValue !== undefined) {
    const array = asArray(classValue)
    if (!array) throw new SourceError('invalidResponse', 'class 字段不是数组')
    rawItems = array
  } else if (asArray(root.data)) {
    rawItems = asArray(root.data) as JsonValue[]
  } else {
    return []
  }

  const categories: SourceCategory[] = []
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

interface LocatedList {
  elements: JsonValue[]
  metadataContainer: JsonObject
}

function locateList(root: JsonObject): LocatedList | undefined {
  if ('list' in root) {
    const array = asArray(root.list)
    if (!array) throw new SourceError('invalidResponse', 'list 字段不是数组')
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
        if (!listArray) throw new SourceError('invalidResponse', 'data.list 字段不是数组')
        return { elements: listArray, metadataContainer: dataObject }
      }
      if ('videos' in dataObject) {
        const videosArray = asArray(dataObject.videos)
        if (!videosArray) throw new SourceError('invalidResponse', 'data.videos 字段不是数组')
        return { elements: videosArray, metadataContainer: dataObject }
      }
      return undefined
    }
    return undefined
  }
  const resultObject = asObject(root.result)
  if (resultObject && 'list' in resultObject) {
    const listArray = asArray(resultObject.list)
    if (!listArray) throw new SourceError('invalidResponse', 'result.list 字段不是数组')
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

export function parseCatalogResourceSummary(
  value: JsonValue,
  baseURL?: string,
  selected?: CatalogResourceSummary
): CatalogResourceSummary | undefined {
  const object = asObject(value)
  if (!object) return undefined
  const id = firstString(object, ['vod_id', 'id', 'video_id', 'vid', 'vodId'])
  if (id === undefined) return undefined
  const name = firstString(object, ['vod_name', 'name', 'title', 'vodName'], true)
    ?? (selected?.id === id ? selected.name.trim() : undefined)
  if (!name) return undefined
  const summary: CatalogResourceSummary = { id, name }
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

export function parseCatalogPage(input: Uint8Array | string, baseURL?: string): CatalogPage {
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
    if (error !== undefined) throw new SourceError('apiError', error)
    throw new SourceError('invalidResponse', '响应缺少 list 数组')
  }

  const items: CatalogResourceSummary[] = []
  for (const raw of rawItems) {
    const summary = parseCatalogResourceSummary(raw, baseURL)
    if (summary) items.push(summary)
  }
  if (rawItems.length > 0 && items.length === 0) {
    throw new SourceError('invalidResponse', '列表条目缺少可识别的影片字段（需要 id 与名称）')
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

  const result: CatalogPage = { items, page, pageCount }
  if (total !== undefined) result.total = total
  if (limit !== undefined) result.limit = limit
  return result
}
