/**
 * Tolerant parser for Apple CMS detail responses. Category/list parsing lives in
 * catalogParsing.ts; the legacy parseCMS* exports below keep existing callers stable.
 */

import { JsonObject, JsonValue, asArray, asObject, intValue, looseString } from './jsonValue'
import { htmlToPlain } from './htmlText'
import { CMSEpisode, CMSError, CMSPlaySource, CMSVideoDetail } from './cmsModels'
import { parseCatalogResourceSummary as parseSummary } from './catalogParsing'
import { checkApiError, decodeJson, firstString, hasKeys, resolveURLString } from './cmsParsingShared'

export { parseSourceCategories as parseCMSCategories, parseCatalogPage as parseCMSList } from './catalogParsing'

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
