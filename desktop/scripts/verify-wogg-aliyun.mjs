#!/usr/bin/env node
/**
 * Single real Wogg -> Aliyun public-share -> HTML5 playback verification.
 * No login, transfer, screenshots, artifacts, full-media download or URL logs.
 */
import { _electron as electron } from 'playwright-core'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-wogg-aliyun-smoke-'))
let app
try {
  app = await electron.launch({
    args: [root],
    env: { ...process.env, MACBOX_STATE_DIR: stateDir },
    timeout: 30_000
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  await page.waitForSelector('[data-testid="site-wogg"]', { timeout: 20_000 })
  await page.click('[data-testid="site-wogg"]')
  const input = page.locator('[data-testid="search-input"]')
  await input.fill('不灭钻石')
  await input.press('Enter')
  await page.waitForFunction(() => {
    const cards = [...document.querySelectorAll('[data-testid="video-card"]')]
    return cards.some((card) => card.textContent?.includes('不灭钻石'))
  }, null, { timeout: 30_000 })
  const cards = page.locator('[data-testid="video-card"]')
  const count = await cards.count()
  let target = 0
  for (let index = 0; index < count; index += 1) {
    if ((await cards.nth(index).innerText()).includes('不灭钻石')) {
      target = index
      break
    }
  }
  await cards.nth(target).click()
  await page.waitForSelector('[data-testid="episode-button"][data-playable="true"]', { timeout: 60_000 })
  const detailTitle = await page.locator('.detail-title').innerText()
  const sourceNames = await page.locator('[data-testid="source-tab"]').allInnerTexts()
  const episodeButtons = page.locator('[data-testid="episode-button"][data-playable="true"]')
  const episodeCount = await episodeButtons.count()
  const selectedEpisode = await episodeButtons.first().innerText()
  await episodeButtons.first().click()
  await page.waitForSelector('video[data-engine="html5"]', { timeout: 20_000 })
  await page.waitForFunction(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    return Boolean(video && !video.paused && video.readyState >= 2 && video.currentTime > 1)
  }, null, { timeout: 60_000, polling: 250 })
  const evidence = await page.evaluate(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    const status = document.querySelector('[data-testid="player-status"]')
    const note = document.querySelector('[data-testid="engine-note"]')
    return {
      playback: video ? {
        currentTime: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : null,
        readyState: video.readyState,
        paused: video.paused,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight
      } : null,
      status: status?.textContent ?? '',
      officialNotice: note?.textContent ?? ''
    }
  })
  console.log(`[wogg-aliyun-html5] PASSED ${JSON.stringify({
    detailTitle,
    sourceNames,
    episodeCount,
    selectedEpisode,
    ...evidence,
    realLoginAttempted: false,
    transferAttempted: false
  })}`)
} catch (error) {
  console.error(`[wogg-aliyun-html5] FAILED ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  if (app) await app.close().catch(() => undefined)
  await fs.rm(stateDir, { recursive: true, force: true })
}
