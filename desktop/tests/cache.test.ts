import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  BoundedDiskCache,
  CACHE_SCHEMA_VERSION,
  type BoundedCacheOptions
} from '../src/main/cache'
import { CMSCache, canonicalCMSSource, normalizePosterURL } from '../src/main/cmsCache'
import type { CMSCategory, CMSPage, CMSVideoDetail } from '../src/core'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'macbox-cache-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function listFiles(dir: string): Promise<string[]> {
  const result: string[] = []
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return result
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) result.push(...(await listFiles(full)))
    else if (entry.isFile()) result.push(full)
  }
  return result
}

async function diskEntryBytes(cacheDir: string): Promise<number> {
  const files = await listFiles(path.join(cacheDir, `cms-v${CACHE_SCHEMA_VERSION}`, 'entries'))
  let total = 0
  for (const file of files) {
    total += (await fs.stat(file)).size
  }
  return total
}

function categoriesWithName(name: string): CMSCategory[] {
  return [{ id: '1', name }]
}

function pageNamed(name: string): CMSPage {
  return {
    items: [{ id: '101', name, posterURL: 'https://img.example.com/a.jpg' }],
    page: 1,
    pageCount: 1
  }
}

function detailNamed(name: string, episodeURL = 'https://cdn.example.com/1.m3u8'): CMSVideoDetail {
  return {
    summary: { id: '101', name, posterURL: 'https://img.example.com/a.jpg' },
    content: '公开剧情简介',
    playSources: [{ id: 0, name: 'm3u8', episodes: [{ id: 0, title: '第1集', rawURL: episodeURL }] }]
  }
}

async function createCache(options: Partial<BoundedCacheOptions> & { cacheDir?: string } = {}) {
  const cacheDir = options.cacheDir ?? (await makeTempDir())
  const cache = new BoundedDiskCache({ cacheDir, ...options })
  await cache.init()
  return { cache, cacheDir }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await fs.rm(dir, { recursive: true, force: true })
  }
})

