/**
 * Bounded on-disk cache for public CMS metadata and poster images.
 *
 * Hard limits (also documented in desktop/docs/bounded-cache.md):
 *  - total persisted entry bytes <= 64 MiB
 *  - total entries <= 500
 *  - single entry file <= 2 MiB
 *  - metadata TTL: 10 minutes
 *  - poster TTL: 24 hours
 *  - poster payload <= 1 MiB, raster image content types only
 *
 * Design notes:
 *  - Every entry lives in `cache/cms-v1/entries/<sourceHash>/<keyHash>.json`.
 *    Hashes are SHA-256; raw search keywords and API URLs are never persisted.
 *  - The schema version is encoded both in the directory name and in every
 *    entry (`schemaVersion: 1`). Mismatched or corrupt entries are deleted.
 *  - Access time uses the entry file mtime (updated on hit) for LRU eviction.
 *  - Expired entries are never returned as fresh; they are deleted on read,
 *    on write and at startup.
 *  - The in-memory index is bounded by the same entry/byte limits; no payload
 *    bytes are kept in memory.
 *  - All mutations are serialized and written atomically (temp file + rename).
 */

import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export const CACHE_SCHEMA_VERSION = 1
export const DEFAULT_CACHE_MAX_BYTES = 64 * 1024 * 1024
export const DEFAULT_CACHE_MAX_ENTRIES = 500
export const DEFAULT_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024
export const DEFAULT_METADATA_TTL_MS = 10 * 60 * 1000
export const DEFAULT_POSTER_TTL_MS = 24 * 60 * 60 * 1000
export const DEFAULT_POSTER_MAX_BYTES = 1024 * 1024

const ALLOWED_ENTRY_KINDS = new Set(['categories', 'videos', 'search', 'detail', 'poster'])
const ALLOWED_POSTER_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif'
])
const HASH_PATTERN = /^[a-f0-9]{64}$/
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

export type CacheEntryKind = 'categories' | 'videos' | 'search' | 'detail' | 'poster'

export interface CacheStats {
  schemaVersion: number
  entries: number
  bytes: number
  maxBytes: number
  maxEntries: number
  maxEntryBytes: number
  metadataTtlMs: number
  posterTtlMs: number
  posterMaxBytes: number
  hits: number
  misses: number
  evictions: number
  expired: number
  corruptions: number
}

export interface BoundedCacheOptions {
  /** Base cache directory; the versioned root is `<cacheDir>/cms-v1`. */
  cacheDir: string
  maxBytes?: number
  maxEntries?: number
  maxEntryBytes?: number
  metadataTtlMs?: number
  posterTtlMs?: number
  posterMaxBytes?: number
  now?: () => number
  onWarning?: (message: string) => void
}

interface IndexEntry {
  indexKey: string
  sourceHash: string
  keyHash: string
  kind: CacheEntryKind
  filePath: string
  sizeBytes: number
  createdAt: number
  expiresAt: number
  lastAccessAt: number
}

interface StoredEntry {
  schemaVersion: number
  sourceHash: string
  keyHash: string
  kind: CacheEntryKind
  createdAt: number
  expiresAt: number
  payload?: unknown
  contentType?: string
  bodyBase64?: string
}

