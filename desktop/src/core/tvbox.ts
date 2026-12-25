/**
 * TVBox-style configuration models, tolerant JSON/JSONC/base64 decoder,
 * parser and conservative site classifier, including the FongMi
 * decoder/parser behavior documented in THIRD_PARTY_NOTICES.md.
 */

import {
  JsonValue,
  JsonObject,
  asArray,
  asObject,
  boolValue,
  decodeTextBytes,
  decodeUtf8,
  getBool,
  getNonEmptyString,
  looseString,
  nonEmptyString
} from './jsonValue'

export type SiteUnsupportedKind =
  | 'cspSpider'
  | 'jarDexSpider'
  | 'pythonSpider'
  | 'xmlCMS'
  | 'remoteSpider'
  | 'specialParser'
  | 'missingAPI'
  | 'invalidAPI'
  | 'unknownType'

export interface SiteUnsupportedReason {
  kind: SiteUnsupportedKind
  code: string
  message: string
}

export type SiteCompatibility =
  | { kind: 'appleCMSJSON'; baseURL: string }
  | { kind: 'huyaLive'; baseURL: string }
  | { kind: 'woggCloud'; baseURL: string }
  | { kind: 'jsSpider' }
  | { kind: 'androidSpider' }
  | { kind: 'pythonSpider' }
  | { kind: 'unsupported'; reason: SiteUnsupportedReason }

type SourceKind = SiteCompatibility['kind']

// Every SourceKind needs an explicit decision. Unknown runtime values fail closed
// as Spider so a missing registration cannot bypass per-site authorization.
const SOURCE_KIND_METADATA = {
  appleCMSJSON: { spider: false },
  huyaLive: { spider: false },
  woggCloud: { spider: false },
  jsSpider: { spider: true },
  androidSpider: { spider: true },
  pythonSpider: { spider: true },
  unsupported: { spider: false }
} as const satisfies Record<SourceKind, { spider: boolean }>

export type SpiderSourceKind = {
  [Kind in SourceKind]: (typeof SOURCE_KIND_METADATA)[Kind]['spider'] extends true ? Kind : never
}[SourceKind]

export function isSpiderSourceKind(sourceKind: SourceKind): sourceKind is SpiderSourceKind {
  const metadata: { spider: boolean } | undefined = SOURCE_KIND_METADATA[sourceKind]
  return metadata?.spider ?? true
}

export function requiresSpiderAuthorization(compatibility: SiteCompatibility): boolean {
  return isSpiderSourceKind(compatibility.kind)
}

export interface TVBoxSite {
  key: string
  name: string
  type?: string
  api: string
  searchable: boolean
  quickSearch: boolean
  filterable: boolean
  jar?: string
  /** Inherited root spider descriptor, retained for accurate classification. */
  spider?: string
  ext?: string
  compatibility: SiteCompatibility
}

export interface TVBoxConfig {
  name?: string
  author?: string
  sites: TVBoxSite[]
  parseCount: number
  warnings: string[]
}

export type TVBoxConfigErrorCode =
  | 'emptyContent'
  | 'invalidEncoding'
  | 'invalidJSON'
  | 'unsupportedContent'
  | 'invalidRoot'
  | 'missingSites'
  | 'invalidSites'
  | 'encryptedConfig'

export class TVBoxConfigError extends Error {
  readonly code: TVBoxConfigErrorCode
  readonly detail?: string

  constructor(code: TVBoxConfigErrorCode, detail?: string) {
    super(formatTVBoxConfigError(code, detail))
    this.name = 'TVBoxConfigError'
    this.code = code
    this.detail = detail
  }
}

