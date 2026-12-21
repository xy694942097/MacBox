#!/usr/bin/env node
/**
 * Focused cloud-login UI smoke.
 * Launches the built Electron app with an isolated state dir, replaces the
 * Quark cloud-login IPC handlers inside the test Electron main process with a
 * local fixture (no real Quark request and no real login), and checks:
 *  - the topbar entry opens the cloud login sheet
 *  - Quark QR renders locally from the fixture login URL
 *  - waiting -> expired -> refresh -> scanned -> authorized state transitions
 *  - logout, cancel and error states, and that the QR payload never appears in
 *    the page DOM or console logs.
 * This smoke does not claim a real cloud login.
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
const FIXTURE_MARKER = 'macbox-ui-smoke-fixture-not-for-login'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function installFixtureHandlers(app) {
  await app.evaluate(({ ipcMain }) => {
    const state = {
      quarkLoggedIn: false,
      quarkSavedAt: undefined,
      startCount: 0,
      pollCount: 0,
      mode: 'expire',
      qrActive: false,
      failNextStart: false
    }
    globalThis.__macboxCloudSmoke = state
    const status = () => ({
      quark: {
        provider: 'quark',
        displayName: '夸克网盘',
        loggedIn: state.quarkLoggedIn,
        configured: true,
        ...(state.quarkSavedAt ? { savedAt: state.quarkSavedAt } : {})
      },
      writeOperationsEnabled: false,
      transferConfirmationRequired: true
    })
    const ok = (value) => ({ ok: true, value })
    const fail = (error) => ({ ok: false, error })
    const replace = (channel, handler) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async () => {
        try {
          return handler()
        } catch (error) {
          return fail(`FIXTURE_HANDLER_ERROR ${String(error)}`)
        }
      })
    }

    replace('macbox:cloud:auth-status', () => ok(status()))
    replace('macbox:cloud:quark-qr-start', () => {
      if (state.failNextStart) {
        state.failNextStart = false
        return fail('夸克官方二维码接口暂时不可用（UI smoke fixture）')
      }
      state.startCount += 1
      state.pollCount = 0
      state.mode = state.startCount === 1 ? 'expire' : 'login'
      state.qrActive = true
      return ok({
        provider: 'quark',
        loginURL: 'https://example.test/macbox-ui-smoke-fixture-not-for-login',
        createdAt: new Date().toISOString(),
        expiresInSeconds: 300,
        instructions: 'UI smoke fixture：二维码仅用于界面渲染验证，不代表真实夸克登录会话。'
      })
    })
    replace('macbox:cloud:quark-qr-poll', () => {
      if (!state.qrActive) return fail('夸克二维码已失效，请重新生成二维码')
      state.pollCount += 1
      if (state.mode === 'expire') {
        if (state.pollCount >= 1) {
          state.qrActive = false
          return ok({
            provider: 'quark',
            state: 'expired',
            message: '二维码已过期，请刷新二维码后重试'
          })
        }
        return ok({ provider: 'quark', state: 'waiting', message: '等待使用夸克 App 扫码' })
      }
      if (state.pollCount <= 1) {
        return ok({ provider: 'quark', state: 'waiting', message: '等待使用夸克 App 扫码' })
      }
      if (state.pollCount === 2) {
        return ok({ provider: 'quark', state: 'scanned', message: '已扫码，请在夸克 App 确认登录' })
      }
      state.qrActive = false
      state.quarkLoggedIn = true
      state.quarkSavedAt = '2026-12-21T12:00:00.000Z'
      return ok({
        provider: 'quark',
        state: 'authorized',
        message: '夸克登录成功，会话已保存到系统安全存储',
        savedAt: state.quarkSavedAt
      })
    })
    replace('macbox:cloud:quark-qr-cancel', () => {
      state.qrActive = false
      return ok(status())
    })
    replace('macbox:cloud:quark-logout', () => {
      state.qrActive = false
      state.quarkLoggedIn = false
      state.quarkSavedAt = undefined
      return ok(status())
    })
  })
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-cloud-login-smoke-'))
  const evidence = {
    generatedAt: new Date().toISOString(),
    appMode: executablePath ? 'packaged' : 'out-build',
    fixtureOnly: true,
    realLoginAttempted: false,
    stateDir,
    steps: {},
    screenshots: [],
    consoleErrors: []
  }

  const launchOptions = {
    env: {
      ...process.env,
      MACBOX_STATE_DIR: stateDir,
      MACBOX_DISABLE_AUTO_DEFAULTS: '1',
      ELECTRON_ENABLE_LOGGING: '1'
    },
    timeout: 30_000
  }

  let app
  let page
  const logs = []
  try {
    app = executablePath
      ? await electron.launch({ ...launchOptions, executablePath, args: [] })
      : await electron.launch({ ...launchOptions, args: [root] })
    page = await app.firstWindow({ timeout: 30_000 })
    page.on('console', (message) => logs.push(`[console:${message.type()}] ${message.text()}`))
    page.on('pageerror', (error) => logs.push(`[pageerror] ${error.stack || error.message}`))

    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15_000 })
    await installFixtureHandlers(app)

    // 1) Open the cloud login sheet from the topbar.
    await page.waitForSelector('[data-testid="open-cloud-login"]', { timeout: 10_000 })
    await page.click('[data-testid="open-cloud-login"]')
    await page.waitForSelector('[data-testid="cloud-login-modal"]', { timeout: 10_000 })
    await page.waitForSelector('[data-testid="cloud-provider-quark"]', { timeout: 10_000 })
    evidence.steps.opened = true

    assert(await page.locator('[data-testid="cloud-quark-start"]').isVisible(), 'Quark start button should be visible')
    assert(!(await page.locator('[data-testid="cloud-quark-start"]').isDisabled()), 'Quark start button should be enabled before starting')
    assert((await page.locator('[data-testid="cloud-qr-image"]').count()) === 0, 'no QR image should exist before starting')
    const startShot = path.join(artifactsDir, 'cloud-login-start-fixture.png')
    await page.screenshot({ path: startShot })
    evidence.screenshots.push(startShot)
    evidence.steps.quarkReady = true

    // 2) Start Quark QR: render local PNG data URL, waiting then expired.
    await page.click('[data-testid="cloud-quark-start"]')
    await page.waitForSelector('[data-testid="cloud-qr-image"]', { timeout: 10_000 })
    const firstSrc = await page.getAttribute('[data-testid="cloud-qr-image"]', 'src')
    assert(firstSrc && firstSrc.startsWith('data:image/png;base64,'), 'Quark QR should be a local PNG data URL')
    assert(firstSrc.length > 500, 'QR image data URL should contain image data')
    const firstState = await page.getAttribute('[data-testid="cloud-qr-status"]', 'data-state')
    assert(firstState === 'waiting', `expected waiting state, got ${firstState}`)
    const countdownText = (await page.locator('[data-testid="cloud-qr-countdown"]').textContent()) ?? ''
    assert(/二维码有效时间约 \d{2}:\d{2}/.test(countdownText), `unexpected countdown text: ${countdownText}`)
    const qrShot = path.join(artifactsDir, 'cloud-login-qr-fixture.png')
    await page.screenshot({ path: qrShot })
    evidence.screenshots.push(qrShot)
    evidence.steps.qrWaiting = {
      dataUrlPrefix: firstSrc.slice(0, 22),
      countdownText
    }

    await page.waitForSelector('[data-testid="cloud-qr-expired"]', { timeout: 12_000 })
    const expiredText = (await page.locator('[data-testid="cloud-qr-expired"]').textContent()) ?? ''
    assert(expiredText.includes('已过期'), `expired message missing: ${expiredText}`)
    evidence.steps.expired = true

    // 3) Refresh -> waiting -> scanned -> authorized -> logout.
    await page.click('[data-testid="cloud-quark-refresh"]')
    await page.waitForSelector('[data-testid="cloud-qr-image"]', { timeout: 10_000 })
    await page.waitForFunction(
      () => document.querySelector('[data-testid="cloud-qr-status"]')?.getAttribute('data-state') === 'scanned',
      null,
      { timeout: 10_000 }
    )
    const scannedLabel = (await page.locator('[data-testid="cloud-qr-state-label"]').textContent()) ?? ''
    assert(scannedLabel.includes('已扫码'), `scanned label missing: ${scannedLabel}`)
    evidence.steps.scanned = true

    await page.waitForSelector('[data-testid="cloud-qr-authorized"]', { timeout: 10_000 })
    const badgeAfterLogin = (await page.locator('[data-testid="cloud-quark-badge"]').textContent()) ?? ''
    assert(badgeAfterLogin.includes('已登录'), `login badge not updated: ${badgeAfterLogin}`)
    assert(await page.locator('[data-testid="cloud-quark-logout"]').isVisible(), 'logout button should appear after login')
    assert((await page.locator('[data-testid="cloud-qr-image"]').count()) === 0, 'QR image should be cleared after login')
    evidence.steps.authorized = true

    await page.click('[data-testid="cloud-quark-logout"]')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="cloud-quark-badge"]')?.textContent?.includes('未登录'),
      null,
      { timeout: 10_000 }
    )
    assert(await page.locator('[data-testid="cloud-quark-start"]').isVisible(), 'start button should return after logout')
    evidence.steps.logout = true

    // 4) Cancel an active QR flow.
    await page.click('[data-testid="cloud-quark-start"]')
    await page.waitForSelector('[data-testid="cloud-qr-image"]', { timeout: 10_000 })
    await page.click('[data-testid="cloud-quark-cancel"]')
    await page.waitForSelector('[data-testid="cloud-login-message"]', { timeout: 10_000 })
    const cancelText = (await page.locator('[data-testid="cloud-login-message"]').textContent()) ?? ''
    assert(cancelText.includes('已取消'), `cancel message missing: ${cancelText}`)
    assert((await page.locator('[data-testid="cloud-qr-image"]').count()) === 0, 'QR image should clear after cancel')
    assert(await page.locator('[data-testid="cloud-login-modal"]').isVisible(), 'sheet should remain open after cancel')
    evidence.steps.cancel = true

    // 5) Error state from failed start and retry/cancel actions.
    await app.evaluate(() => {
      globalThis.__macboxCloudSmoke.failNextStart = true
    })
    await page.click('[data-testid="cloud-quark-start"]')
    await page.waitForSelector('[data-testid="cloud-qr-error"]', { timeout: 10_000 })
    const errorText = (await page.locator('[data-testid="cloud-qr-error"]').textContent()) ?? ''
    assert(errorText.includes('UI smoke fixture'), `fixture error message missing: ${errorText}`)
    assert(await page.locator('[data-testid="cloud-quark-retry"]').isVisible(), 'retry button should be visible in error state')
    await page.click('[data-testid="cloud-quark-cancel"]')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="cloud-qr-error"]') === null,
      null,
      { timeout: 10_000 }
    )
    evidence.steps.error = true

    // 6) Nothing in the DOM or console logs may expose the transient QR payload.
    const html = await page.content()
    assert(!html.includes(FIXTURE_MARKER), 'QR payload must not be rendered as text/DOM content')
    assert(!logs.some((line) => line.includes(FIXTURE_MARKER)), 'QR payload must not be logged')
    const consoleErrors = logs.filter((line) => line.startsWith('[console:error]') || line.startsWith('[pageerror]'))
    evidence.consoleErrors = consoleErrors
    assert(consoleErrors.length === 0, `unexpected console/page errors: ${consoleErrors.join('\n')}`)

    // 7) Close the sheet.
    await page.click('[data-testid="cloud-login-close"]')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="cloud-login-modal"]') === null,
      null,
      { timeout: 10_000 }
    )
    evidence.steps.closed = true

    const evidencePath = path.join(artifactsDir, 'cloud-login-ui-smoke.json')
    await fs.writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8')
    console.log(`[cloud-login-smoke] PASSED: ${JSON.stringify(evidence.steps)}`)
    console.log(`[cloud-login-smoke] evidence: ${evidencePath}`)
  } catch (error) {
    evidence.failure = error instanceof Error ? error.message : String(error)
    evidence.logs = logs.slice(-80)
    if (page) {
      await page
        .screenshot({ path: path.join(artifactsDir, 'cloud-login-ui-smoke-failure.png') })
        .catch(() => undefined)
      evidence.failurePageText = await page
        .evaluate(() => document.body?.innerText?.slice(0, 4000) ?? '')
        .catch(() => '')
    }
    const failurePath = path.join(artifactsDir, 'cloud-login-ui-smoke-failure.json')
    await fs.writeFile(failurePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8').catch(() => undefined)
    console.error('[cloud-login-smoke] FAILED:', evidence.failure)
    if (logs.length > 0) console.error(logs.join('\n'))
    process.exitCode = 1
  } finally {
    if (app) await app.close().catch(() => undefined)
  }
}

await main()
