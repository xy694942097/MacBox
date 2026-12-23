#!/usr/bin/env node
/**
 * One real end-to-end verification run:
 *  - launches the built Electron app (or packaged app via MACBOX_EXECUTABLE)
 *  - auto-loads preset real sources (isolated MACBOX_STATE_DIR)
 *  - selects 360采集, searches "流浪地球", opens detail, clicks first playable episode
 *  - waits until the HTML5 + hls.js engine actually plays (currentTime > 1s)
 *  - saves a screenshot and JSON evidence under desktop/artifacts/
 *
 * This is intentionally a single core playback verification, not a UI
 * automation suite.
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
const expectPackaged = Boolean(executablePath)

function fail(message, extra) {
  console.error(`[verify] FAILED: ${message}`)
  if (extra) console.error(extra)
  process.exitCode = 1
}

async function setVolume(page, value) {
  await page.locator('[data-testid="volume-slider"]').evaluate((element, nextValue) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!setter) throw new Error('input value setter unavailable')
    setter.call(element, String(nextValue))
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

/** The shortcut list is a popover opened from the control bar's "?" button. */
async function openShortcutHelp(page) {
  await page.click('[data-testid="shortcut-help-toggle"]')
  await page.locator('[data-testid="player-shortcuts"]').waitFor({ timeout: 5_000 })
  return page
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-verify-state-'))

  const launchOptions = {
    env: {
      ...process.env,
      MACBOX_STATE_DIR: stateDir,
      ELECTRON_ENABLE_LOGGING: '1'
    },
    timeout: 30_000
  }
  let app
  if (executablePath) {
    app = await electron.launch({ ...launchOptions, executablePath, args: [] })
  } else {
    app = await electron.launch({ ...launchOptions, args: [root] })
  }

  const logs = []
  const page = await app.firstWindow({ timeout: 30_000 })
  page.on('console', (message) => logs.push(`[console:${message.type()}] ${message.text()}`))
  page.on('pageerror', (error) => logs.push(`[pageerror] ${error.stack || error.message}`))

  try {
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15_000 })
    await page.waitForSelector('[data-testid="site-list"]', { timeout: 15_000 })

    const initially = await page.evaluate(() => ({
      title: document.title,
      siteCount: document.querySelectorAll('.site-item').length,
      searchDisabled: document.querySelector('[data-testid="search-input"]')?.disabled ?? null,
      statePath: null
    }))
    console.log('[verify] bootstrapped:', JSON.stringify(initially))

    if (initially.siteCount < 3) {
      throw new Error(`expected 3 preset sites, got ${initially.siteCount}`)
    }

    // Switch to 360采集 (deterministic real CMS source with playable HLS).
    await page.click('[data-testid="site-360zy"]')
    await page.waitForFunction(
      () => {
        const active = document.querySelector('.site-item.active')
        return active && active.textContent?.includes('360采集')
      },
      null,
      { timeout: 10_000 }
    )
    await page.waitForSelector('[data-testid="video-card"]', { timeout: 30_000 })

    const searchInput = page.locator('[data-testid="search-input"]')
    await searchInput.fill('流浪地球')
    await searchInput.press('Enter')

    await page.waitForFunction(
      () => {
        const cards = Array.from(document.querySelectorAll('[data-testid="video-card"]'))
        return cards.some((card) => card.textContent?.includes('流浪地球'))
      },
      null,
      { timeout: 30_000 }
    )

    const cards = page.locator('[data-testid="video-card"]')
    const cardCount = await cards.count()
    let targetIndex = 0
    for (let i = 0; i < cardCount; i += 1) {
      const text = (await cards.nth(i).innerText()).trim()
      if (text.includes('流浪地球2')) {
        targetIndex = i
        break
      }
    }
    const chosenCardText = (await cards.nth(targetIndex).innerText()).trim()
    console.log('[verify] search results:', cardCount, 'chosen card:', JSON.stringify(chosenCardText))
    await cards.nth(targetIndex).click()

    await page.waitForSelector('[data-testid="detail-view"]', { timeout: 10_000 })
    await page.waitForSelector('[data-testid="episode-button"][data-playable="true"]', {
      timeout: 30_000
    })
    const detailTitle = (await page.locator('.detail-title').innerText()).trim()
    const sourceNames = await page.locator('[data-testid="source-tab"]').allInnerTexts()
    const episodeNames = await page.locator('[data-testid="episode-button"]').allInnerTexts()
    console.log(
      '[verify] detail:',
      JSON.stringify({ detailTitle, sourceNames, episodeNames: episodeNames.slice(0, 5) })
    )

    await page.locator('[data-testid="episode-button"][data-playable="true"]').first().click()
    await page.waitForSelector('[data-testid="player-view"]', { timeout: 10_000 })
    await page.waitForSelector('video[data-engine="html5"]', { timeout: 15_000 })

    // Wait for actual playback progress (not just metadata).
    await page.waitForFunction(
      () => {
        const video = document.querySelector('video[data-engine="html5"]')
        return Boolean(
          video &&
            !video.paused &&
            video.readyState >= 2 &&
            Number.isFinite(video.currentTime) &&
            video.currentTime > 1
        )
      },
      null,
      { timeout: 60_000, polling: 250 }
    )

    const playback = await page.evaluate(() => {
      const video = document.querySelector('video[data-engine="html5"]')
      const status = document.querySelector('[data-testid="player-status"]')
      const note = document.querySelector('[data-testid="engine-note"]')
      const url = document.querySelector('.player-url')
      return {
        page: {
          href: location.href,
          title: document.title
        },
        video: video
          ? {
              currentSrc: video.currentSrc,
              src: video.src,
              currentTime: video.currentTime,
              duration: Number.isFinite(video.duration) ? video.duration : null,
              readyState: video.readyState,
              paused: video.paused,
              videoWidth: video.videoWidth,
              videoHeight: video.videoHeight,
              playbackRate: video.playbackRate,
              muted: video.muted
            }
          : null,
        status: status
          ? { text: status.textContent, state: status.getAttribute('data-state') }
          : null,
        engineNote: note ? note.textContent : null,
        mediaURL: url ? url.textContent : null
      }
    })

    // Seek forward slightly and confirm pipeline continues to decode.
    await page.locator('video[data-engine="html5"]').evaluate((video) => {
      video.currentTime = Math.min(5, Math.max(2, video.currentTime + 2))
    })
    await page.waitForTimeout(1500)
    const afterSeek = await page.evaluate(() => {
      const video = document.querySelector('video[data-engine="html5"]')
      return video
        ? {
            currentTime: video.currentTime,
            paused: video.paused,
            readyState: video.readyState,
            videoWidth: video.videoWidth,
            videoHeight: video.videoHeight
          }
        : null
    })

    console.log('[verify] controls: start')
    // Core player controls on the live CMS stream:
    // rate, seek +/-10s, volume/mute, pause/play, prev/next availability,
    // and element fullscreen enter/exit.
    console.log('[verify] control: rate')
    await page.selectOption('[data-testid="rate-select"]', '1.5')
    await page.waitForFunction(
      () => Math.abs((document.querySelector('video[data-engine="html5"]')?.playbackRate ?? 0) - 1.5) < 0.001,
      { timeout: 5_000 }
    )
    const rateAfter = await page.evaluate(() => document.querySelector('video')?.playbackRate ?? null)
    await page.selectOption('[data-testid="rate-select"]', '1')
    await page.waitForFunction(
      () => Math.abs((document.querySelector('video[data-engine="html5"]')?.playbackRate ?? 0) - 1) < 0.001,
      { timeout: 5_000 }
    )

    console.log('[verify] control: volume')
    const volumeBefore = await page.evaluate(() => document.querySelector('video')?.volume ?? null)
    await setVolume(page, volumeBefore - 0.1)
    await page.waitForFunction(
      (before) => {
        const video = document.querySelector('video[data-engine="html5"]')
        return Boolean(video && Math.abs(video.volume - Math.max(0, before - 0.1)) < 0.02)
      },
      volumeBefore,
      { timeout: 5_000 }
    )
    const volumeAfterDown = await page.evaluate(() => document.querySelector('video')?.volume ?? null)
    await setVolume(page, volumeBefore)
    await page.waitForFunction(
      (before) => {
        const video = document.querySelector('video[data-engine="html5"]')
        return Boolean(video && Math.abs(video.volume - before) < 0.02)
      },
      volumeBefore,
      { timeout: 5_000 }
    )
    const volumeAfterUp = await page.evaluate(() => document.querySelector('video')?.volume ?? null)

    console.log('[verify] control: mute')
    await page.click('[data-testid="mute-toggle"]')
    await page.waitForFunction(
      () => document.querySelector('video[data-engine="html5"]')?.muted === true,
      null,
      { timeout: 5_000 }
    )
    console.log('[verify] control: mute')
    await page.click('[data-testid="mute-toggle"]')
    await page.waitForFunction(
      () => document.querySelector('video[data-engine="html5"]')?.muted === false,
      null,
      { timeout: 5_000 }
    )
    const mutedAfterToggle = await page.evaluate(
      () => document.querySelector('video[data-engine="html5"]')?.muted ?? null
    )

    console.log('[verify] control: seek')
    const seekBefore = await page.evaluate(
      () => document.querySelector('video[data-engine="html5"]')?.currentTime ?? null
    )
    await page.click('[data-testid="seek-forward"]')
    await page.waitForFunction(
      (before) => {
        const video = document.querySelector('video[data-engine="html5"]')
        return Boolean(video && video.currentTime > before + 3)
      },
      seekBefore,
      { timeout: 8_000 }
    )
    const seekAfterForward = await page.evaluate(
      () => document.querySelector('video[data-engine="html5"]')?.currentTime ?? null
    )
    await page.click('[data-testid="seek-back"]')
    await page.waitForFunction(
      (before) => {
        const video = document.querySelector('video[data-engine="html5"]')
        return Boolean(video && video.currentTime < before - 0.5)
      },
      seekAfterForward,
      { timeout: 8_000 }
    )
    const seekAfterBack = await page.evaluate(
      () => document.querySelector('video[data-engine="html5"]')?.currentTime ?? null
    )

    console.log('[verify] control: pause-play')
    await page.click('[data-testid="play-pause"]')
    await page.waitForFunction(
      () => document.querySelector('video[data-engine="html5"]')?.paused === true,
      null,
      { timeout: 5_000 }
    )
    const pausedAfterClick = await page.evaluate(
      () => document.querySelector('video[data-engine="html5"]')?.paused ?? null
    )
    await page.click('[data-testid="play-pause"]')
    await page.waitForFunction(
      () => {
        const video = document.querySelector('video[data-engine="html5"]')
        return Boolean(video && video.paused === false && video.readyState >= 2)
      },
      null,
      { timeout: 10_000 }
    )

    console.log('[verify] control: episodes')
    const episodeCount = await page.locator('[data-testid="player-episode-button"]').count()
    const prevDisabled = await page.locator('[data-testid="prev-episode"]').isDisabled()
    const nextDisabled = await page.locator('[data-testid="next-episode"]').isDisabled()
    if (episodeCount <= 1 && (!prevDisabled || !nextDisabled)) {
      throw new Error('prev/next episode buttons should be disabled for a single-episode detail')
    }
    if (episodeCount > 1 && prevDisabled !== false) {
      throw new Error('prev episode button should be enabled when multiple episodes exist')
    }

    console.log('[verify] control: fullscreen')
    const fsState = () =>
      page.evaluate(() => ({
        active: Boolean(document.fullscreenElement),
        element: document.fullscreenElement?.className ?? null,
        buttonText: document.querySelector('[data-testid="fullscreen-button"]')?.textContent?.trim() ?? null,
        paused: document.querySelector('video[data-engine="html5"]')?.paused ?? null,
        status: document.querySelector('[data-testid="player-status"]')?.textContent?.trim() ?? null
      }))
    await page.click('[data-testid="fullscreen-button"]')
    await page.waitForTimeout(500)
    console.log('[verify] after fullscreen click:', JSON.stringify(await fsState()))
    try {
      await page.waitForFunction(
        () => {
          const button = document.querySelector('[data-testid="fullscreen-button"]')
          return Boolean(document.fullscreenElement) && button?.textContent?.includes('退出全屏')
        },
        null,
        { timeout: 10_000 }
      )
    } catch (error) {
      console.log('[verify] fullscreen enter failed state:', JSON.stringify(await fsState()))
      throw error
    }
    console.log('[verify] fullscreen entered')
    const fullscreenActive = await page.evaluate(() => ({
      active: Boolean(document.fullscreenElement),
      buttonText: document.querySelector('[data-testid="fullscreen-button"]')?.textContent?.trim() ?? null
    }))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    console.log('[verify] after escape:', JSON.stringify(await fsState()))
    try {
      await page.waitForFunction(
        () => {
          const button = document.querySelector('[data-testid="fullscreen-button"]')
          return !document.fullscreenElement && button?.textContent?.trim() === '全屏'
        },
        null,
        { timeout: 10_000 }
      )
    } catch (error) {
      console.log('[verify] fullscreen exit failed state:', JSON.stringify(await fsState()))
      throw error
    }
    const fullscreenExited = await page.evaluate(() => ({
      active: Boolean(document.fullscreenElement),
      buttonText: document.querySelector('[data-testid="fullscreen-button"]')?.textContent?.trim() ?? null
    }))

    const controls = {
      rateAfter,
      volumeBefore,
      volumeAfterDown,
      volumeAfterUp,
      mutedAfterToggle,
      seekBefore,
      seekAfterForward,
      seekAfterBack,
      pausedAfterClick,
      episodeCount,
      prevDisabled,
      nextDisabled,
      fullscreenActive,
      fullscreenExited,
      shortcutsHint: await (await openShortcutHelp(page)).locator('[data-testid="player-shortcuts"]').innerText()
    }
    console.log('[verify] controls:', JSON.stringify(controls))

    const screenshotPath = path.join(artifactsDir, 'phase1-real-playback.png')
    await page.screenshot({ path: screenshotPath })

    const evidence = {
      generatedAt: new Date().toISOString(),
      appMode: expectPackaged ? 'packaged' : 'out-build',
      executablePath: executablePath ?? path.join(root, 'node_modules/electron/dist/Electron.app'),
      stateDir,
      initialBootstrap: initially,
      chosenCard: chosenCardText,
      detailTitle,
      sourceNames,
      episodeNames,
      playback,
      afterSeek,
      controls,
      screenshot: screenshotPath,
      logs: logs.slice(-30)
    }
    const evidencePath = path.join(artifactsDir, 'real-playback-evidence.json')
    await fs.writeFile(evidencePath, JSON.stringify(evidence, null, 2), 'utf8')
    console.log('[verify] PASSED')
    console.log(JSON.stringify(evidence, null, 2))
  } catch (error) {
    const screenshotPath = path.join(artifactsDir, 'phase1-real-playback-failure.png')
    try {
      await page.screenshot({ path: screenshotPath })
    } catch {
      // ignore screenshot failure
    }
    fail(error?.message || String(error), { logs, stateDir, screenshotPath })
  } finally {
    await app.close().catch(() => {})
  }
}

main().catch((error) => {
  fail(error?.stack || String(error))
})