export function formatTVBoxConfigError(code: TVBoxConfigErrorCode, detail?: string): string {
  switch (code) {
    case 'emptyContent':
      return '配置内容为空'
    case 'invalidEncoding':
      return '配置文件不是有效的 UTF-8 文本'
    case 'invalidJSON':
      return `配置不是有效的 JSON：${detail ?? ''}`
    case 'unsupportedContent':
      return detail ?? '服务器返回的内容不是可识别的 TVBox 配置'
    case 'invalidRoot':
      return '配置根节点必须是 JSON 对象'
    case 'missingSites':
      return '配置缺少 sites 数组，不是可识别的 TVBox 风格配置'
    case 'invalidSites':
      return '配置中的 sites 字段必须是数组'
    case 'encryptedConfig':
      return detail ?? '配置使用 2423 加密格式，但无法解密'
  }
}

export function isSupportedSite(site: TVBoxSite): boolean {
  return site.compatibility.kind !== 'unsupported'
}

export function compatibilityBaseURL(compatibility: SiteCompatibility): string | undefined {
  return compatibility.kind === 'appleCMSJSON' ||
    compatibility.kind === 'huyaLive' ||
    compatibility.kind === 'woggCloud'
    ? compatibility.baseURL
    : undefined
}

export function compatibilityUnsupportedReason(
  compatibility: SiteCompatibility
): SiteUnsupportedReason | undefined {
  return compatibility.kind === 'unsupported' ? compatibility.reason : undefined
}

export function compatibilityBadgeText(compatibility: SiteCompatibility): string {
  switch (compatibility.kind) {
    case 'appleCMSJSON':
      return 'CMS JSON'
    case 'huyaLive':
      return '直播'
    case 'woggCloud':
      return '云盘聚合'
    case 'jsSpider':
      return 'JS Spider'
    case 'androidSpider':
      return 'Android Spider'
    case 'pythonSpider':
      return 'Python Spider'
    case 'unsupported':
      return '不支持'
  }
}

function urlHost(urlString: string): string {
  try {
    return new URL(urlString).host
  } catch {
    return urlString
  }
}

export function compatibilitySummaryText(compatibility: SiteCompatibility): string {
  switch (compatibility.kind) {
    case 'appleCMSJSON':
      return `苹果 CMS JSON · ${urlHost(compatibility.baseURL)}`
    case 'huyaLive':
      return '虎牙公开直播 · FLV / HLS'
    case 'woggCloud':
      return `玩偶哥哥网页 + 云盘 · ${urlHost(compatibility.baseURL)}`
    case 'jsSpider':
      return 'JS/drpy2 Spider · 沙箱隔离 · 需逐源启用'
    case 'androidSpider':
      return 'Android/DEX Spider · 独立 Java 17 进程 · 需逐源启用'
    case 'pythonSpider':
      return 'Python Spider · 独立沙箱进程 · 需逐源启用'
    case 'unsupported':
      return `不支持 · ${compatibility.reason.code}`
  }
}

export function siteIdentity(site: TVBoxSite): string {
  return `${site.key}|${site.api}|${site.name}`
}

export function supportedSites(config: TVBoxConfig): TVBoxSite[] {
  return config.sites.filter(isSupportedSite)
}

export function unsupportedSites(config: TVBoxConfig): TVBoxSite[] {
  return config.sites.filter((site) => !isSupportedSite(site))
}

// MARK: - Decoder (FongMi-compatible text normalization)

const BASE64_MARKER = /[A-Za-z0-9]{8}\*\*/

function base64DecodeLenient(payload: string): Uint8Array | undefined {
  const cleaned = payload.replace(/[^A-Za-z0-9+/=]/g, '')
  if (cleaned === '') return undefined
  // Pad if needed, then use atob which is available in Node 22+ and browsers.
  const padded = cleaned + '='.repeat((4 - (cleaned.length % 4)) % 4)
  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  } catch {
    return undefined
  }
}

