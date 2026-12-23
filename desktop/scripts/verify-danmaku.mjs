#!/usr/bin/env node
/** Real CMS playback + real public Bilibili danmaku core-flow verification. */
import { _electron as electron } from 'playwright-core'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const artifactsDir = path.join(root, 'artifacts')
const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-danmaku-state-'))
await fs.mkdir(artifactsDir, { recursive: true })
const app = await electron.launch({
  args: [root],
  env: { ...process.env, MACBOX_STATE_DIR: stateDir, ELECTRON_ENABLE_LOGGING: '1' },
  timeout: 30_000
})
const page = await app.firstWindow({ timeout: 30_000 })
const consoleErrors = []
page.on('pageerror', (error) => consoleErrors.push(error.message))
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})

/**
 * Polls a page predicate from the test process. Playwright's own in-page
 * polling (animation frames or timers inside the page) stopped observing DOM
 * changes partway through this flow in the environment where the script was
 * last run, although the page kept updating; evaluating from outside was
 * reliable. The cause was not identified.
 */
async function waitFor(predicate, arg, options = {}) {
  const deadline = Date.now() + (options.timeout ?? 30_000)
  while (true) {
    if (await page.evaluate(predicate, arg)) return
    if (Date.now() > deadline) throw new Error(`condition not met within ${options.timeout ?? 30_000}ms: ${String(predicate).split('\n')[0]}`)
    await page.waitForTimeout(250)
  }
}

