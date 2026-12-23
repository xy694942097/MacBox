#!/usr/bin/env node
/**
 * Item 107 focused real-Electron flow: local search -> MP4 playback ->
 * rate/progress/preferences -> pause flush -> app restart -> one-click resume.
 * Uses an isolated state directory and MockServer only; no real media source.
 */

import { _electron as electron } from 'playwright-core'
import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const repoRoot = path.resolve(root, '..')
const artifactsDir = path.join(root, 'artifacts')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function waitForFile(filePath, timeout = 15_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const value = (await fs.readFile(filePath, 'utf8')).trim()
      if (value) return value
    } catch {
      // Retry while the local fixture starts.
    }
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${filePath}`)
}

async function startMockServer(tmpDir) {
  const portFile = path.join(tmpDir, 'mock-port')
  const processHandle = spawn(
    'python3',
    [path.join(repoRoot, 'MockServer/server.py'), '--port', '0', '--port-file', portFile],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )
  let output = ''
  processHandle.stdout.on('data', (chunk) => { output += String(chunk) })
  processHandle.stderr.on('data', (chunk) => { output += String(chunk) })
  try {
    const port = await waitForFile(portFile)
    return { processHandle, base: `http://127.0.0.1:${port}`, getOutput: () => output }
  } catch (error) {
    processHandle.kill('SIGTERM')
    throw new Error(`${error.message}; server output: ${output}`)
  }
}

async function launchApp(stateDir, logs) {
  const app = await electron.launch({
    env: {
      ...process.env,
      MACBOX_STATE_DIR: stateDir,
      MACBOX_DISABLE_AUTO_DEFAULTS: '1',
      ELECTRON_ENABLE_LOGGING: '1'
    },
    timeout: 30_000,
    args: [root]
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  page.on('console', (message) => logs.push(`[console:${message.type()}] ${message.text()}`))
  page.on('pageerror', (error) => logs.push(`[pageerror] ${error.stack || error.message}`))
  await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15_000 })
  return { app, page }
}

async function readStateWhen(stateDir, predicate, timeout = 10_000) {
  const deadline = Date.now() + timeout
  let state
  while (Date.now() < deadline) {
    try {
      state = JSON.parse(await fs.readFile(path.join(stateDir, 'desktop-state.json'), 'utf8'))
      if (predicate(state)) return state
    } catch {
      // Atomic replacement may briefly coincide with this read.
    }
    await sleep(100)
  }
  throw new Error(`state did not reach expected condition: ${JSON.stringify(state)}`)
}

