#!/usr/bin/env node
/**
 * One bounded-cache smoke run against a real public CMS source:
 *  - launches the built Electron app with an isolated MACBOX_STATE_DIR
 *  - clears the cache, requests one Apple CMS browse page twice via IPC
 *  - verifies first request is a miss and second is a local hit, within caps
 *  - inspects the isolated cache directory (JSON metadata only, schema v1)
 *
 * Intentionally a single browse miss/hit run: no media, no HLS, no full
 * source matrix, no Wogg/cloud tests, and never touches /Applications.
 */

import { _electron as electron } from 'playwright-core'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const artifactsDir = path.join(root, 'artifacts')
const executablePath = process.env.MACBOX_EXECUTABLE || undefined
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function listFiles(dir) {
  const result = []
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

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-cache-smoke-'))
  const launchOptions = {
    env: {
      ...process.env,
      MACBOX_STATE_DIR: stateDir,
      ELECTRON_ENABLE_LOGGING: '1'
    },
    timeout: 30_000
  }
  const app = executablePath
    ? await electron.launch({ ...launchOptions, executablePath, args: [] })
    : await electron.launch({ ...launchOptions, args: [root] })
  const logs = []
  const page = await app.firstWindow({ timeout: 30_000 })
  page.on('console', (message) => logs.push(`[console:${message.type()}] ${message.text()}`))
  page.on('pageerror', (error) => logs.push(`[pageerror] ${error.stack || error.message}`))

  const evidence = {
    startedAt: new Date().toISOString(),
    stateDirIsolated: true,
    schemaVersion: null,
    site: null,
    firstRequest: null,
    secondRequest: null,
    disk: null,
    passed: false
  }

  try {
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15_000 })
    await page.waitForSelector('[data-testid="site-list"]', { timeout: 15_000 })
    // Let the initially selected site finish its automatic list/poster loads so
    // they do not interleave with the isolated miss/hit sequence below.
    await page.waitForTimeout(1_500)

    const boot = await page.evaluate(() => window.macbox.bootstrap())
    const candidates = boot.sites.filter(
      (site) => site.compatibility.kind === 'appleCMSJSON' && site.id !== boot.selectedSiteId
    )
    const target = candidates.find((site) => site.name.includes('360')) ?? candidates[0]
    assert(Boolean(target), 'no non-selected Apple CMS public site found in preset sources')
    evidence.site = { id: target.id, name: target.name, key: target.key }

    // Reset stats/disk so any renderer startup activity cannot be mistaken for
    // the target request, then verify the cache starts empty.
    let startStats = await page.evaluate(() => window.macbox.clearCache())
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await sleep(300)
      startStats = await page.evaluate(() => window.macbox.cacheStats())
      if (startStats.entries === 0 && startStats.hits === 0 && startStats.misses === 0) break
      startStats = await page.evaluate(() => window.macbox.clearCache())
    }
    assert(startStats.entries === 0 && startStats.bytes === 0, 'cache should start empty after clear')
    assert(startStats.hits === 0 && startStats.misses === 0, 'stats should reset after clear')

    // First request: real network miss.
    const first = await page.evaluate(
      (siteId) => window.macbox.cmsVideos({ siteId, page: 1 }),
      target.id
    )
    const firstStats = await page.evaluate(() => window.macbox.cacheStats())
    assert(first && Array.isArray(first.items), 'first CMS videos response was invalid')
    evidence.firstRequest = {
      itemCount: first.items.length,
      page: first.page,
      stats: firstStats
    }
    assert(firstStats.misses >= 1, `expected cache miss on first request, got ${JSON.stringify(firstStats)}`)
    assert(firstStats.entries >= 1 && firstStats.bytes > 0, 'first response was not written to cache')
    assert(firstStats.bytes <= firstStats.maxBytes, 'cache exceeded total byte cap')

    // Second request for the same page: local hit, no extra miss/bytes.
    const second = await page.evaluate(
      (siteId) => window.macbox.cmsVideos({ siteId, page: 1 }),
      target.id
    )
    const secondStats = await page.evaluate(() => window.macbox.cacheStats())
    evidence.secondRequest = {
      itemCount: second.items.length,
      page: second.page,
      stats: secondStats
    }
    assert(second.items.length === first.items.length, 'cached response differs from live response')
    assert(secondStats.hits >= 1, `expected cache hit on second request, got ${JSON.stringify(secondStats)}`)
    assert(secondStats.misses === firstStats.misses, 'second request should not cause another miss')
    assert(secondStats.bytes === firstStats.bytes, 'second request should not write duplicate bytes')
    assert(secondStats.bytes <= secondStats.maxBytes, 'cache exceeded total byte cap')

    // Inspect isolated on-disk cache: JSON metadata only, schema v1, under cap.
    const versionDir = path.join(stateDir, 'cache', 'cms-v1')
    const manifest = JSON.parse(await fs.readFile(path.join(versionDir, 'schema.json'), 'utf8'))
    assert(manifest.schemaVersion === 1, 'manifest schemaVersion should be 1')
    const files = await listFiles(path.join(versionDir, 'entries'))
    assert(files.length >= 1, 'cache entry file missing')
    let diskBytes = 0
    const kinds = []
    for (const file of files) {
      const stat = await fs.stat(file)
      diskBytes += stat.size
      assert(file.endsWith('.json'), `unexpected non-metadata cache file: ${path.basename(file)}`)
      const entry = JSON.parse(await fs.readFile(file, 'utf8'))
      assert(entry.schemaVersion === 1, 'entry schemaVersion should be 1')
      kinds.push(entry.kind)
      const payloadText = JSON.stringify(entry.payload)
      assert(!payloadText.includes('wogg://'), 'cloud/wogg data must not be cached')
      assert(!/hls|\.ts(\?|"|$)/i.test(payloadText), 'HLS segment data must not be cached')
    }
    assert(diskBytes <= secondStats.maxBytes, 'on-disk cache exceeded byte cap')
    assert(diskBytes === secondStats.bytes, 'cache stats bytes should match on-disk entry bytes')
    evidence.disk = { files: files.length, bytes: diskBytes, kinds }
    evidence.schemaVersion = 1

    evidence.passed = true
    evidence.passedAt = new Date().toISOString()
    evidence.logs = logs.slice(-20)
    await fs.writeFile(path.join(artifactsDir, 'cache-smoke.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.log('[verify-cache] PASSED')
    console.log(JSON.stringify(evidence, null, 2))
  } catch (error) {
    evidence.passed = false
    evidence.error = error?.stack || String(error)
    evidence.logs = logs.slice(-30)
    await fs.writeFile(path.join(artifactsDir, 'cache-smoke-failure.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.error(`[verify-cache] FAILED: ${error?.message || String(error)}`)
    process.exitCode = 1
  } finally {
    await app.close().catch(() => undefined)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