export function unwrapBase64Payload(text: string): string | undefined {
  const match = BASE64_MARKER.exec(text)
  if (!match || match.index === undefined) return undefined
  const payload = text.slice(match.index + match[0].length)
  const bytes = base64DecodeLenient(payload)
  if (!bytes) return undefined
  const decoded = decodeUtf8(bytes)
  // FongMi wraps both regular configs and multi-repo indexes. Validate that
  // the payload is JSON/JSONC without requiring a single-config `sites` key.
  const normalized = normalizeConfigText(decoded).trim()
  if (!normalized.startsWith('{') && !normalized.startsWith('[')) return undefined
  try {
    const value = JSON.parse(normalized) as unknown
    if (value !== null && typeof value === 'object') return decoded
  } catch {
    // An arbitrary image can contain marker-like bytes; it is not a wrapper.
  }
  return undefined
}

/**
 * Recognises the public "2423" encoding of shared TVBox configs. It is a wrapper
 * around the whole document, not a user credential: the body is hex text that
 * decodes to `"$#" + key + "#$" + AES cipher + 13 seed bytes` (FongMi/TV
 * `Decoder.cbc`, Box line `ApiConfig.FindResult`). Only the first bytes are
 * inspected here, so this is cheap for ordinary configs.
 */
export function hasEncryptedConfigMarker(bytes: Uint8Array): boolean {
  // "2423" in ASCII
  return (
    bytes.length > 44 &&
    bytes[0] === 0x32 && bytes[1] === 0x34 && bytes[2] === 0x32 && bytes[3] === 0x33
  )
}

function hexToBytes(hex: string): Uint8Array | undefined {
  if (hex.length % 2 !== 0 || hex.length === 0) return undefined
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i += 1) {
    const value = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    if (Number.isNaN(value)) return undefined
    bytes[i] = value
  }
  return bytes
}

function printableAscii(bytes: Uint8Array): string | undefined {
  let text = ''
  for (const byte of bytes) {
    if (byte < 0x20 || byte > 0x7e) return undefined
    text += String.fromCharCode(byte)
  }
  return text
}

async function decryptAes128Cbc(cipher: Uint8Array, key: Uint8Array, iv: Uint8Array): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle || cipher.length === 0 || cipher.length % 16 !== 0) return undefined
  try {
    // Copies give plain buffers; views over a larger document are not accepted as input.
    const keyBytes = Uint8Array.from(key)
    const ivBytes = Uint8Array.from(iv)
    const cipherBytes = Uint8Array.from(cipher)
    const cryptoKey = await subtle.importKey('raw', keyBytes, 'AES-CBC', false, ['decrypt'])
    const clear = new Uint8Array(await subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, cryptoKey, cipherBytes))
    // Runtimes differ: Node removes and checks the PKCS#7 padding itself, others can
    // leave it in place. Remove it only when the text really ends with a valid padding,
    // so that a damaged or wrongly decrypted text is not accepted by accident.
    const padding = clear[clear.length - 1]
    const hasPadding =
      padding >= 1 && padding <= 16 && padding <= clear.length &&
      clear.subarray(clear.length - padding).every((byte) => byte === padding)
    return new TextDecoder('utf-8', { fatal: true }).decode(hasPadding ? clear.subarray(0, clear.length - padding) : clear)
  } catch {
    return undefined
  }
}

/**
 * Decrypts a "2423" encoded config and returns its normalized JSON text. Key and IV
 * follow the two reference clients: the key is right-padded with "0" to 16 bytes,
 * the IV is the 13 seed bytes followed by "000". FongMi/TV lower-cases the decoded
 * header, the Box line keeps its case, so both spellings are tried; a spelling is
 * accepted only when the result parses as JSON. A wrong seed changes just the first
 * 16 bytes, so looking at the start of the text is not enough. The key is only used
 * for this call; it is never returned, shown or stored.
 * Anything unexpected (not hex, no header, wrong key, bad padding, not UTF-8, not a
 * JSON document) is reported as a real error.
 */
