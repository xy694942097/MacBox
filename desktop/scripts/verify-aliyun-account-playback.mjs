#!/usr/bin/env node
/**
 * Real persisted Aliyun consumer login -> Wogg -> official share-original playback.
 * No seeking, screenshots, token/URL logs, transfer, write, delete or full download.
 */
import { _electron as electron } from 'playwright-core'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const profile = process.env.MACBOX_ALIYUN_TEST_PROFILE
if (!profile) throw new Error('MACBOX_ALIYUN_TEST_PROFILE is required')
let app
try {
  app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: root, timeout: 30_000 })
  const page = await app.firstWindow({ timeout: 30_000 })
  const loginButton = page.getByTestId('open-cloud-login')
  await loginButton.waitFor({ timeout: 20_000 })
  const loginText = (await loginButton.getAttribute('title')) ?? ''
  if (!loginText.includes('阿里云盘已登录')) throw new Error('Encrypted Aliyun session did not survive restart')
  console.log('ALIYUN_RESTART_SESSION_OK')

  await page.getByTestId('site-wogg').click()
  const input = page.getByTestId('search-input')
  await input.fill('不灭钻石')
  await input.press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="video-card"]')].some((card) => card.textContent?.includes('不灭钻石')), undefined, { timeout: 30_000 })
  const cards = page.getByTestId('video-card')
  const count = await cards.count()
  let target = 0
  for (let index = 0; index < count; index += 1) {
    if ((await cards.nth(index).innerText()).includes('不灭钻石')) { target = index; break }
  }
  await cards.nth(target).click()
  const episodes = page.locator('[data-testid="episode-button"][data-playable="true"]')
  await episodes.first().waitFor({ timeout: 60_000 })
  const detailTitle = await page.locator('.detail-title').innerText()
  const selectedEpisode = await episodes.first().innerText()
  const episodeCount = await episodes.count()
  await episodes.first().click()
  await page.locator('video[data-engine="html5"]').waitFor({ timeout: 30_000 })
  await page.waitForFunction(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    return Boolean(video && !video.paused && video.readyState >= 2 && video.currentTime > 1)
  }, undefined, { timeout: 60_000, polling: 250 })
  const quality = await page.locator('.format-provider').innerText().catch(() => '')
  console.log(`ALIYUN_PLAYBACK_STARTED ${JSON.stringify({ detailTitle, selectedEpisode, episodeCount, quality })}`)

  let timedOut = false
  await page.waitForFunction(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    return Boolean(video && !video.paused && video.readyState >= 2 && video.currentTime > 121)
  }, undefined, { timeout: 150_000, polling: 500 }).catch(() => { timedOut = true })
  const evidence = await page.evaluate(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    return {
      currentTime: video?.currentTime ?? null,
      duration: video && Number.isFinite(video.duration) ? video.duration : null,
      readyState: video?.readyState ?? null,
      paused: video?.paused ?? null,
      ended: video?.ended ?? null,
      videoWidth: video?.videoWidth ?? null,
      videoHeight: video?.videoHeight ?? null,
      notice: document.querySelector('[data-testid="preview-notice"]')?.textContent ?? ''
    }
  })
  if (timedOut) {
    console.log(`ALIYUN_OVER_TWO_MINUTES_FAILED ${JSON.stringify(evidence)}`)
    process.exitCode = 1
  } else {
    console.log(`ALIYUN_OVER_TWO_MINUTES_PASSED ${JSON.stringify({ ...evidence, realLogin: true, seeked: false, transferAttempted: false })}`)
  }
} catch (error) {
  console.error(`ALIYUN_ACCOUNT_PLAYBACK_ERROR ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  if (app) await app.close().catch(() => undefined)
}
