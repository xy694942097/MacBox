#!/usr/bin/env node
/**
 * Focused fixture-only smoke for cloud login in Settings Center and browse flow.
 * No real cloud/CMS request, QR scan, credential, screenshot or artifact file is
 * created. The temporary app state is removed when the smoke finishes.
 */
import { _electron as electron } from 'playwright-core'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const executablePath = process.env.MACBOX_EXECUTABLE || undefined
const fixturePayload = 'https://example.test/macbox-ui-smoke-fixture-not-for-login'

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
      selectedSiteId: 'site-a'
    }
    const ok = (value) => ({ ok: true, value })
    const fail = (error) => ({ ok: false, error })
    const replace = (channel, handler) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async (_event, ...args) => {
        try {
          return await handler(...args)
        } catch (error) {
          return fail(`FIXTURE_HANDLER_ERROR ${String(error)}`)
        }
      })
    }
    const cloudStatus = () => ({
      quark: {
        provider: 'quark',
        displayName: '夸克网盘',
        loggedIn: state.quarkLoggedIn,
        configured: true,
        ...(state.quarkSavedAt ? { savedAt: state.quarkSavedAt } : {})
      },
      aliyun: {
        provider: 'aliyun',
        displayName: '阿里云盘',
        loggedIn: false,
        configured: true
      },
      writeOperationsEnabled: false,
      transferConfirmationRequired: true,
      automaticTemporaryOriginal: false
    })

    replace('macbox:cloud:auth-status', () => ok(cloudStatus()))
    replace('macbox:cloud:quark-qr-start', () => {
      state.startCount += 1
      state.pollCount = 0
      state.mode = state.startCount === 1 ? 'expire' : 'login'
      state.qrActive = true
      return ok({
        provider: 'quark',
        loginURL: 'https://example.test/macbox-ui-smoke-fixture-not-for-login',
        createdAt: new Date().toISOString(),
        expiresInSeconds: 300,
        instructions: 'UI smoke fixture：仅验证本地渲染，不代表真实登录。'
      })
    })
    replace('macbox:cloud:quark-qr-poll', () => {
      if (!state.qrActive) return fail('夸克二维码已失效，请重新生成二维码')
      state.pollCount += 1
      if (state.mode === 'expire') {
        state.qrActive = false
        return ok({ provider: 'quark', state: 'expired', message: '二维码已过期，请刷新二维码后重试' })
      }
      if (state.pollCount === 1) {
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
      return ok(cloudStatus())
    })
    replace('macbox:cloud:quark-logout', () => {
      state.qrActive = false
      state.quarkLoggedIn = false
      state.quarkSavedAt = undefined
      return ok(cloudStatus())
    })

    const site = (id, name, host) => ({
      id,
      configId: 'fixture-config',
      configName: 'UI Smoke',
      key: id,
      name,
      api: `https://${host}/api.php/provide/vod/`,
      searchable: true,
      quickSearch: true,
      filterable: true,
      compatibility: { kind: 'appleCMSJSON', baseURL: `https://${host}/api.php/provide/vod/` }
    })
    const bootstrap = () => ({
      configs: [{
        id: 'fixture-config', name: 'UI Smoke', kind: 'local', origin: 'local', enabled: true,
        fetchedAt: '2026-12-21T12:00:00.000Z', warnings: [], siteCount: 2,
        supportedCount: 2, unsupportedCount: 0
      }],
      sites: [site('site-a', '失效站点', 'dns-failure.example'), site('site-b', '可用站点', 'usable.example')],
      selectedSiteId: state.selectedSiteId,
      preferences: {
        sidebarCollapsed: false, hiddenSiteIds: [], hiddenRepoIds: [], collapsedRepoIds: [],
        sortMode: 'manual', siteFilterMode: 'available', appearanceMode: 'system', accentTheme: 'blue',
        siteAliases: {}, siteOrderByRepo: {}
      },
      playback: {
        html5: { available: true, hlsJs: true, formats: ['mp4', 'm3u8'] },
        libmpv: { available: false, planned: true, reason: 'fixture' }
      }
    })
    replace('macbox:app:bootstrap', () => ok(bootstrap()))
    replace('macbox:site:select', (siteId) => {
      state.selectedSiteId = siteId
      return ok(bootstrap())
    })
    replace('macbox:cms:categories', () => ok([]))
    replace('macbox:cms:videos', (query) => {
      if (query.siteId === 'site-a') return fail('网络请求失败：无法解析服务器地址（DNS）')
      return ok({ items: [{ id: 'fixture-video', name: '现有主流程 Fixture' }], page: 1, pageCount: 1, total: 1, limit: 20 })
    })
  })
}