function hashText(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function positiveInteger(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback
  return Math.trunc(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isAllowedPosterContentType(value: string): boolean {
  return ALLOWED_POSTER_CONTENT_TYPES.has(value.trim().toLowerCase())
}

export function isSensitivePlaybackURL(rawURL: string): boolean {
  const trimmed = rawURL.trim()
  if (trimmed === '') return false
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    if (trimmed.startsWith('//')) {
      try {
        url = new URL(`https:${trimmed}`)
      } catch {
        return true
      }
    } else {
      return true
    }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true
  if (url.username !== '' || url.password !== '') return true
  const sensitiveKeys = new Set([
    'token',
    'stoken',
    'fid_token',
    'share_fid_token',
    'share_token',
    'cookie',
    'authorization',
    'auth',
    'sign',
    'signature',
    'passcode',
    'pwd',
    'x-share-token'
  ])
  for (const key of url.searchParams.keys()) {
    if (sensitiveKeys.has(key.toLowerCase())) return true
  }
  return false
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function validatePayload(kind: CacheEntryKind, payload: unknown): boolean {
  switch (kind) {
    case 'categories': {
      if (!Array.isArray(payload)) return false
      return payload.every((item) => {
        if (!isObjectRecord(item)) return false
        return typeof item.id === 'string' && typeof item.name === 'string'
      })
    }
    case 'videos':
    case 'search': {
      if (!isObjectRecord(payload)) return false
      if (!Array.isArray(payload.items)) return false
      if (!isFiniteNumber(payload.page) || !isFiniteNumber(payload.pageCount)) return false
      return payload.items.every((item) => {
        if (!isObjectRecord(item)) return false
        if (typeof item.id !== 'string' || typeof item.name !== 'string') return false
        if (item.posterURL === undefined) return true
        return typeof item.posterURL === 'string' && !isSensitivePlaybackURL(item.posterURL)
      })
    }
    case 'detail': {
      if (!isObjectRecord(payload)) return false
      const summary = payload.summary
      if (!isObjectRecord(summary)) return false
      if (typeof summary.id !== 'string' || typeof summary.name !== 'string') return false
      if (summary.posterURL !== undefined) {
        if (typeof summary.posterURL !== 'string' || isSensitivePlaybackURL(summary.posterURL)) return false
      }
      if (!Array.isArray(payload.playSources)) return false
      return payload.playSources.every((source) => {
        if (!isObjectRecord(source)) return false
        if (typeof source.name !== 'string' || !Array.isArray(source.episodes)) return false
        return source.episodes.every((episode) => {
          if (!isObjectRecord(episode)) return false
          return (
            typeof episode.title === 'string' &&
            typeof episode.rawURL === 'string' &&
            !isSensitivePlaybackURL(episode.rawURL)
          )
        })
      })
    }
    case 'poster':
      return true
  }
}

export class BoundedDiskCache {
  private readonly baseDir: string
  private readonly rootDir: string
  private readonly entriesDir: string
  private readonly manifestPath: string
  private readonly maxBytes: number
  private readonly maxEntries: number
  private readonly maxEntryBytes: number
  private readonly metadataTtlMs: number
  private readonly posterTtlMs: number
  private readonly posterMaxBytes: number
  private readonly now: () => number
  private readonly warn: (message: string) => void

  private readonly index = new Map<string, IndexEntry>()
  private totalBytes = 0
  private ready = false
  private available = false
  private tail: Promise<unknown> = Promise.resolve()
  private tempCounter = 0

  private hits = 0
  private misses = 0
  private evictions = 0
  private expired = 0
  private corruptions = 0

  constructor(options: BoundedCacheOptions) {
    if (!options.cacheDir || options.cacheDir.trim() === '') {
      throw new Error('cacheDir is required')
    }
    this.baseDir = path.resolve(options.cacheDir)
    this.rootDir = path.join(this.baseDir, `cms-v${CACHE_SCHEMA_VERSION}`)
    this.entriesDir = path.join(this.rootDir, 'entries')
    this.manifestPath = path.join(this.rootDir, 'schema.json')
    this.maxBytes = positiveInteger(options.maxBytes, DEFAULT_CACHE_MAX_BYTES)
    this.maxEntries = positiveInteger(options.maxEntries, DEFAULT_CACHE_MAX_ENTRIES)
    this.maxEntryBytes = positiveInteger(options.maxEntryBytes, DEFAULT_CACHE_MAX_ENTRY_BYTES)
    this.metadataTtlMs = positiveInteger(options.metadataTtlMs, DEFAULT_METADATA_TTL_MS)
    this.posterTtlMs = positiveInteger(options.posterTtlMs, DEFAULT_POSTER_TTL_MS)
    this.posterMaxBytes = positiveInteger(options.posterMaxBytes, DEFAULT_POSTER_MAX_BYTES)
    this.now = options.now ?? (() => Date.now())
    this.warn = options.onWarning ?? (() => undefined)
  }

  getRootDir(): string {
    return this.rootDir
  }

  getStats(): CacheStats {
    return {
      schemaVersion: CACHE_SCHEMA_VERSION,
      entries: this.index.size,
      bytes: this.totalBytes,
      maxBytes: this.maxBytes,
      maxEntries: this.maxEntries,
      maxEntryBytes: this.maxEntryBytes,
      metadataTtlMs: this.metadataTtlMs,
      posterTtlMs: this.posterTtlMs,
      posterMaxBytes: this.posterMaxBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      expired: this.expired,
      corruptions: this.corruptions
    }
  }

  async init(): Promise<void> {
    await this.enqueue(async () => {
      await this.initInternal()
    })
  }

  async clear(): Promise<CacheStats> {
    await this.enqueue(async () => {
      try {
        await fs.rm(this.rootDir, { recursive: true, force: true })
        this.index.clear()
        this.totalBytes = 0
        this.hits = 0
        this.misses = 0
        this.evictions = 0
        this.expired = 0
        this.corruptions = 0
        await this.prepareRoot()
        this.ready = true
        this.available = true
      } catch (error) {
        this.warn(`清理缓存失败: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
    return this.getStats()
  }

  async getMetadata<T>(sourceId: string, kind: CacheEntryKind, key: string): Promise<T | undefined> {
    return this.enqueue(async () => {
      await this.ensureReady()
      if (!this.available) {
        this.misses += 1
        return undefined
      }
      if (sourceId.trim() === '' || key.trim() === '' || kind === 'poster') {
        this.misses += 1
        return undefined
      }
      const sourceHash = hashText(sourceId)
      const keyHash = hashText(JSON.stringify([kind, key]))
      const indexKey = `${sourceHash}:${keyHash}`
      const entry = this.index.get(indexKey)
      if (!entry) {
        this.misses += 1
        return undefined
      }
      const nowMs = this.now()
      if (nowMs >= entry.expiresAt) {
        this.misses += 1
        await this.removeEntry(entry, 'expired')
        return undefined
      }
      try {
        const stat = await fs.stat(entry.filePath)
        if (!stat.isFile()) {
          this.misses += 1
          await this.removeCorruptEntry(entry, 'entry is not a file')
          return undefined
        }
        if (stat.size > this.maxEntryBytes) {
          this.misses += 1
          await this.removeCorruptEntry(entry, 'entry exceeds max entry size')
          return undefined
        }
        const raw = await fs.readFile(entry.filePath, 'utf8')
        const parsed = this.parseStoredEntry(raw)
        if (!parsed || parsed.kind === 'poster' || parsed.sourceHash !== sourceHash || parsed.keyHash !== keyHash) {
          this.misses += 1
          await this.removeCorruptEntry(entry, 'invalid metadata entry')
          return undefined
        }
        if (nowMs >= parsed.expiresAt) {
          this.misses += 1
          await this.removeEntry(entry, 'expired')
          return undefined
        }
        if (!validatePayload(parsed.kind, parsed.payload)) {
          this.misses += 1
          await this.removeCorruptEntry(entry, 'invalid metadata payload')
          return undefined
        }
        entry.lastAccessAt = nowMs
        entry.sizeBytes = stat.size
        entry.createdAt = parsed.createdAt
        entry.expiresAt = parsed.expiresAt
        await this.touch(entry.filePath, nowMs)
        this.hits += 1
        return parsed.payload as T
      } catch (error) {
        this.misses += 1
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
          this.dropFromIndex(entry)
        } else {
          await this.removeCorruptEntry(entry, 'failed to read metadata entry')
        }
        return undefined
      }
    })
  }

  async setMetadata<T>(sourceId: string, kind: CacheEntryKind, key: string, value: T): Promise<boolean> {
    if (sourceId.trim() === '' || key.trim() === '' || kind === 'poster') return false
    if (!validatePayload(kind, value)) return false
    return this.enqueue(async () => {
      await this.ensureReady()
      if (!this.available) return false
      return this.writeEntry(sourceHashOf(sourceId), hashText(JSON.stringify([kind, key])), kind, {
        payload: value
      }, this.metadataTtlMs)
    })
  }

  async getPoster(
    sourceId: string,
    posterKey: string
  ): Promise<{ bytes: Buffer; contentType: string } | undefined> {
    return this.enqueue(async () => {
      await this.ensureReady()
      if (!this.available) {
        this.misses += 1
        return undefined
      }
      if (sourceId.trim() === '' || posterKey.trim() === '') {
        this.misses += 1
        return undefined
      }
      const sourceHash = hashText(sourceId)
      const keyHash = hashText(JSON.stringify(['poster', posterKey]))
      const indexKey = `${sourceHash}:${keyHash}`
      const entry = this.index.get(indexKey)
      if (!entry) {
        this.misses += 1
        return undefined
      }
      const nowMs = this.now()
      if (nowMs >= entry.expiresAt) {
        this.misses += 1
        await this.removeEntry(entry, 'expired')
        return undefined
      }
      try {
        const stat = await fs.stat(entry.filePath)
        if (!stat.isFile() || stat.size > this.maxEntryBytes) {
          this.misses += 1
          await this.removeCorruptEntry(entry, 'invalid poster entry file')
          return undefined
        }
        const raw = await fs.readFile(entry.filePath, 'utf8')
        const parsed = this.parseStoredEntry(raw)
        if (
          !parsed ||
          parsed.kind !== 'poster' ||
          parsed.sourceHash !== sourceHash ||
          parsed.keyHash !== keyHash ||
          typeof parsed.contentType !== 'string' ||
          !isAllowedPosterContentType(parsed.contentType) ||
          typeof parsed.bodyBase64 !== 'string'
        ) {
          this.misses += 1
          await this.removeCorruptEntry(entry, 'invalid poster entry')
          return undefined
        }
        if (nowMs >= parsed.expiresAt) {
          this.misses += 1
          await this.removeEntry(entry, 'expired')
          return undefined
        }
        const base64 = parsed.bodyBase64
        if (base64.length % 4 !== 0 || !BASE64_PATTERN.test(base64)) {
          this.misses += 1
          await this.removeCorruptEntry(entry, 'invalid poster base64')
          return undefined
        }
        const bytes = Buffer.from(base64, 'base64')
        if (bytes.length === 0 || bytes.length > this.posterMaxBytes) {
          this.misses += 1
          await this.removeCorruptEntry(entry, 'invalid poster payload size')
          return undefined
        }
        entry.lastAccessAt = nowMs
        entry.sizeBytes = stat.size
        entry.createdAt = parsed.createdAt
        entry.expiresAt = parsed.expiresAt
        await this.touch(entry.filePath, nowMs)
        this.hits += 1
        return { bytes, contentType: parsed.contentType.trim().toLowerCase() }
      } catch (error) {
        this.misses += 1
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
          this.dropFromIndex(entry)
        } else {
          await this.removeCorruptEntry(entry, 'failed to read poster entry')
        }
        return undefined
      }
    })
  }

  async setPoster(
    sourceId: string,
    posterKey: string,
    bytes: Uint8Array,
    contentType: string
  ): Promise<boolean> {
    if (sourceId.trim() === '' || posterKey.trim() === '') return false
    const normalizedType = contentType.trim().toLowerCase()
    if (!isAllowedPosterContentType(normalizedType)) return false
    if (bytes.length === 0 || bytes.length > this.posterMaxBytes) return false
    const bodyBase64 = Buffer.from(bytes).toString('base64')
    return this.enqueue(async () => {
      await this.ensureReady()
      if (!this.available) return false
      return this.writeEntry(sourceHashOf(sourceId), hashText(JSON.stringify(['poster', posterKey])), 'poster', {
        contentType: normalizedType,
        bodyBase64
      }, this.posterTtlMs)
    })
  }

  private async ensureReady(): Promise<void> {
    if (!this.ready) await this.initInternal()
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task)
    this.tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async initInternal(): Promise<void> {
    this.index.clear()
    this.totalBytes = 0
    this.ready = true
    try {
      await this.prepareRoot()
      this.available = true
    } catch (error) {
      this.available = false
      this.warn(`缓存不可用: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    await this.removeOlderSchemaDirs()
    await this.scanEntries()
    await this.purgeExpiredInternal(this.now())
    await this.enforceLimits()
  }

  private async prepareRoot(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true })

    const rootStat = await this.safeStat(this.rootDir)
    if (rootStat && !rootStat.isDirectory()) {
      const backup = `${this.rootDir}.corrupt-${this.now()}`
      await fs.rename(this.rootDir, backup).catch(() => undefined)
      this.warn(`缓存目录损坏，已备份为 ${path.basename(backup)} 并重建`)
    }
    await fs.mkdir(this.rootDir, { recursive: true })

    const manifest = await this.readManifest()
    if (manifest === 'invalid') {
      this.warn('缓存 schema 清单损坏，已重置缓存目录')
      await fs.rm(this.entriesDir, { recursive: true, force: true })
      await fs.rm(this.manifestPath, { force: true })
    }

    const entriesStat = await this.safeStat(this.entriesDir)
    if (entriesStat && !entriesStat.isDirectory()) {
      await fs.rm(this.entriesDir, { recursive: true, force: true })
      this.warn('缓存 entries 路径损坏，已重建')
    }
    await fs.mkdir(this.entriesDir, { recursive: true })

    if (manifest === 'missing' || manifest === 'invalid') {
      await this.writeManifest()
    }
  }

  private async readManifest(): Promise<'valid' | 'missing' | 'invalid'> {
    let raw: string
    try {
      raw = await fs.readFile(this.manifestPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return 'missing'
      return 'invalid'
    }
    try {
      const parsed = JSON.parse(raw) as { schemaVersion?: unknown }
      if (parsed && parsed.schemaVersion === CACHE_SCHEMA_VERSION) return 'valid'
    } catch {
      // fall through
    }
    return 'invalid'
  }

  private async writeManifest(): Promise<void> {
    const temp = `${this.manifestPath}.${process.pid}.${this.tempCounter++}.tmp`
    await fs.writeFile(temp, JSON.stringify({ schemaVersion: CACHE_SCHEMA_VERSION }), 'utf8')
    await fs.rename(temp, this.manifestPath)
  }

  private async removeOlderSchemaDirs(): Promise<void> {
    let dirs: string[]
    try {
      dirs = await fs.readdir(this.baseDir)
    } catch {
      return
    }
    for (const name of dirs) {
      const match = /^cms-v(\d+)$/.exec(name)
      if (!match) continue
      const version = Number(match[1])
      if (!Number.isFinite(version) || version >= CACHE_SCHEMA_VERSION) continue
      await fs.rm(path.join(this.baseDir, name), { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async scanEntries(): Promise<void> {
    let dir
    try {
      dir = await fs.opendir(this.entriesDir)
    } catch (error) {
      this.warn(`无法读取缓存目录: ${error instanceof Error ? error.message : String(error)}`)
      this.available = false
      return
    }
    const nowMs = this.now()
    try {
      for await (const sourceEntry of dir) {
        const sourcePath = path.join(this.entriesDir, sourceEntry.name)
        if (!sourceEntry.isDirectory() || !HASH_PATTERN.test(sourceEntry.name)) {
          await fs.rm(sourcePath, { recursive: true, force: true }).catch(() => undefined)
          continue
        }
        const sourceHash = sourceEntry.name
        let files
        try {
          files = await fs.opendir(sourcePath)
        } catch {
          continue
        }
        for await (const fileEntry of files) {
          const filePath = path.join(sourcePath, fileEntry.name)
          if (!fileEntry.isFile() || !fileEntry.name.endsWith('.json')) {
            await fs.rm(filePath, { recursive: true, force: true }).catch(() => undefined)
            continue
          }
          const keyHash = fileEntry.name.slice(0, -'.json'.length)
          if (!HASH_PATTERN.test(keyHash)) {
            await fs.rm(filePath, { force: true }).catch(() => undefined)
            continue
          }
          try {
            const stat = await fs.stat(filePath)
            if (!stat.isFile() || stat.size > this.maxEntryBytes) {
              await fs.rm(filePath, { force: true }).catch(() => undefined)
              this.corruptions += 1
              continue
            }
            const raw = await fs.readFile(filePath, 'utf8')
            const parsed = this.parseStoredEntry(raw)
            if (
              !parsed ||
              parsed.sourceHash !== sourceHash ||
              parsed.keyHash !== keyHash ||
              parsed.expiresAt <= parsed.createdAt
            ) {
              await fs.rm(filePath, { force: true }).catch(() => undefined)
              this.corruptions += 1
              this.warn(`删除损坏缓存条目: ${sourceHash.slice(0, 8)}/${keyHash.slice(0, 8)}`)
              continue
            }
            if (nowMs >= parsed.expiresAt) {
              await fs.rm(filePath, { force: true }).catch(() => undefined)
              this.expired += 1
              continue
            }
            if (parsed.kind === 'poster') {
              if (
                typeof parsed.contentType !== 'string' ||
                !isAllowedPosterContentType(parsed.contentType) ||
                typeof parsed.bodyBase64 !== 'string'
              ) {
                await fs.rm(filePath, { force: true }).catch(() => undefined)
                this.corruptions += 1
                continue
              }
              const base64 = parsed.bodyBase64
              if (base64.length % 4 !== 0 || !BASE64_PATTERN.test(base64)) {
                await fs.rm(filePath, { force: true }).catch(() => undefined)
                this.corruptions += 1
                continue
              }
              const decodedLength = Buffer.from(base64, 'base64').length
              if (decodedLength === 0 || decodedLength > this.posterMaxBytes) {
                await fs.rm(filePath, { force: true }).catch(() => undefined)
                this.corruptions += 1
                continue
              }
            } else if (!validatePayload(parsed.kind, parsed.payload)) {
              await fs.rm(filePath, { force: true }).catch(() => undefined)
              this.corruptions += 1
              continue
            }
            const indexKey = `${sourceHash}:${keyHash}`
            this.index.set(indexKey, {
              indexKey,
              sourceHash,
              keyHash,
              kind: parsed.kind,
              filePath,
              sizeBytes: stat.size,
              createdAt: parsed.createdAt,
              expiresAt: parsed.expiresAt,
              lastAccessAt: Math.min(stat.mtimeMs, nowMs)
            })
            this.totalBytes += stat.size
          } catch {
            await fs.rm(filePath, { force: true }).catch(() => undefined)
            this.corruptions += 1
          }
        }
      }
    } finally {
      await dir.close().catch(() => undefined)
    }
    await this.removeEmptySourceDirs()
  }

  private parseStoredEntry(raw: string): StoredEntry | undefined {
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      return undefined
    }
    if (!isObjectRecord(value)) return undefined
    if (value.schemaVersion !== CACHE_SCHEMA_VERSION) return undefined
    if (typeof value.sourceHash !== 'string' || !HASH_PATTERN.test(value.sourceHash)) return undefined
    if (typeof value.keyHash !== 'string' || !HASH_PATTERN.test(value.keyHash)) return undefined
    if (typeof value.kind !== 'string' || !ALLOWED_ENTRY_KINDS.has(value.kind)) return undefined
    if (!isFiniteNumber(value.createdAt) || !isFiniteNumber(value.expiresAt)) return undefined
    const stored: StoredEntry = {
      schemaVersion: CACHE_SCHEMA_VERSION,
      sourceHash: value.sourceHash,
      keyHash: value.keyHash,
      kind: value.kind as CacheEntryKind,
      createdAt: value.createdAt,
      expiresAt: value.expiresAt
    }
    if ('payload' in value) stored.payload = value.payload
    if (typeof value.contentType === 'string') stored.contentType = value.contentType
    if (typeof value.bodyBase64 === 'string') stored.bodyBase64 = value.bodyBase64
    return stored
  }

  private async writeEntry(
    sourceHash: string,
    keyHash: string,
    kind: CacheEntryKind,
    body: Pick<StoredEntry, 'payload' | 'contentType' | 'bodyBase64'>,
    ttlMs: number
  ): Promise<boolean> {
    try {
      const nowMs = this.now()
      await this.purgeExpiredInternal(nowMs)

      const indexKey = `${sourceHash}:${keyHash}`
      const existing = this.index.get(indexKey)
      if (existing) await this.removeEntry(existing, 'replaced')

      const stored: StoredEntry = {
        schemaVersion: CACHE_SCHEMA_VERSION,
        sourceHash,
        keyHash,
        kind,
        createdAt: nowMs,
        expiresAt: nowMs + ttlMs,
        ...body
      }
      let serialized: string
      try {
        serialized = JSON.stringify(stored)
      } catch {
        return false
      }
      const sizeBytes = Buffer.byteLength(serialized, 'utf8')
      if (sizeBytes <= 0 || sizeBytes > this.maxEntryBytes || sizeBytes > this.maxBytes) return false

      await this.enforceLimits(sizeBytes, 1)
      if (this.index.size + 1 > this.maxEntries || this.totalBytes + sizeBytes > this.maxBytes) return false

      const sourceDir = path.join(this.entriesDir, sourceHash)
      await fs.mkdir(sourceDir, { recursive: true })
      const filePath = path.join(sourceDir, `${keyHash}.json`)
      const tempPath = `${filePath}.${process.pid}.${this.tempCounter++}.tmp`
      try {
        await fs.writeFile(tempPath, serialized, 'utf8')
        await fs.rename(tempPath, filePath)
      } catch {
        await fs.rm(tempPath, { force: true }).catch(() => undefined)
        return false
      }
      this.index.set(indexKey, {
        indexKey,
        sourceHash,
        keyHash,
        kind,
        filePath,
        sizeBytes,
        createdAt: nowMs,
        expiresAt: stored.expiresAt,
        lastAccessAt: nowMs
      })
      this.totalBytes += sizeBytes
      return true
    } catch (error) {
      this.warn(`写入缓存失败: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  private async purgeExpiredInternal(nowMs: number): Promise<void> {
    const expiredEntries = [...this.index.values()].filter((entry) => nowMs >= entry.expiresAt)
    for (const entry of expiredEntries) {
      await this.removeEntry(entry, 'expired')
    }
  }

  private async enforceLimits(pendingBytes = 0, pendingEntries = 0): Promise<void> {
    while (this.index.size + pendingEntries > this.maxEntries || this.totalBytes + pendingBytes > this.maxBytes) {
      const oldest = this.oldestEntry()
      if (!oldest) break
      await this.removeEntry(oldest, 'evicted')
    }
  }

  private oldestEntry(): IndexEntry | undefined {
    let oldest: IndexEntry | undefined
    for (const entry of this.index.values()) {
      if (!oldest) {
        oldest = entry
        continue
      }
      if (entry.lastAccessAt < oldest.lastAccessAt) {
        oldest = entry
      } else if (entry.lastAccessAt === oldest.lastAccessAt && entry.createdAt < oldest.createdAt) {
        oldest = entry
      }
    }
    return oldest
  }

  private async removeEntry(entry: IndexEntry, reason: 'expired' | 'evicted' | 'replaced' | 'corrupt'): Promise<void> {
    this.dropFromIndex(entry)
    if (reason === 'expired') this.expired += 1
    if (reason === 'evicted') this.evictions += 1
    if (reason === 'corrupt') this.corruptions += 1
    await fs.rm(entry.filePath, { force: true }).catch(() => undefined)
    await this.removeSourceDirIfEmpty(entry.sourceHash)
  }

  private async removeCorruptEntry(entry: IndexEntry, reason: string): Promise<void> {
    this.warn(`缓存条目损坏，已删除: ${reason}`)
    await this.removeEntry(entry, 'corrupt')
  }

  private dropFromIndex(entry: IndexEntry): void {
    if (this.index.get(entry.indexKey) !== entry) return
    this.index.delete(entry.indexKey)
    this.totalBytes = Math.max(0, this.totalBytes - entry.sizeBytes)
  }

  private async removeSourceDirIfEmpty(sourceHash: string): Promise<void> {
    for (const entry of this.index.values()) {
      if (entry.sourceHash === sourceHash) return
    }
    await fs.rmdir(path.join(this.entriesDir, sourceHash)).catch(() => undefined)
  }

  private async removeEmptySourceDirs(): Promise<void> {
    try {
      const dirs = await fs.readdir(this.entriesDir)
      for (const name of dirs) {
        if (HASH_PATTERN.test(name)) {
          await fs.rmdir(path.join(this.entriesDir, name)).catch(() => undefined)
        }
      }
    } catch {
      // ignore
    }
  }

  private async touch(filePath: string, timestampMs: number): Promise<void> {
    const seconds = timestampMs / 1000
    await fs.utimes(filePath, seconds, seconds).catch(() => undefined)
  }

  private async safeStat(target: string): Promise<Awaited<ReturnType<typeof fs.stat>> | undefined> {
    try {
      return await fs.stat(target)
    } catch {
      return undefined
    }
  }
}

function sourceHashOf(sourceId: string): string {
  return hashText(sourceId)
}