try {
  await page.waitForSelector('[data-testid="site-360zy"]', { timeout: 20_000 })
  await page.click('[data-testid="site-360zy"]')
  await page.waitForSelector('[data-testid="video-card"]', { timeout: 30_000 })
  await page.locator('[data-testid="search-input"]').fill('凡人修仙传')
  await page.locator('[data-testid="search-input"]').press('Enter')
  await waitFor(() => Array.from(document.querySelectorAll('[data-testid="video-card"]'))
    .some((card) => card.textContent?.includes('凡人修仙传')), null, { timeout: 30_000 })

  const cards = page.locator('[data-testid="video-card"]')
  const count = await cards.count()
  let target = 0
  for (let index = 0; index < count; index += 1) {
    const text = await cards.nth(index).innerText()
    if (/凡人修仙传/.test(text) && !/同人|解说|预告|剪辑/.test(text)) { target = index; break }
  }
  const selectedCard = (await cards.nth(target).innerText()).split('\n')[0]
  await cards.nth(target).click()
  await page.waitForSelector('[data-testid="detail-view"]', { timeout: 15_000 })
  const detailTitle = await page.locator('.detail-title').innerText()
  await page.locator('[data-testid="episode-button"][data-playable="true"]').first().click()
  await page.waitForSelector('video[data-engine="html5"]', { timeout: 15_000 })
  await waitFor(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    return video && !video.paused && video.readyState >= 2 && video.currentTime > 0.5
  }, null, { timeout: 60_000 })
  // The match status and source live in the danmaku settings popover.
  await page.click('[data-testid="danmaku-settings-toggle"]')
  await page.waitForSelector('[data-testid="danmaku-settings-panel"]')
  await waitFor(() => {
    const status = document.querySelector('[data-testid="danmaku-status"]')
    const copy = document.querySelector('[data-testid="danmaku-match-copy"]')
    return status?.textContent?.includes('条') && copy?.textContent?.includes('Bilibili')
  }, null, { timeout: 30_000 })

  const initial = await page.evaluate(async () => {
    const video = document.querySelector('video[data-engine="html5"]')
    const episodeTitle = document.querySelector('[data-testid="player-episode-button"].active')?.textContent?.trim()
    const result = await window.macbox.danmakuLoad({
      title: '凡人修仙传', episodeNumber: 1, ...(episodeTitle ? { episodeTitle } : {})
    })
    return {
      matchedTitle: result.matchedTitle,
      matchedEpisodeTitle: result.matchedEpisodeTitle,
      sourceName: result.sourceName,
      commentCount: result.comments.length,
      firstCommentTimes: result.comments.filter((item) => item.mode === 'scroll').slice(0, 8).map((item) => item.time),
      videoDuration: Number.isFinite(video?.duration) ? video.duration : null
    }
  })
  if (initial.commentCount < 1 || initial.firstCommentTimes.length === 0) throw new Error('public source returned no scroll comments')
  const targetTime = initial.firstCommentTimes.find((time) => time >= 0.1 && time < (initial.videoDuration ?? 60) - 1) ?? initial.firstCommentTimes[0]

  // Seek to a known real comment timestamp. The overlay must reconstruct its
  // cursor from media time and actually paint the comment.
  await page.locator('video').evaluate((video, time) => { video.currentTime = Math.max(0, time + 0.05) }, targetTime)
  await waitFor(() => Number(document.querySelector('[data-testid="danmaku-canvas"]')?.dataset.activeCount) > 0,
    null, { timeout: 8_000 })
  await page.click('[data-testid="play-pause"]')
  await waitFor(() => document.querySelector('video')?.paused === true)
  await page.waitForTimeout(120)
  const pausedFrameA = await page.locator('canvas').evaluate((canvas) => canvas.toDataURL())
  await page.waitForTimeout(300)
  const paused = await page.evaluate(() => {
    const canvas = document.querySelector('canvas')
    const video = document.querySelector('video')
    return {
      time: video?.currentTime,
      active: Number(canvas?.dataset.activeCount),
      frame: canvas?.toDataURL()
    }
  })
  const pauseFrozen = paused.frame === pausedFrameA
  if (!pauseFrozen) throw new Error('danmaku canvas advanced while video was paused')

  await page.click('[data-testid="danmaku-toggle"]')
  await waitFor(() => document.querySelector('[data-testid="danmaku-canvas"]')?.dataset.enabled === 'false')
  await page.waitForTimeout(100)
  const disabledBlank = await page.locator('canvas').evaluate((canvas) => {
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    for (let index = 3; index < data.length; index += 4) if (data[index] !== 0) return false
    return true
  })
  if (!disabledBlank) throw new Error('disabled danmaku canvas is not blank')
  await page.click('[data-testid="danmaku-toggle"]')
  await waitFor(() => document.querySelector('[data-testid="danmaku-canvas"]')?.dataset.enabled === 'true')

  const next = page.locator('[data-testid="next-episode"]')
  let nextEpisode = null
  if (await next.isEnabled()) {
    const previousMatch = await page.locator('[data-testid="danmaku-match-copy"]').innerText()
    await next.click()
    // Poll from the test process. Playwright's in-page polling did not observe
    // this update in this environment although the DOM changed within a
    // second; the reason was not identified (see docs/danmaku.md).
    const deadline = Date.now() + 30_000
    while (true) {
      const changed = await page.evaluate((previous) => {
        const copy = document.querySelector('[data-testid="danmaku-match-copy"]')
        return Boolean(copy && copy.textContent !== previous && copy.textContent?.includes('Bilibili'))
      }, previousMatch)
      if (changed) break
      if (Date.now() > deadline) throw new Error('the danmaku match did not change after switching to the next episode')
      await page.waitForTimeout(300)
    }
    nextEpisode = await page.locator('[data-testid="danmaku-match-copy"]').innerText()
  }

  await page.click('[data-testid="fullscreen-button"]')
  await waitFor(() => document.querySelector('[data-testid="player-stage-wrap"]')?.dataset.fullscreen === 'true')
  await page.keyboard.press('Escape')
  await waitFor(() => document.querySelector('[data-testid="player-stage-wrap"]')?.dataset.fullscreen === 'false')

  const evidence = {
    verifiedAt: new Date().toISOString(),
    cmsSite: '360采集',
    selectedCard,
    detailTitle,
    publicDanmaku: {
      source: initial.sourceName,
      matchedTitle: initial.matchedTitle,
      matchedEpisodeTitle: initial.matchedEpisodeTitle,
      commentCount: initial.commentCount
    },
    realPlayback: {
      played: true,
      seekToRealComment: targetTime,
      paintedActiveComments: paused.active,
      pauseFrozen,
      disabledBlank,
      nextEpisode,
      fullscreenRoundTrip: true
    },
    consoleErrors
  }
  await fs.writeFile(path.join(artifactsDir, 'danmaku-verification.json'), JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify(evidence, null, 2))
  if (consoleErrors.length > 0) throw new Error(`renderer logged ${consoleErrors.length} error(s)`)
} catch (error) {
  const diagnostic = await page.evaluate(() => ({
    player: document.querySelector('[data-testid="player-status"]')?.textContent,
    // The popover may be closed by then; the button carries the same failure.
    danmaku: document.querySelector('[data-testid="danmaku-settings-toggle"]')?.getAttribute('title'),
    title: document.querySelector('.detail-title')?.textContent
  })).catch(() => null)
  console.error('[verify:danmaku] diagnostics:', JSON.stringify(diagnostic))
  throw error
} finally {
  await app.close()
  await fs.rm(stateDir, { recursive: true, force: true })
}