async function setRange(page, testId, value) {
  await page.locator(`[data-testid="${testId}"]`).evaluate((element, nextValue) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!setter) throw new Error('input value setter unavailable')
    setter.call(element, String(nextValue))
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-item107-'))
  const stateDir = path.join(tmpDir, 'state')
  await fs.mkdir(stateDir, { recursive: true })
  const evidence = { generatedAt: new Date().toISOString(), steps: {} }
  const logs = []
  let server
  let running
  try {
    server = await startMockServer(tmpDir)
    evidence.mockServer = server.base
    running = await launchApp(stateDir, logs)
    let { page } = running

    await page.evaluate(async (base) => {
      await window.macbox.addRemoteConfig(`${base}/config/tvbox.json`)
    }, server.base)
    await page.reload()
    await page.waitForSelector('[data-testid="site-mock_cms"]', { timeout: 15_000 })
    await page.click('[data-testid="site-mock_cms"]')

    await page.getByTestId('search-input').fill('  星海航线  ')
    await page.getByTestId('search-input').press('Enter')
    const card = page.locator('[data-testid="video-card"]').filter({ hasText: '星海航线' }).first()
    await card.waitFor({ state: 'visible', timeout: 15_000 })
    await card.click()
    await page.waitForSelector('[data-testid="detail-view"]', { timeout: 10_000 })
    await page.locator('[data-testid="episode-button"][data-playable="true"]').first().click()
    await page.waitForSelector('video[data-engine="html5"]', { timeout: 15_000 })
    await page.waitForFunction(() => {
      const video = document.querySelector('video[data-engine="html5"]')
      return Boolean(video && !video.paused && video.readyState >= 2 && video.duration > 2)
    }, null, { timeout: 30_000, polling: 100 })

    await page.getByTestId('rate-select').selectOption('1.5')
    const duration = await page.locator('video[data-engine="html5"]').evaluate((video) => video.duration)
    const target = Math.max(1, Math.min(12, duration * 0.3))
    await setRange(page, 'seek-slider', target)
    await page.waitForFunction((expected) => {
      const video = document.querySelector('video[data-engine="html5"]')
      return Boolean(video && Math.abs(video.currentTime - expected) < 1)
    }, target, { timeout: 10_000 })
    // Hovering the seek bar previews the time under the pointer.
    const seekBox = await page.locator('.seek-slider-wrap').boundingBox()
    await page.mouse.move(seekBox.x + seekBox.width / 2, seekBox.y + seekBox.height / 2)
    await page.getByTestId('seek-preview').waitFor({ timeout: 5_000 })
    const previewText = (await page.getByTestId('seek-preview').textContent()) ?? ''
    const previewSeconds = previewText.split(':').reduce((total, part) => total * 60 + Number(part), 0)
    assert(Math.abs(previewSeconds - duration / 2) <= 1, `seek preview ${previewText} is not half of ${duration}`)
    await page.mouse.move(seekBox.x - 30, seekBox.y - 40)
    await page.getByTestId('seek-preview').waitFor({ state: 'detached', timeout: 5_000 })
    evidence.steps.seekPreview = previewText
    // The play/pause button decides from the reported playback state, so wait
    // until the engine has settled after the seek before pausing.
    await page.waitForFunction(
      () => document.querySelector('[data-testid="player-status"]')?.dataset.state === 'playing',
      null,
      { timeout: 15_000 }
    )
    await page.getByTestId('play-pause').click()
    await page.waitForFunction(() => document.querySelector('video[data-engine="html5"]')?.paused === true)
    // The HLS forward buffer is a global preference and lives in the settings center.
    await page.click('[data-testid="open-settings"]')
    await page.waitForSelector('[data-testid="settings-center"]', { timeout: 10_000 })
    await page.click('[data-testid="settings-tab-playback"]')
    await page.fill('[data-testid="settings-forward-buffer"]', '45')
    await page.press('[data-testid="settings-forward-buffer"]', 'Enter')
    await page.click('[data-testid="settings-close"]')
    await page.waitForSelector('[data-testid="settings-center"]', { state: 'detached', timeout: 10_000 })

    const before = await readStateWhen(
      stateDir,
      (state) =>
        state.playbackPreferences?.playbackRate === 1.5 &&
        state.playbackPreferences?.forwardBufferSeconds === 45 &&
        state.searchHistory?.some((entry) => entry.keyword === '星海航线') &&
        state.playbackHistory?.some(
          (entry) => entry.videoId === '101' && !entry.completed && entry.positionSeconds >= target - 1
        )
    )
    const savedEntry = before.playbackHistory.find((entry) => entry.videoId === '101')
    evidence.steps.beforeRestart = {
      preferences: before.playbackPreferences,
      searchHistory: before.searchHistory,
      playback: savedEntry
    }
    assert(savedEntry.sourceIndex === 0 && savedEntry.episodeIndex === 0, 'wrong episode identity saved')
    assert(!savedEntry.completed, 'verification position must remain unfinished')
    const { id: historyId, siteId: stableSourceId, ...historyContent } = savedEntry
    assert(stableSourceId.length > 0 && historyId.length > 0, 'stable source identity missing')
    assert(
      !/https?:|\.mp4|\.m3u8|cookie|token|signature/i.test(JSON.stringify(historyContent)),
      'media URL or credential-like content leaked into playback display fields'
    )
    assert(
      !/\.mp4|\.m3u8|[?&](?:auth|cookie|token|sign|signature)=/i.test(historyId),
      'temporary media URL or credential leaked into the stable history key'
    )

    await running.app.close()
    running = await launchApp(stateDir, logs)
    page = running.page
    await page.waitForSelector('[data-testid="site-mock_cms"]', { timeout: 15_000 })

    await page.getByTestId('search-input').focus()
    await page.getByTestId('search-history').waitFor({ state: 'visible' })
    assert(
      (await page.getByTestId('search-history').textContent())?.includes('星海航线'),
      'trimmed search history missing after restart'
    )
    await page.getByTestId('search-input').press('Escape')
    await page.getByTestId('recent-playback').click()
    const historyEntry = page.getByTestId('playback-history-entry').filter({ hasText: '星海航线' }).first()
    await historyEntry.waitFor({ state: 'visible' })
    assert((await historyEntry.textContent())?.includes('本地 MP4'), 'history omitted play source')
    await historyEntry.getByTestId('quick-resume').click()

    await page.waitForSelector('[data-testid="player-view"]', { timeout: 20_000 })
    await page.waitForFunction(() => {
      const video = document.querySelector('video[data-engine="html5"]')
      return Boolean(video && video.readyState >= 2 && video.playbackRate === 1.5)
    }, null, { timeout: 30_000, polling: 100 })
    const resumed = await page.locator('video[data-engine="html5"]').evaluate((video) => ({
      currentTime: video.currentTime,
      duration: video.duration,
      playbackRate: video.playbackRate,
      paused: video.paused
    }))
    assert(resumed.currentTime >= target - 1, `resume restored wrong position: ${resumed.currentTime} vs ${target}`)
    assert(resumed.currentTime < resumed.duration * 0.8, 'unfinished item resumed near the end')
    assert(resumed.playbackRate === 1.5, 'remembered rate was not applied after media load')
    assert(
      (await page.locator('.format-badge').textContent())?.includes('MP4') &&
        (await page.locator('[data-testid="player-episode-button"].active').textContent())?.includes('第1集'),
      'quick resume opened the wrong source or episode'
    )
    evidence.steps.afterRestart = resumed
    await page.screenshot({ path: path.join(artifactsDir, 'item107-resumed.png') })

    const pageErrors = logs.filter((line) => line.startsWith('[pageerror]'))
    assert(pageErrors.length === 0, `page errors: ${pageErrors.join('\n')}`)
    evidence.logs = logs
    evidence.passed = true
    await fs.writeFile(path.join(artifactsDir, 'item107-playback-smoke.json'), JSON.stringify(evidence, null, 2))
    console.log('[verify-item107] PASSED')
    console.log(JSON.stringify({ target, resumed, preferences: before.playbackPreferences }, null, 2))
  } catch (error) {
    evidence.passed = false
    evidence.error = error?.stack || String(error)
    evidence.logs = logs
    await fs.writeFile(path.join(artifactsDir, 'item107-playback-smoke-failure.json'), JSON.stringify(evidence, null, 2))
    console.error(`[verify-item107] FAILED: ${error?.message || String(error)}`)
    process.exitCode = 1
  } finally {
    if (running) await running.app.close().catch(() => undefined)
    if (server) server.processHandle.kill('SIGTERM')
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