export async function unwrapEncryptedConfigText(text: string): Promise<string> {
  const fail = () => new TVBoxConfigError(
    'encryptedConfig',
    '配置使用 2423 加密格式，但解密后没有得到有效内容（编码、密钥或填充不匹配）'
  )
  const bytes = hexToBytes(text.replace(/\s+/g, ''))
  if (!bytes) throw fail()
  const headerEnd = bytes.findIndex((byte, index) => index >= 3 && byte === 0x23 && bytes[index + 1] === 0x24)
  if (bytes[0] !== 0x24 || bytes[1] !== 0x23 || headerEnd < 0 || headerEnd > 18) throw fail()
  const key = printableAscii(bytes.subarray(2, headerEnd))
  const seed = printableAscii(bytes.subarray(bytes.length - 13))
  if (key === undefined || seed === undefined) throw fail()
  const cipher = bytes.subarray(headerEnd + 2, bytes.length - 13)
  const keySpellings = key === key.toLowerCase() ? [key] : [key, key.toLowerCase()]
  const seedSpellings = seed === seed.toLowerCase() ? [seed] : [seed, seed.toLowerCase()]
  for (const keySpelling of keySpellings) {
    const paddedKey = new TextEncoder().encode(keySpelling.padEnd(16, '0'))
    for (const seedSpelling of seedSpellings) {
      const iv = new TextEncoder().encode(seedSpelling + '000')
      const decrypted = await decryptAes128Cbc(cipher, paddedKey, iv)
      if (decrypted === undefined) continue
      const normalized = normalizeConfigText(decrypted)
      try {
        parseConfigJSONValue(normalized)
        return normalized
      } catch {
        // Not JSON: try the next spelling.
      }
    }
  }
  throw fail()
}

/**
 * Removes JSON `//` and `/* *\/` comments outside string literals while
 * preserving CRLF, emoji and variation selectors. Scans UTF-16 code units,
 * which are safe because comment markers are all BMP ASCII characters.
 */
export function stripJsonComments(text: string): string {
  let out = ''
  let i = 0
  let inString = false
  let escaped = false
  while (i < text.length) {
    const ch = text[i]
    const code = text.charCodeAt(i)
    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (code === 92) {
        escaped = true
      } else if (code === 34) {
        inString = false
      }
      i += 1
      continue
    }
    if (code === 34) {
      inString = true
      out += ch
      i += 1
      continue
    }
    if (code === 47 && text.charCodeAt(i + 1) === 47) {
      i += 2
      while (i < text.length && text.charCodeAt(i) !== 10 && text.charCodeAt(i) !== 13) {
        i += 1
      }
      continue
    }
    if (code === 47 && text.charCodeAt(i + 1) === 42) {
      i += 2
      while (
        i + 1 < text.length &&
        !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)
      ) {
        const current = text[i]
        if (current === '\n' || current === '\r') out += current
        i += 1
      }
      i = Math.min(i + 2, text.length)
      continue
    }
    out += ch
    i += 1
  }
  return out
}

export function normalizeConfigText(text: string): string {
  let value = text
  if (value.startsWith('\uFEFF')) value = value.slice(1)
  return stripJsonComments(value)
}

function isImageResponse(bytes: Uint8Array): boolean {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return true
  if (bytes.length >= 6) {
    const prefix = String.fromCharCode(...bytes.subarray(0, 6))
    if (prefix === 'GIF87a' || prefix === 'GIF89a') return true
  }
  return bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d
}

export function decodeConfigTextFromBytes(bytes: Uint8Array): string {
  if (!bytes || bytes.length === 0) {
    throw new TVBoxConfigError('emptyContent')
  }
  const lossy = decodeUtf8(bytes)
  const unwrapped = unwrapBase64Payload(lossy)
  if (unwrapped !== undefined) {
    return normalizeConfigText(unwrapped)
  }
  // Content-Type is not authoritative for TVBox sources. Inspect bytes only
  // after the supported image/base64 wrapper has had a chance to decode.
  if (isImageResponse(bytes)) {
    throw new TVBoxConfigError(
      'unsupportedContent',
      '服务器返回了图片，但未找到可识别的 TVBox base64 配置内容'
    )
  }
  const decoded = decodeTextBytes(bytes)
  if (decoded === undefined) {
    throw new TVBoxConfigError('invalidEncoding')
  }
  return normalizeConfigText(decoded)
}

