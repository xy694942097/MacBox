#!/usr/bin/env node
/**
 * Item 88 focused fullscreen smoke:
 * Launches the built Electron app with an isolated state dir and MockServer's
 * real local MP4 fixture, plays one episode, and checks one immersive
 * fullscreen cycle: element fullscreen fills the screen without squeezing the
 * video, dark overlay controls auto-hide + hide the cursor, mouse/keyboard
 * activity and pause bring them back, and Esc/F exit restore the window layout.
 * Deliberately lightweight - no full visual regression suite.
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
      // not written yet
    }
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${filePath}`)
}

async function startMockServer(tmpDir) {
  const portFile = path.join(tmpDir, 'mock-port')
  const processHandle = spawn(
    'python3',
    [
      path.join(repoRoot, 'MockServer/server.py'),
      '--port',
      '0',
      '--port-file',
      portFile
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )
  let output = ''
  processHandle.stdout.on('data', (chunk) => {
    output += String(chunk)
  })
  processHandle.stderr.on('data', (chunk) => {
    output += String(chunk)
  })
  try {
    const port = await waitForFile(portFile)
    return { processHandle, port: Number(port), base: `http://127.0.0.1:${port}`, getOutput: () => output }
  } catch (error) {
    processHandle.kill('SIGTERM')
    throw new Error(`${error.message}; server output: ${output}`)
  }
}

async function launchApp(stateDir) {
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
  const logs = []
  const page = await app.firstWindow({ timeout: 30_000 })
  page.on('console', (message) => logs.push(`[console:${message.type()}] ${message.text()}`))
  page.on('pageerror', (error) => logs.push(`[pageerror] ${error.stack || error.message}`))
  await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15_000 })
  return { app, page, logs }
}

async function chromeSnapshot(page) {
  return page.evaluate(() => {
    const wrap = document.querySelector('[data-testid="player-stage-wrap"]')
    const stage = document.querySelector('.player-stage')
    const video = document.querySelector('video[data-engine="html5"]')
    const controls = document.querySelector('[data-testid="player-controls"]')
    const status = document.querySelector('[data-testid="player-status"]')
    if (!wrap || !stage || !video || !controls) return null
    const rect = (node) => {
      const r = node.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right }
    }
    const wrapRect = rect(wrap)
    const stageRect = rect(stage)
    const videoRect = rect(video)
    const controlsRect = rect(controls)
    const wrapStyle = getComputedStyle(wrap)
    const videoStyle = getComputedStyle(video)
    const controlsStyle = getComputedStyle(controls)
    const primaryButton = document.querySelector('[data-testid="play-pause"]')
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      fullscreenElementClass: document.fullscreenElement?.className ?? null,
      dataFullscreen: wrap.getAttribute('data-fullscreen'),
      dataControlsVisible: wrap.getAttribute('data-controls-visible'),
      wrapClass: wrap.className,
      wrapRect,
      stageRect,
      videoRect,
      controlsRect,
      wrapPosition: wrapStyle.position,
      wrapCursor: wrapStyle.cursor,
      wrapBackground: wrapStyle.backgroundColor,
      videoObjectFit: videoStyle.objectFit,
      videoBackground: videoStyle.backgroundColor,
      controlsPosition: controlsStyle.position,
      controlsOpacity: Number(controlsStyle.opacity),
      controlsPointerEvents: controlsStyle.pointerEvents,
      controlsBackgroundImage: controlsStyle.backgroundImage,
      controlsColor: controlsStyle.color,
      primaryButtonBackground: primaryButton ? getComputedStyle(primaryButton).backgroundColor : null,
      primaryButtonColor: primaryButton ? getComputedStyle(primaryButton).color : null,
      statusOpacity: status ? Number(getComputedStyle(status).opacity) : null,
      videoPaused: video.paused,
      videoTime: video.currentTime,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      buttonText: document.querySelector('[data-testid="fullscreen-button"]')?.textContent?.trim() ?? null
    }
  })
}

async function waitForControlsVisible(page, expected, timeout = 5_000) {
  await page.waitForFunction(
    (want) =>
      document.querySelector('[data-testid="player-stage-wrap"]')?.getAttribute('data-controls-visible') ===
      String(want),
    expected,
    { timeout, polling: 100 }
  )
  await sleep(260) // allow the opacity transition to finish
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-item88-'))
  const stateDir = path.join(tmpDir, 'state')
  await fs.mkdir(stateDir, { recursive: true })
  const evidence = { generatedAt: new Date().toISOString(), stateDir, steps: {} }
  let server
  let running
  try {
    server = await startMockServer(tmpDir)
    evidence.mockServer = server.base
    running = await launchApp(stateDir)
    const { page } = running

    // Use light theme so any leftover white surface in fullscreen is caught.
    await page.evaluate(async (base) => {
      await window.macbox.addRemoteConfig(`${base}/config/tvbox.json`)
      await window.macbox.updatePreferences({ appearanceMode: 'light', accentTheme: 'blue' })
    }, server.base)
    await page.reload()
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15_000 })
    await page.waitForSelector('[data-testid="site-mock_cms"]', { timeout: 15_000 })
    await page.click('[data-testid="site-mock_cms"]')
    await page.waitForSelector('[data-testid="video-card"]', { timeout: 15_000 })
    await page.locator('[data-testid="video-card"]').first().click()
    await page.waitForSelector('[data-testid="detail-view"]', { timeout: 10_000 })
    await page.waitForSelector('[data-testid="episode-button"][data-playable="true"]', {
      timeout: 15_000
    })
    await page.locator('[data-testid="episode-button"][data-playable="true"]').first().click()
    await page.waitForSelector('[data-testid="player-view"]', { timeout: 10_000 })
    await page.waitForSelector('video[data-engine="html5"]', { timeout: 15_000 })
    await page.waitForFunction(
      () => {
        const video = document.querySelector('video[data-engine="html5"]')
        return Boolean(
          video &&
            !video.paused &&
            video.readyState >= 2 &&
            Number.isFinite(video.currentTime) &&
            video.currentTime > 0.4 &&
            video.videoWidth > 0
        )
      },
      null,
      { timeout: 30_000, polling: 200 }
    )

    const normal = await chromeSnapshot(page)
    assert(normal && normal.dataFullscreen === 'false', 'normal player should start windowed')
    assert(normal.dataControlsVisible === 'true', 'normal controls should stay visible')
    const normalButtons = await page.evaluate(() =>
      [
        'seek-slider',
        'seek-back',
        'play-pause',
        'seek-forward',
        'prev-episode',
        'next-episode',
        'retry',
        'fullscreen-button',
        'mute-toggle',
        'volume-slider',
        'rate-select'
      ].map((id) => {
        const node = document.querySelector(`[data-testid="${id}"]`)
        if (!node) return { id, present: false }
        const r = node.getBoundingClientRect()
        return { id, present: true, width: r.width, height: r.height }
      })
    )
    assert(
      normalButtons.every((item) => item.present && item.width > 8 && item.height > 8),
      `normal controls missing/squeezed: ${JSON.stringify(normalButtons)}`
    )
    // Tightened window controls: stay a compact panel below the stage.
    assert(normal.controlsRect.height <= 170, `normal controls too tall: ${normal.controlsRect.height}`)
    assert(
      normal.controlsRect.y >= normal.stageRect.bottom - 1,
      'normal controls should sit below the video stage, not overlay it'
    )
    assert(normal.controlsPosition !== 'absolute', 'normal controls should not be overlaid')
    evidence.steps.normal = { controlsHeight: normal.controlsRect.height, stageHeight: normal.stageRect.height }

    // Enter fullscreen via the real button.
    await page.click('[data-testid="fullscreen-button"]')
    await page.waitForFunction(
      () => Boolean(document.fullscreenElement && document.fullscreenElement.classList.contains('player-stage-wrap')),
      null,
      { timeout: 10_000 }
    )
    await page.waitForFunction(
      () => document.querySelector('[data-testid="player-stage-wrap"]')?.getAttribute('data-fullscreen') === 'true',
      null,
      { timeout: 5_000 }
    )
    await sleep(400)
    const entered = await chromeSnapshot(page)
    evidence.steps.entered = entered
    assert(entered.dataFullscreen === 'true' && entered.wrapClass.includes('is-fullscreen'), 'missing immersive class')
    assert(entered.dataControlsVisible === 'true', 'controls should be visible right after entering fullscreen')
    assert(entered.wrapPosition === 'fixed', `fullscreen wrapper should be fixed, got ${entered.wrapPosition}`)
    assert(
      Math.abs(entered.wrapRect.width - entered.innerWidth) <= 2 &&
        Math.abs(entered.wrapRect.height - entered.innerHeight) <= 2,
      `fullscreen wrapper does not fill viewport: ${JSON.stringify({ wrap: entered.wrapRect, innerWidth: entered.innerWidth, innerHeight: entered.innerHeight })}`
    )
    assert(
      Math.abs(entered.stageRect.width - entered.wrapRect.width) <= 2 &&
        Math.abs(entered.stageRect.height - entered.wrapRect.height) <= 2,
      `stage should fill fullscreen viewport: ${JSON.stringify({ stage: entered.stageRect, wrap: entered.wrapRect })}`
    )
    assert(
      Math.abs(entered.videoRect.height - entered.wrapRect.height) <= 2,
      'overlay controls must not squeeze the video stage'
    )
    assert(entered.videoObjectFit === 'contain', `video should preserve aspect ratio with contain, got ${entered.videoObjectFit}`)
    assert(entered.wrapBackground === 'rgb(0, 0, 0)', `fullscreen background should be black, got ${entered.wrapBackground}`)
    assert(entered.controlsPosition === 'absolute', 'fullscreen controls should be overlaid')
    assert(
      entered.controlsRect.bottom <= entered.wrapRect.bottom + 1 && entered.controlsRect.bottom >= entered.wrapRect.bottom - 2,
      'fullscreen controls should dock at the bottom overlay'
    )
    assert(
      entered.controlsBackgroundImage.includes('linear-gradient'),
      `fullscreen controls should use dark gradient overlay, got ${entered.controlsBackgroundImage}`
    )
    assert(
      entered.primaryButtonBackground !== 'rgb(255, 255, 255)' && entered.controlsColor === 'rgb(255, 255, 255)',
      `fullscreen controls should not be white surface: ${JSON.stringify({ bg: entered.primaryButtonBackground, color: entered.controlsColor })}`
    )

    // Stay still: controls + cursor fade out after ~2.5 seconds.
    await page.mouse.move(entered.innerWidth / 2, entered.innerHeight / 2)
    await waitForControlsVisible(page, true)
    const waitHidden = () =>
      page.waitForFunction(
        () => {
          const wrap = document.querySelector('[data-testid="player-stage-wrap"]')
          const controls = document.querySelector('[data-testid="player-controls"]')
          if (!wrap || !controls) return false
          return (
            wrap.getAttribute('data-controls-visible') === 'false' &&
            Number(getComputedStyle(controls).opacity) <= 0.05
          )
        },
        null,
        { timeout: 10_000, polling: 100 }
      )
    await waitHidden()
    const hidden = await chromeSnapshot(page)
    evidence.steps.hidden = hidden
    assert(hidden.controlsOpacity <= 0.05, `hidden controls opacity: ${hidden.controlsOpacity}`)
    assert(hidden.controlsPointerEvents === 'none', 'hidden controls must not block video interaction')
    assert(hidden.wrapCursor === 'none', `cursor should hide with controls, got ${hidden.wrapCursor}`)
    assert(hidden.videoPaused === false, 'playback should continue while controls hidden')
    // Hidden controls leave a slim progress line so the position stays readable.
    const idleLine = await page.evaluate(() => {
      const line = document.querySelector('[data-testid="player-idle-progress"]')
      const video = document.querySelector('video[data-engine="html5"]')
      return line && video
        ? {
            display: getComputedStyle(line).display,
            share: line.getBoundingClientRect().width / window.innerWidth,
            played: video.currentTime / video.duration
          }
        : null
    })
    assert(idleLine, 'fullscreen player has no idle progress line')
    assert(idleLine.display === 'block', `idle progress line is ${idleLine.display}`)
    assert(
      Math.abs(idleLine.share - idleLine.played) < 0.02,
      `idle progress line ${idleLine.share} does not match playback ${idleLine.played}`
    )
    evidence.steps.idleProgress = idleLine
    await page.screenshot({ path: path.join(artifactsDir, 'item88-fullscreen-hidden.png') })

    // Mouse movement brings controls back.
    await page.mouse.move(entered.innerWidth / 2 + 30, entered.innerHeight / 2 + 10)
    await waitForControlsVisible(page, true)
    const shownByMouse = await chromeSnapshot(page)
    evidence.steps.shownByMouse = { controlsOpacity: shownByMouse.controlsOpacity, wrapCursor: shownByMouse.wrapCursor }
    assert(shownByMouse.controlsOpacity >= 0.95, 'mouse move should reveal controls')
    assert(shownByMouse.wrapCursor !== 'none', 'showing controls should restore cursor')

    // Pause keeps controls usable regardless of idle time.
    await page.click('[data-testid="play-pause"]')
    await page.waitForFunction(() => document.querySelector('video[data-engine="html5"]')?.paused === true, null, {
      timeout: 5_000
    })
    await sleep(3_200)
    const paused = await chromeSnapshot(page)
    evidence.steps.paused = { paused: paused.videoPaused, visible: paused.dataControlsVisible }
    assert(paused.dataControlsVisible === 'true' && paused.controlsOpacity >= 0.95, 'paused playback must keep controls visible')
    await page.screenshot({ path: path.join(artifactsDir, 'item88-fullscreen-visible.png') })

    // Resume, wait for hide, then a keyboard key reveals controls again.
    await page.click('[data-testid="play-pause"]')
    await page.waitForFunction(() => document.querySelector('video[data-engine="html5"]')?.paused === false, null, {
      timeout: 5_000
    })
    await page.mouse.move(entered.innerWidth / 2, entered.innerHeight / 2)
    await waitHidden()
    await page.keyboard.down('Shift')
    await page.keyboard.up('Shift')
    await waitForControlsVisible(page, true)
    evidence.steps.shownByKeyboard = true

    // Esc exits fullscreen and restores the normal window layout.
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 10_000 })
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="player-stage-wrap"]')?.getAttribute('data-fullscreen') ===
        'false',
      null,
      { timeout: 5_000 }
    )
    await sleep(300)
    const exited = await chromeSnapshot(page)
    evidence.steps.exited = exited
    assert(exited.wrapPosition !== 'fixed', 'window layout should restore after Esc')
    assert(exited.controlsPosition !== 'absolute', 'controls should return below video after Esc')
    assert(exited.buttonText === '全屏', `fullscreen button label after exit: ${exited.buttonText}`)
    assert(exited.videoPaused === false, 'playback should continue after exiting fullscreen')

    // F toggles fullscreen in and out as well.
    await page.keyboard.press('f')
    await page.waitForFunction(() => Boolean(document.fullscreenElement), null, { timeout: 10_000 })
    await page.waitForFunction(
      () => document.querySelector('[data-testid="player-stage-wrap"]')?.getAttribute('data-fullscreen') === 'true',
      null,
      { timeout: 5_000 }
    )
    await sleep(1_200)
    await page.keyboard.press('f')
    await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 10_000 })
    await page.waitForFunction(
      () => document.querySelector('[data-testid="player-stage-wrap"]')?.getAttribute('data-fullscreen') === 'false',
      null,
      { timeout: 5_000 }
    )
    evidence.steps.fKeyExit = true

    const pageErrors = running.logs.filter((line) => line.startsWith('[pageerror]'))
    assert(pageErrors.length === 0, `page errors: ${pageErrors.join('\n')}`)
    evidence.passed = true
    await fs.writeFile(path.join(artifactsDir, 'item88-fullscreen-smoke.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.log('[verify-item88] PASSED')
    console.log(
      JSON.stringify(
        {
          normalControlsHeight: normal.controlsRect.height,
          hidden: { opacity: hidden.controlsOpacity, cursor: hidden.wrapCursor },
          pausedVisible: paused.dataControlsVisible,
          exitedPosition: exited.wrapPosition
        },
        null,
        2
      )
    )
  } catch (error) {
    evidence.passed = false
    evidence.error = error?.stack || String(error)
    await fs.mkdir(artifactsDir, { recursive: true })
    await fs.writeFile(path.join(artifactsDir, 'item88-fullscreen-smoke-failure.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.error(`[verify-item88] FAILED: ${error?.message || String(error)}`)
    if (running) {
      try {
        await running.page.screenshot({ path: path.join(artifactsDir, 'item88-fullscreen-failure.png') })
      } catch {
        // ignore
      }
    }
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