describe('BoundedDiskCache', () => {
  let clock = 1_000_000

  beforeEach(() => {
    clock = 1_000_000
  })

  it('enforces metadata TTL, deletes expired entries and never serves them fresh', async () => {
    const { cache, cacheDir } = await createCache({
      metadataTtlMs: 10_000,
      now: () => clock
    })
    expect(await cache.setMetadata('source-a', 'videos', 'page-1', pageNamed('星海'))).toBe(true)
    expect((await cache.getMetadata<CMSPage>('source-a', 'videos', 'page-1'))?.items[0].name).toBe('星海')

    clock += 9_999
    expect((await cache.getMetadata<CMSPage>('source-a', 'videos', 'page-1'))?.items[0].name).toBe('星海')

    // Exactly at expiresAt is already expired.
    clock += 1
    expect(await cache.getMetadata<CMSPage>('source-a', 'videos', 'page-1')).toBeUndefined()
    expect(cache.getStats().expired).toBe(1)
    expect(cache.getStats().entries).toBe(0)
    expect(await diskEntryBytes(cacheDir)).toBe(0)

    // Expired entries can be repopulated and served fresh again.
    expect(await cache.setMetadata('source-a', 'videos', 'page-1', pageNamed('新数据'))).toBe(true)
    expect((await cache.getMetadata<CMSPage>('source-a', 'videos', 'page-1'))?.items[0].name).toBe('新数据')
  })

  it('purges expired entries during writes', async () => {
    const { cache } = await createCache({ metadataTtlMs: 1_000, maxEntries: 10, now: () => clock })
    await cache.setMetadata('source-a', 'videos', 'old-1', pageNamed('旧1'))
    await cache.setMetadata('source-a', 'videos', 'old-2', pageNamed('旧2'))
    clock += 1_000
    expect(await cache.setMetadata('source-a', 'videos', 'new', pageNamed('新'))).toBe(true)
    expect(cache.getStats().expired).toBe(2)
    expect(cache.getStats().entries).toBe(1)
    expect(await cache.getMetadata<CMSPage>('source-a', 'videos', 'old-1')).toBeUndefined()
    expect((await cache.getMetadata<CMSPage>('source-a', 'videos', 'new'))?.items[0].name).toBe('新')
  })

  it('enforces total byte cap and per-entry cap with LRU eviction', async () => {
    const { cache, cacheDir } = await createCache({
      maxBytes: 1_000,
      maxEntryBytes: 800,
      maxEntries: 100,
      metadataTtlMs: 1_000_000,
      now: () => clock
    })

    expect(await cache.setMetadata('source-a', 'categories', 'a', categoriesWithName('A'.repeat(200)))).toBe(true)
    const singleSize = cache.getStats().bytes
    expect(singleSize).toBeGreaterThan(0)
    expect(singleSize).toBeLessThan(800)
    expect(singleSize * 2).toBeLessThanOrEqual(1_000)

    clock += 10
    expect(await cache.setMetadata('source-a', 'categories', 'b', categoriesWithName('B'.repeat(200)))).toBe(true)
    expect(cache.getStats().entries).toBe(2)

    // Touch A so B becomes the least recently used.
    clock += 10
    expect((await cache.getMetadata<CMSCategory[]>('source-a', 'categories', 'a'))?.[0].name.startsWith('A')).toBe(true)

    clock += 10
    expect(await cache.setMetadata('source-a', 'categories', 'c', categoriesWithName('C'.repeat(200)))).toBe(true)
    expect(cache.getStats().entries).toBeLessThanOrEqual(2)
    expect(cache.getStats().bytes).toBeLessThanOrEqual(1_000)
    expect(await diskEntryBytes(cacheDir)).toBeLessThanOrEqual(1_000)
    expect(cache.getStats().evictions).toBeGreaterThanOrEqual(1)
    expect(await cache.getMetadata<CMSCategory[]>('source-a', 'categories', 'a')).toBeDefined()
    expect(await cache.getMetadata<CMSCategory[]>('source-a', 'categories', 'b')).toBeUndefined()
    expect(await cache.getMetadata<CMSCategory[]>('source-a', 'categories', 'c')).toBeDefined()

    const beforeOversize = cache.getStats().bytes
    expect(
      await cache.setMetadata('source-a', 'categories', 'huge', categoriesWithName('X'.repeat(2_000)))
    ).toBe(false)
    expect(cache.getStats().bytes).toBe(beforeOversize)
    expect(await cache.getMetadata('source-a', 'categories', 'huge')).toBeUndefined()
    expect(await diskEntryBytes(cacheDir)).toBeLessThanOrEqual(1_000)
  })

  it('caps total entry count even when byte usage is small', async () => {
    const { cache, cacheDir } = await createCache({
      maxBytes: 10 * 1024 * 1024,
      maxEntries: 2,
      metadataTtlMs: 1_000_000,
      now: () => clock
    })
    await cache.setMetadata('source-a', 'categories', 'a', categoriesWithName('A'))
    clock += 1
    await cache.setMetadata('source-a', 'categories', 'b', categoriesWithName('B'))
    clock += 1
    await cache.setMetadata('source-a', 'categories', 'c', categoriesWithName('C'))
    expect(cache.getStats().entries).toBe(2)
    expect(cache.getStats().evictions).toBe(1)
    expect(await cache.getMetadata('source-a', 'categories', 'a')).toBeUndefined()
    expect(await cache.getMetadata('source-a', 'categories', 'b')).toBeDefined()
    expect(await cache.getMetadata('source-a', 'categories', 'c')).toBeDefined()
    expect((await listFiles(path.join(cacheDir, `cms-v${CACHE_SCHEMA_VERSION}`, 'entries'))).length).toBe(2)
  })

  it('isolates entries per source and rejects cross-source entries', async () => {
    const { cache, cacheDir } = await createCache({ now: () => clock })
    await cache.setMetadata('https://a.example.com/api', 'videos', 'page-1', pageNamed('来源A'))
    await cache.setMetadata('https://b.example.com/api', 'videos', 'page-1', pageNamed('来源B'))

    expect((await cache.getMetadata<CMSPage>('https://a.example.com/api', 'videos', 'page-1'))?.items[0].name).toBe(
      '来源A'
    )
    expect((await cache.getMetadata<CMSPage>('https://b.example.com/api', 'videos', 'page-1'))?.items[0].name).toBe(
      '来源B'
    )
    expect(await cache.getMetadata('https://c.example.com/api', 'videos', 'page-1')).toBeUndefined()

    const entriesRoot = path.join(cacheDir, `cms-v${CACHE_SCHEMA_VERSION}`, 'entries')
    const sourceDirs = await fs.readdir(entriesRoot)
    expect(sourceDirs).toHaveLength(2)

    // Copy source A's entry file into source B's directory with a different
    // filename: it must be rejected and removed without touching B's entry.
    const [dirA, dirB] = sourceDirs
    const fileA = (await fs.readdir(path.join(entriesRoot, dirA)))[0]
    const injectedName = `${'f'.repeat(64)}.json`
    await fs.writeFile(
      path.join(entriesRoot, dirB, injectedName),
      await fs.readFile(path.join(entriesRoot, dirA, fileA))
    )
    const restarted = new BoundedDiskCache({ cacheDir, now: () => clock })
    await restarted.init()
    expect(restarted.getStats().corruptions).toBeGreaterThanOrEqual(1)
    expect(await fs.readdir(path.join(entriesRoot, dirB))).not.toContain(injectedName)
    const bResult = await restarted.getMetadata<CMSPage>('https://b.example.com/api', 'videos', 'page-1')
    expect(bResult?.items[0].name).toBe('来源B')
    const aResult = await restarted.getMetadata<CMSPage>('https://a.example.com/api', 'videos', 'page-1')
    expect(aResult?.items[0].name).toBe('来源A')
  })

  it('recovers from corrupt JSON, schema mismatches and leftover temp files', async () => {
    const { cache, cacheDir } = await createCache({ now: () => clock })
    await cache.setMetadata('source-a', 'videos', 'page-1', pageNamed('正常'))
    const entriesRoot = path.join(cacheDir, `cms-v${CACHE_SCHEMA_VERSION}`, 'entries')
    const files = await listFiles(entriesRoot)
    expect(files).toHaveLength(1)
    const entryFile = files[0]

    await fs.writeFile(entryFile, '{ not valid json', 'utf8')
    expect(await cache.getMetadata<CMSPage>('source-a', 'videos', 'page-1')).toBeUndefined()
    expect(cache.getStats().corruptions).toBeGreaterThanOrEqual(1)
    await expect(fs.stat(entryFile)).rejects.toMatchObject({ code: 'ENOENT' })

    // After corrupt deletion the cache still accepts and serves new writes.
    expect(await cache.setMetadata('source-a', 'videos', 'page-1', pageNamed('恢复'))).toBe(true)
    expect((await cache.getMetadata<CMSPage>('source-a', 'videos', 'page-1'))?.items[0].name).toBe('恢复')

    // Schema-mismatched entry is treated as corrupt and removed.
    const restoredFiles = await listFiles(entriesRoot)
    const restoredFile = restoredFiles[0]
    const parsed = JSON.parse(await fs.readFile(restoredFile, 'utf8'))
    parsed.schemaVersion = CACHE_SCHEMA_VERSION - 1
    await fs.writeFile(restoredFile, JSON.stringify(parsed), 'utf8')
    expect(await cache.getMetadata<CMSPage>('source-a', 'videos', 'page-1')).toBeUndefined()
    await expect(fs.stat(restoredFile)).rejects.toMatchObject({ code: 'ENOENT' })

    // Leftover temp files are cleaned on startup and do not break the cache.
    await fs.writeFile(path.join(entriesRoot, 'leftover.tmp'), 'partial', 'utf8')
    const restarted = new BoundedDiskCache({ cacheDir, now: () => clock })
    await restarted.init()
    expect(await fs.readdir(entriesRoot)).not.toContain('leftover.tmp')
    expect(await restarted.setMetadata('source-a', 'videos', 'page-1', pageNamed('重启后'))).toBe(true)
    expect((await restarted.getMetadata<CMSPage>('source-a', 'videos', 'page-1'))?.items[0].name).toBe('重启后')
  })

  it('resets a corrupt manifest and recovers when the versioned root is a file', async () => {
    const cacheDir = await makeTempDir()
    const first = new BoundedDiskCache({ cacheDir, now: () => clock })
    await first.init()
    await first.setMetadata('source-a', 'categories', 'a', categoriesWithName('旧'))
    const rootDir = path.join(cacheDir, `cms-v${CACHE_SCHEMA_VERSION}`)
    await fs.writeFile(path.join(rootDir, 'schema.json'), '{ broken', 'utf8')
    const second = new BoundedDiskCache({ cacheDir, now: () => clock })
    await second.init()
    expect(await second.getMetadata('source-a', 'categories', 'a')).toBeUndefined()
    expect(await second.setMetadata('source-a', 'categories', 'b', categoriesWithName('新'))).toBe(true)
    expect((await second.getMetadata<CMSCategory[]>('source-a', 'categories', 'b'))?.[0].name).toBe('新')

    const anotherBase = await makeTempDir()
    const badRoot = path.join(anotherBase, `cms-v${CACHE_SCHEMA_VERSION}`)
    await fs.writeFile(badRoot, 'not a directory', 'utf8')
    const recovered = new BoundedDiskCache({ cacheDir: anotherBase, now: () => clock })
    await recovered.init()
    expect(await recovered.setMetadata('source-a', 'categories', 'ok', categoriesWithName('可恢复'))).toBe(true)
    expect((await recovered.getMetadata<CMSCategory[]>('source-a', 'categories', 'ok'))?.[0].name).toBe('可恢复')
    const baseEntries = await fs.readdir(anotherBase)
    expect(baseEntries.some((name) => name.startsWith(`cms-v${CACHE_SCHEMA_VERSION}.corrupt-`))).toBe(true)
  })

  it('bounds poster bytes/TTL and cleans corrupt poster payloads', async () => {
    const { cache, cacheDir } = await createCache({
      posterTtlMs: 5_000,
      posterMaxBytes: 1_000,
      maxBytes: 10_000,
      maxEntryBytes: 4_000,
      now: () => clock
    })
    const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3])
    expect(await cache.setPoster('source-a', 'https://img.example.com/a.png', bytes, 'image/png')).toBe(true)
    const hit = await cache.getPoster('source-a', 'https://img.example.com/a.png')
    expect(hit?.contentType).toBe('image/png')
    expect(Array.from(hit?.bytes ?? [])).toEqual(Array.from(bytes))
    expect(await cache.getPoster('source-b', 'https://img.example.com/a.png')).toBeUndefined()

    expect(await cache.setPoster('source-a', 'https://img.example.com/svg', bytes, 'image/svg+xml')).toBe(false)
    expect(
      await cache.setPoster('source-a', 'https://img.example.com/big', new Uint8Array(1_001), 'image/png')
    ).toBe(false)

    clock += 5_000
    expect(await cache.getPoster('source-a', 'https://img.example.com/a.png')).toBeUndefined()
    expect(cache.getStats().expired).toBeGreaterThanOrEqual(1)

    expect(await cache.setPoster('source-a', 'https://img.example.com/b.png', bytes, 'image/png')).toBe(true)
    const posterFiles = await listFiles(path.join(cacheDir, `cms-v${CACHE_SCHEMA_VERSION}`, 'entries'))
    const posterEntry = JSON.parse(await fs.readFile(posterFiles[0], 'utf8'))
    posterEntry.bodyBase64 = '!!!not-base64!!!'
    await fs.writeFile(posterFiles[0], JSON.stringify(posterEntry), 'utf8')
    expect(await cache.getPoster('source-a', 'https://img.example.com/b.png')).toBeUndefined()
    expect(cache.getStats().corruptions).toBeGreaterThanOrEqual(1)
  })

  it('clear removes all cache files and resets counters', async () => {
    const { cache, cacheDir } = await createCache({ now: () => clock })
    await cache.setMetadata('source-a', 'videos', 'page-1', pageNamed('A'))
    await cache.getMetadata('source-a', 'videos', 'page-1')
    expect(cache.getStats().entries).toBe(1)
    const stats = await cache.clear()
    expect(stats.entries).toBe(0)
    expect(stats.bytes).toBe(0)
    expect(stats.hits).toBe(0)
    expect(await diskEntryBytes(cacheDir)).toBe(0)
    expect(await cache.getMetadata('source-a', 'videos', 'page-1')).toBeUndefined()
  })
})