/**
 * Decodes a downloaded config. Same as decodeConfigTextFromBytes(), plus the
 * "2423" encoding, whose decryption is asynchronous (Web Crypto).
 */
export async function decodeConfigDocumentBytes(bytes: Uint8Array): Promise<string> {
  if (!bytes || bytes.length === 0) {
    throw new TVBoxConfigError('emptyContent')
  }
  if (hasEncryptedConfigMarker(bytes)) {
    return unwrapEncryptedConfigText(decodeUtf8(bytes))
  }
  return decodeConfigTextFromBytes(bytes)
}

export function decodeConfigTextFromString(text: string): string {
  if (text === '') throw new TVBoxConfigError('emptyContent')
  const unwrapped = unwrapBase64Payload(text)
  if (unwrapped !== undefined) {
    return normalizeConfigText(unwrapped)
  }
  return normalizeConfigText(text)
}

// MARK: - Site classifier

function normalizedHttpURL(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  const scheme = url.protocol.replace(/:$/, '').toLowerCase()
  if (scheme !== 'http' && scheme !== 'https') return undefined
  if (!url.hostname) return undefined
  url.hash = ''
  url.protocol = `${scheme}:`
  return url.toString()
}

function pathBeforeQuery(value: string): string {
  const index = value.search(/[?#]/)
  return index === -1 ? value : value.slice(0, index)
}

function isJarOrDex(value: string): boolean {
  if (value === '') return false
  const path = pathBeforeQuery(value)
  return path.endsWith('.jar') || path.endsWith('.dex')
}

function isPython(value: string): boolean {
  if (value === '') return false
  const path = pathBeforeQuery(value)
  return path.endsWith('.py') || path.includes('python')
}

function isJavaScript(value: string): boolean {
  if (value === '') return false
  return pathBeforeQuery(value).toLowerCase().endsWith('.js')
}

export function classifySite(
  key: string,
  type: string | undefined,
  api: string,
  jar: string | undefined,
  ext?: string,
  rootSpider?: string
): SiteCompatibility {
  const lowerKey = key.toLowerCase()
  const lowerAPI = api.toLowerCase()
  const lowerType = (type ?? '').trim().toLowerCase()
  const lowerJar = (jar ?? '').trim().toLowerCase()
  const lowerRootSpider = (rootSpider ?? '').trim().toLowerCase()

  if (lowerAPI.includes('wogg')) {
    return { kind: 'woggCloud', baseURL: 'https://www.wogg.net/' }
  }

  // The native Huya adapter predates JS Spider support. Keep using it even
  // when a warehouse declares a shared root JAR for its other sources.
  // The rule entry is only a descriptor: remote JS is never fetched or evaluated.
  const isDrpy2 = /(?:^|\/)drpy2(?:\.min)?\.js$/i.test(api.trim())
  const isHuyaExt = !!ext && /(?:^|\/)(?:虎牙直播|虎牙)\.js$/i.test(ext.trim())
  if (lowerType === '3' && !jar && isDrpy2 && isHuyaExt) {
    return { kind: 'huyaLive', baseURL: 'https://www.huya.com/' }
  }

  if (lowerAPI.startsWith('csp_')) {
    if (lowerType === '3') return { kind: 'androidSpider' }
    return {
      kind: 'unsupported',
      reason: {
        kind: 'cspSpider',
        code: 'csp_ 爬虫',
        message: 'csp_ Android 爬虫必须使用 type=3；当前条目的类型无法执行。'
      }
    }
  }

  // A per-site JavaScript API is the executable entry point. Some warehouses
  // attach a shared JAR to every entry for their Android csp_ sources; that
  // metadata does not make a drpy2/JS source a DEX spider, and is never loaded.
  if (lowerType === '3' && isJavaScript(lowerAPI)) return { kind: 'jsSpider' }

  // A per-site Python script is likewise the executable entry point: type=3
  // with an api that points at one .py file. Everything else that merely
  // mentions Python (shared root spider, py_ key, python in a JAR path) stays
  // unsupported because there is no single script to run.
  if (
    (lowerType === '3' || lowerType === 'python' || lowerType === 'py') &&
    pathBeforeQuery(lowerAPI).endsWith('.py')
  ) {
    return { kind: 'pythonSpider' }
  }

  if (isJarOrDex(lowerAPI) || isJarOrDex(lowerJar)) {
    return {
      kind: 'unsupported',
      reason: {
        kind: 'jarDexSpider',
        code: 'JAR/DEX 爬虫',
        message: '该站点依赖 JAR/DEX Android 爬虫扩展，需要 Java/DEX 运行时；MacBox 不会下载或执行它。'
      }
    }
  }

  if (
    isPython(lowerAPI) ||
    isPython(lowerJar) ||
    lowerKey.startsWith('py_') ||
    lowerType === 'python' ||
    lowerType === 'py'
  ) {
    return {
      kind: 'unsupported',
      reason: {
        kind: 'pythonSpider',
        code: 'Python 爬虫',
        message: '该站点声明了 Python Spider，但没有独立的 .py 入口（需要 type=3 且 api 指向 .py 脚本），当前版本不会执行。'
      }
    }
  }

  if (lowerType === '0' || lowerType === 'xml') {
    return {
      kind: 'unsupported',
      reason: {
        kind: 'xmlCMS',
        code: 'XML 接口',
        message: '该站点是 XML 苹果 CMS 接口（type=0），当前版本只实现 JSON 接口，尚未支持 XML 解析。'
      }
    }
  }

  if (lowerType === '3') {
    // A root spider is a shared fallback, not proof that every type=3 source
    // needs Android. A real per-site .js API remains a JavaScript Spider.
    if (isJavaScript(lowerAPI)) return { kind: 'jsSpider' }

    if (isPython(lowerRootSpider)) {
      return {
        kind: 'unsupported',
        reason: {
          kind: 'pythonSpider',
          code: 'Python 爬虫',
          message: '该站点继承的根 spider 是 Python 脚本，但没有独立的 .py 入口（需要 type=3 且 api 指向 .py 脚本），当前版本不会执行。'
        }
      }
    }
    if (lowerKey.startsWith('csp_')) {
      return {
        kind: 'unsupported',
        reason: {
          kind: 'cspSpider',
          code: 'csp_ 爬虫',
          message: '该站点的 key/API 表明它使用 csp_ Android 爬虫；当前版本不会下载或执行其 JAR/DEX 扩展。'
        }
      }
    }
    if (isJarOrDex(lowerRootSpider)) {
      return {
        kind: 'unsupported',
        reason: {
          kind: 'jarDexSpider',
          code: 'JAR/DEX 爬虫',
          message: '该站点没有可运行的 JS API，且继承的根 spider 是 JAR/DEX；MacBox 不会下载或执行它。'
        }
      }
    }
    return {
      kind: 'unsupported',
      reason: {
        kind: 'cspSpider',
        code: '不支持的 Spider (type=3)',
        message: '该 type=3 站点没有可识别的 .js Spider API；它可能需要 csp_、JAR/DEX 或其他远程运行时，当前版本不会执行。'
      }
    }
  }

  if (lowerType === '2' || lowerType === '4' || lowerType === 'remote') {
    return {
      kind: 'unsupported',
      reason: {
        kind: 'remoteSpider',
        code: `远程爬虫 (type=${lowerType})`,
        message: `该站点使用远程爬虫或特殊解析类型（type=${lowerType}），需要额外运行时，当前版本无法执行。`
      }
    }
  }

  if (!(lowerType === '1' || lowerType === 'json' || lowerType === 'cms')) {
    if (lowerType === '') {
      return {
        kind: 'unsupported',
        reason: {
          kind: 'unknownType',
          code: '缺少 type',
          message: '该站点没有声明 type，无法确认是否为苹果 CMS JSON 接口；当前版本仅支持 type=1 的 HTTP(S) JSON 接口。'
        }
      }
    }
    return {
      kind: 'unsupported',
      reason: {
        kind: 'unknownType',
        code: `特殊类型 (type=${type ?? ''})`,
        message: `该站点使用未知的接口类型（type=${type ?? ''}），当前版本无法执行。`
      }
    }
  }

  if (api === '') {
    return {
      kind: 'unsupported',
      reason: {
        kind: 'missingAPI',
        code: '缺少 api',
        message: '该站点缺少 api 字段，无法请求数据。'
      }
    }
  }

  const url = normalizedHttpURL(api)
  if (!url) {
    return {
      kind: 'unsupported',
      reason: {
        kind: 'invalidAPI',
        code: '无效 api',
        message: `该站点的 api 不是有效的 HTTP(S) 地址（${api}），当前版本只支持基于 HTTP(S) 的苹果 CMS JSON 接口。`
      }
    }
  }

  return { kind: 'appleCMSJSON', baseURL: url }
}

// MARK: - Parser

function parseSite(object: JsonObject, _index: number, rootSpider?: string): TVBoxSite {
  const key = getNonEmptyString(object, 'key') ?? ''
  const rawName = getNonEmptyString(object, 'name')
  const api = getNonEmptyString(object, 'api') ?? ''
  const rawType = looseString(object.type)?.trim()
  const name = rawName ?? (key === '' ? '未命名站点' : key)
  const jar = getNonEmptyString(object, 'jar')
  const ext = getNonEmptyString(object, 'ext')
  const inheritedSpider = jar === undefined ? rootSpider : undefined
  const compatibility = classifySite(key, rawType, api, jar, ext, inheritedSpider)
  // Both helpers accept JSON text for object-valued rule parameters.
  const objectExt = (compatibility.kind === 'pythonSpider' || compatibility.kind === 'androidSpider') &&
    ext === undefined && asObject(object.ext) !== undefined
    ? JSON.stringify(object.ext)
    : undefined
  const site: TVBoxSite = {
    key,
    name,
    api,
    searchable: getBool(object, 'searchable') ?? true,
    quickSearch: getBool(object, 'quickSearch') ?? false,
    filterable: getBool(object, 'filterable') ?? false,
    compatibility
  }
  if (rawType !== undefined && rawType !== '') site.type = rawType
  if (jar !== undefined) site.jar = jar
  if (inheritedSpider !== undefined) site.spider = inheritedSpider
  if (ext !== undefined) site.ext = ext
  else if (objectExt !== undefined) site.ext = objectExt
  return site
}

function parseJsonValue(json: JsonValue): TVBoxConfig {
  const root = asObject(json)
  if (!root) throw new TVBoxConfigError('invalidRoot')
  if (!('sites' in root)) throw new TVBoxConfigError('missingSites')
  const siteValues = asArray(root.sites)
  if (!siteValues) throw new TVBoxConfigError('invalidSites')

  const sites: TVBoxSite[] = []
  const warnings: string[] = []
  const rootSpider = getNonEmptyString(root, 'spider')
  siteValues.forEach((value, index) => {
    const object = asObject(value)
    if (!object) {
      warnings.push(`已忽略第 ${index + 1} 个不是对象的站点条目`)
      return
    }
    sites.push(parseSite(object, index, rootSpider))
  })

  const name = nonEmptyString(root.name)?.trim()
  const author = nonEmptyString(root.author)?.trim()
  const parseCount = asArray(root.parses)?.length ?? 0
  const config: TVBoxConfig = { sites, parseCount, warnings }
  if (name !== undefined) config.name = name
  if (author !== undefined) config.author = author
  return config
}

export function parseTVBoxConfigJSON(json: JsonValue): TVBoxConfig {
  return parseJsonValue(json)
}

export function invalidConfigJSONError(text: string, error: unknown): TVBoxConfigError {
  // Do not echo the document: navigation/error pages can contain sensitive
  // query data, and raw parser excerpts are not actionable for source users.
  if (/<\s*(?:!doctype\s+html|html[\s>]|head[\s>]|body[\s>])/i.test(text.slice(0, 1024))) {
    return new TVBoxConfigError(
      'unsupportedContent',
      '服务器返回 HTML 页面，不是 TVBox 配置（可能是导航页、错误页或访问验证页）'
    )
  }
  const detail = error instanceof Error ? error.message : String(error)
  return new TVBoxConfigError('invalidJSON', detail)
}

export function parseTVBoxConfigText(jsonString: string): TVBoxConfig {
  return parseJsonValue(parseConfigJSONValue(normalizeConfigText(jsonString)))
}

const JSON_WHITESPACE = new Set([0x20, 0x09, 0x0a, 0x0d])

function isJsonWhitespace(code: number | undefined): boolean {
  return code !== undefined && JSON_WHITESPACE.has(code)
}

/**
 * Rewrites the two departures from strict JSON that shared TVBox configs contain in
 * practice and that the common reference clients (FongMi/TV, Box) also accept:
 *   - a raw control character such as a line break or tab inside a string literal,
 *     written as its \u escape;
 *   - a comma directly before a closing bracket (`[1, 2,]`), which is dropped;
 *   - the escape `\'` inside a string, read as a literal apostrophe. It is never valid
 *     JSON, so no valid text can contain it.
 *
 * It is a single pass that only looks at string boundaries, so it cannot change the
 * meaning of a value, drop content or join documents. The result is always handed
 * back to the strict JSON parser, which decides whether it is now valid.
 */
export function relaxConfigJSONText(text: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (code === 92) {
        if (text.charCodeAt(i + 1) === 39) {
          out += "'"
          i += 1
          continue
        }
        escaped = true
      } else if (code === 34) {
        inString = false
      } else if (code < 0x20) {
        out += `\\u${code.toString(16).padStart(4, '0')}`
        continue
      }
      out += text[i]
      continue
    }
    if (code === 34) {
      inString = true
    } else if (code === 44) {
      let next = i + 1
      while (isJsonWhitespace(text.charCodeAt(next))) next += 1
      if (text.charCodeAt(next) === 0x5d) continue
    }
    out += text[i]
  }
  return out
}

/**
 * Parses config text as JSON. A normal configuration is parsed by the strict parser
 * exactly as before. Only when that fails is the text retried once after
 * relaxConfigJSONText(). Anything else (unquoted text, an invalid escape, content
 * after the top-level value, ...) stays a real error: the error of the original text
 * is reported, so a failure never depends on the retry.
 */
export function parseConfigJSONValue(cleanedText: string): JsonValue {
  const trimmed = cleanedText.trim()
  if (trimmed === '') throw new TVBoxConfigError('emptyContent')
  try {
    return JSON.parse(trimmed) as JsonValue
  } catch (error) {
    try {
      return JSON.parse(relaxConfigJSONText(trimmed)) as JsonValue
    } catch {
      throw invalidConfigJSONError(trimmed, error)
    }
  }
}

/** Synchronous; "2423" encoded configs are decoded by decodeConfigDocumentBytes(). */
export function parseTVBoxConfigBytes(bytes: Uint8Array): TVBoxConfig {
  const text = decodeConfigTextFromBytes(bytes)
  return parseTVBoxConfigText(text)
}