async function main() {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-quark-ui-smoke-'))
  const steps = {}
  const consoleErrors = []
  let app
  try {
    const launchOptions = {
      env: { ...process.env, MACBOX_STATE_DIR: stateDir, MACBOX_DISABLE_AUTO_DEFAULTS: '1' },
      timeout: 30_000
    }
    app = executablePath
      ? await electron.launch({ ...launchOptions, executablePath, args: [] })
      : await electron.launch({ ...launchOptions, args: [root] })
    const page = await app.firstWindow({ timeout: 30_000 })
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => consoleErrors.push(error.message))
    await page.waitForSelector('[data-testid="app-shell"]')
    await installFixtureHandlers(app)

    await page.click('[data-testid="open-cloud-login"]')
    await page.waitForSelector('[data-testid="cloud-provider-quark"]')
    assert(await page.locator('[data-testid="cloud-quark-start"]').isVisible(), 'Quark entry missing')
    steps.opened = true

    await page.click('[data-testid="cloud-quark-start"]')
    await page.waitForSelector('[data-testid="cloud-qr-image"]')
    const src = await page.getAttribute('[data-testid="cloud-qr-image"]', 'src')
    assert(src?.startsWith('data:image/png;base64,'), 'QR was not rendered locally')
    await page.waitForSelector('[data-testid="cloud-qr-expired"]', { timeout: 12_000 })
    steps.expired = true

    await page.click('[data-testid="cloud-quark-refresh"]')
    await page.waitForFunction(() => document.querySelector('[data-testid="cloud-qr-status"]')?.getAttribute('data-state') === 'scanned', null, { timeout: 12_000 })
    steps.scanned = true
    await page.waitForSelector('[data-testid="cloud-qr-authorized"]', { timeout: 12_000 })
    assert((await page.locator('[data-testid="cloud-quark-badge"]').textContent())?.includes('已登录'), 'Login badge did not update')
    steps.authorized = true
    await page.click('[data-testid="cloud-quark-logout"]')
    await page.waitForFunction(() => document.querySelector('[data-testid="cloud-quark-badge"]')?.textContent?.includes('未登录'))
    steps.logout = true
    await page.click('[data-testid="settings-close"]')
    await page.waitForFunction(() => document.querySelector('[data-testid="settings-center"]') === null)
    steps.closed = true

    await page.reload()
    await page.waitForSelector('[data-testid="list-error"]')
    const errorText = await page.locator('[data-testid="list-error"]').textContent()
    assert(errorText?.includes('失效站点') && errorText.includes('dns-failure.example'), 'Site/host missing from error')
    assert(errorText.includes('DNS') && errorText.includes('切换其他可用站点'), 'Cause/switch hint missing')
    steps.contextualError = true
    await page.click('[data-testid="site-site-b"]')
    await page.waitForSelector('[data-testid="video-card"]')
    assert((await page.locator('[data-testid="list-error"]').count()) === 0, 'Error remained after switching CMS')
    steps.switchedToUsableCms = true

    const html = await page.content()
    assert(!html.includes(fixturePayload), 'Fixture QR payload leaked into DOM text')
    assert(!consoleErrors.some((line) => line.includes(fixturePayload)), 'Fixture QR payload leaked into console')
    assert(consoleErrors.length === 0, `Unexpected console errors: ${consoleErrors.join(' | ')}`)
    console.log(`[quark-ui-smoke] PASSED ${JSON.stringify({ fixtureOnly: true, realLoginAttempted: false, steps })}`)
  } finally {
    if (app) await app.close().catch(() => undefined)
    await fs.rm(stateDir, { recursive: true, force: true })
  }
}

await main()