describe('CMSCache facade', () => {
  let clock = 1_000_000

  beforeEach(() => {
    clock = 1_000_000
  })

  it('caches categories, videos, search and detail metadata with hit/miss stats', async () => {
    const cacheDir = await makeTempDir()
    const cache = new CMSCache({ cacheDir, now: () => clock })
    await cache.init()

    expect(await cache.getCategories('https://cms.example.com/api/')).toBeUndefined()
    expect(await cache.setCategories('https://cms.example.com/api/', [{ id: '1', name: '电影' }])).toBe(true)
    expect((await cache.getCategories('https://cms.example.com/api/'))?.[0].name).toBe('电影')

    expect(await cache.setVideos('https://cms.example.com/api/', '2', 3, pageNamed('列表'))).toBe(true)
    expect((await cache.getVideos('https://cms.example.com/api/', ' 2 ', 3))?.items[0].name).toBe('列表')
    expect(await cache.getVideos('https://cms.example.com/api/', '2', 4)).toBeUndefined()

    expect(await cache.setSearch('https://cms.example.com/api/', ' 星海 ', 1, pageNamed('搜索'))).toBe(true)
    expect((await cache.getSearch('https://cms.example.com/api/', '星海', 1))?.items[0].name).toBe('搜索')

    expect(await cache.getDetail('https://cms.example.com/api/', '101')).toBeUndefined()
    expect(await cache.setDetail('https://cms.example.com/api/', '101', detailNamed('详情'))).toBe(true)
    const detail = await cache.getDetail('https://cms.example.com/api/', '101')
    expect(detail?.summary.name).toBe('详情')
    expect(detail?.playSources[0].episodes[0].rawURL).toBe('https://cdn.example.com/1.m3u8')

    const stats = cache.getStats()
    expect(stats.hits).toBe(4)
    expect(stats.misses).toBe(3)
    expect(stats.bytes).toBeLessThanOrEqual(stats.maxBytes)
    expect(stats.entries).toBe(4)
  })

  it('keeps unfiltered and category pages isolated at the same page number', async () => {
    const cacheDir = await makeTempDir()
    const cache = new CMSCache({ cacheDir, now: () => clock })
    await cache.init()
    const source = 'https://cms.example.com/api/'

    await cache.setVideos(source, undefined, 1, pageNamed('全部第一页'))
    await cache.setVideos(source, '2', 1, pageNamed('分类第一页'))

    expect((await cache.getVideos(source, undefined, 1))?.items[0].name).toBe('全部第一页')
    expect((await cache.getVideos(source, '2', 1))?.items[0].name).toBe('分类第一页')
  })

  it('refuses to cache details carrying cloud schemes or credential-bearing playback URLs', async () => {
    const cacheDir = await makeTempDir()
    const cache = new CMSCache({ cacheDir, now: () => clock })
    await cache.init()

    expect(
      await cache.setDetail('https://cms.example.com/api/', '1', detailNamed('云盘', 'wogg://quark/share/fid?token=secret'))
    ).toBe(false)
    expect(
      await cache.setDetail(
        'https://cms.example.com/api/',
        '2',
        detailNamed('签名', 'https://cdn.example.com/1.m3u8?sign=abc&token=xyz')
      )
    ).toBe(false)
    expect(await cache.getDetail('https://cms.example.com/api/', '1')).toBeUndefined()
    expect(await cache.getDetail('https://cms.example.com/api/', '2')).toBeUndefined()

    const files = await listFiles(path.join(cacheDir, `cms-v${CACHE_SCHEMA_VERSION}`, 'entries'))
    expect(files).toHaveLength(0)
  })

  it('isolates CMS sources and normalizes base URLs', async () => {
    const cacheDir = await makeTempDir()
    const cache = new CMSCache({ cacheDir, now: () => clock })
    await cache.init()
    expect(canonicalCMSSource('HTTPS://CMS.Example.com/api/#frag')).toBe('https://cms.example.com/api/')
    await cache.setVideos('https://a.example.com/api/', undefined, 1, pageNamed('A'))
    await cache.setVideos('https://b.example.com/api/', undefined, 1, pageNamed('B'))
    expect((await cache.getVideos('https://a.example.com/api/', undefined, 1))?.items[0].name).toBe('A')
    expect((await cache.getVideos('https://b.example.com/api/', undefined, 1))?.items[0].name).toBe('B')
    expect(await cache.getVideos('https://c.example.com/api/', undefined, 1)).toBeUndefined()
  })

  it('only allows poster URLs seen in the same source CMS responses', async () => {
    const cacheDir = await makeTempDir()
    const cache = new CMSCache({ cacheDir, now: () => clock })
    await cache.init()
    const sourceA = 'https://a.example.com/api/'
    const sourceB = 'https://b.example.com/api/'

    expect(normalizePosterURL('https://img.example.com/a.jpg#x')).toBe('https://img.example.com/a.jpg')
    expect(normalizePosterURL('javascript:alert(1)')).toBeUndefined()
    expect(normalizePosterURL('file:///etc/passwd')).toBeUndefined()
    expect(normalizePosterURL('https://user:pass@img.example.com/a.jpg')).toBeUndefined()

    expect(cache.isAllowedPosterURL(sourceA, 'https://img.example.com/a.jpg')).toBe(false)
    cache.rememberPosterURLs(sourceA, pageNamed('A'))
    expect(cache.isAllowedPosterURL(sourceA, 'https://img.example.com/a.jpg')).toBe(true)
    expect(cache.isAllowedPosterURL(sourceA, 'https://img.example.com/other.jpg')).toBe(false)
    expect(cache.isAllowedPosterURL(sourceB, 'https://img.example.com/a.jpg')).toBe(false)

    const bytes = new Uint8Array([1, 2, 3, 4])
    expect(await cache.setPoster(sourceA, 'https://img.example.com/a.jpg', bytes, 'image/jpeg')).toBe(true)
    const hit = await cache.getPoster(sourceA, 'https://img.example.com/a.jpg')
    expect(hit?.contentType).toBe('image/jpeg')
    expect(Array.from(hit?.bytes ?? [])).toEqual([1, 2, 3, 4])
    expect(await cache.getPoster(sourceB, 'https://img.example.com/a.jpg')).toBeUndefined()
  })

  it('keeps the poster URL allowlist bounded in memory', async () => {
    const cacheDir = await makeTempDir()
    const cache = new CMSCache({ cacheDir, now: () => clock })
    await cache.init()
    const source = 'https://a.example.com/api/'
    const items = Array.from({ length: 2100 }, (_, index) => ({
      id: String(index),
      name: `影片${index}`,
      posterURL: `https://img.example.com/${index}.jpg`
    }))
    cache.rememberPosterURLs(source, { items })
    expect(cache.isAllowedPosterURL(source, 'https://img.example.com/0.jpg')).toBe(true)
    expect(cache.isAllowedPosterURL(source, 'https://img.example.com/2099.jpg')).toBe(false)
    expect(cache.isAllowedPosterURL(source, 'https://img.example.com/1900.jpg')).toBe(true)
  })
})
