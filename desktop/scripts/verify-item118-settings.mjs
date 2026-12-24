#!/usr/bin/env node
/**
 * Item 118 focused real-Electron flow: one gear opens the unified settings
 * center -> add URL under source management -> adjust playback preferences ->
 * clear search/playback history -> every legacy shortcut opens the same center
 * -> restart keeps the settings state. Isolated state dir, MockServer only.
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

async function waitForBootstrap(page, predicate, label, timeout = 15_000) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    last = await page.evaluate(() => window.macbox.bootstrap())
    if (predicate(last)) return last
    await sleep(150)
  }
  throw new Error(`bootstrap never satisfied: ${label}; last=${JSON.stringify({
    configs: last?.configs?.length,
    playbackPreferences: last?.playbackPreferences,
    searchHistory: last?.searchHistory,
    playbackHistory: last?.playbackHistory?.length,
    preferences: last?.preferences
  })}`)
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

async function shot(page, name) {
  // Let the modal entrance animation settle so evidence shows the real frame.
  await sleep(400)
  await page.screenshot({ path: path.join(artifactsDir, name) })
}

async function activeTab(page) {
  return page.locator('[data-testid="settings-center"] [aria-current="page"]').getAttribute('data-testid')
}

async function openCenter(page, testId, expectedTab) {
  await page.click(`[data-testid="${testId}"]`)
  await page.waitForSelector('[data-testid="settings-center"]', { timeout: 10_000 })
  const tab = await activeTab(page)
  assert(tab === `settings-tab-${expectedTab}`, `${testId} opened ${tab}, expected settings-tab-${expectedTab}`)
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-item118-'))
  const stateDir = path.join(tmpDir, 'state')
  await fs.mkdir(stateDir, { recursive: true })
  const evidence = { generatedAt: new Date().toISOString(), stateDir, steps: {} }
  const logs = []
  let server
  let running
  try {
    server = await startMockServer(tmpDir)
    evidence.mockServer = server.base
    running = await launchApp(stateDir, logs)
    let { page } = running

    const clean = await page.evaluate(() => window.macbox.bootstrap())
    assert(clean.configs.length === 0 && clean.sites.length === 0, 'expected clean isolated state')

    // 1) One gear, one settings center.
    const gearCount = await page.locator('[aria-label="打开设置"]').count()
    assert(gearCount === 1, `expected exactly one settings gear, found ${gearCount}`)
    assert((await page.locator('[data-testid="config-modal"]').count()) === 0, 'standalone config modal must not exist')
    await openCenter(page, 'open-settings', 'sources')
    await page.waitForSelector('[data-testid="config-panel"]', { timeout: 10_000 })
    const tabs = await page.locator('[data-testid^="settings-tab-"]').allTextContents()
    assert(
      JSON.stringify(tabs) === JSON.stringify(['配置管理', '播放', '网络代理', '历史与隐私', '云盘登录', '缓存', '外观']),
      `unexpected settings categories: ${JSON.stringify(tabs)}`
    )
    evidence.steps.open = { gearCount, tabs }
    await shot(page, 'item118-settings-sources.png')

    await page.click('[data-testid="settings-tab-proxy"]')
    assert(await page.inputValue('#settings-proxy-mode') === 'auto', 'Spider proxy must default to auto')
    await page.selectOption('#settings-proxy-mode', 'manual')
    await page.fill('#settings-proxy-url', 'http://user:pass@127.0.0.1:7897')
    await page.click('[data-testid="settings-proxy"] button[type="submit"]')
    await page.waitForSelector('[data-testid="settings-proxy"] [role="alert"]')
    await page.fill('#settings-proxy-url', '127.0.0.1:7897')
    await page.click('[data-testid="settings-proxy"] button[type="submit"]')
    await waitForBootstrap(page, (b) => b.preferences.spiderProxy.url === 'http://127.0.0.1:7897', 'Spider proxy saved')
    await page.click('[data-testid="settings-tab-sources"]')

    // 2) Add a URL under source management.
    await page.fill('[data-testid="config-url-input"]', `${server.base}/config/tvbox.json`)
    await page.fill('[data-testid="config-add-alias-input"]', '设置中心源')
    await page.click('[data-testid="config-add-remote"]')
    let boot = await waitForBootstrap(page, (b) => b.configs.length === 1, 'remote config added')
    const config = boot.configs[0]
    assert(config.url === `${server.base}/config/tvbox.json`, 'config source URL not retained')
    assert(boot.preferences.configAliases[config.id] === '设置中心源', 'config alias not saved')
    evidence.steps.addUrl = { configId: config.id, url: config.url, alias: boot.preferences.configAliases[config.id] }

    // 3) Playback preferences share the same state as the player.
    await page.click('[data-testid="settings-tab-playback"]')
    await page.waitForSelector('[data-testid="settings-playback"]', { timeout: 10_000 })
    await page.selectOption('[data-testid="settings-playback-rate"]', '1.5')
    await page.fill('[data-testid="settings-forward-buffer"]', '45')
    await page.press('[data-testid="settings-forward-buffer"]', 'Enter')
    await page.click('[data-testid="settings-playback-muted"]')
    boot = await waitForBootstrap(
      page,
      (b) =>
        b.playbackPreferences.playbackRate === 1.5 &&
        b.playbackPreferences.forwardBufferSeconds === 45 &&
        b.playbackPreferences.muted === true,
      'playback preferences saved'
    )
    await page.click('[data-testid="settings-playback-muted"]')
    boot = await waitForBootstrap(page, (b) => b.playbackPreferences.muted === false, 'unmute saved')
    evidence.steps.playback = { ...boot.playbackPreferences }
    await shot(page, 'item118-settings-playback.png')

    // 4) Escape closes the center from a focused field.
    await page.focus('[data-testid="settings-forward-buffer"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-testid="settings-center"]', { state: 'detached', timeout: 10_000 })

    // 5) Produce one search keyword and one playback record to clear.
    await page.waitForSelector('[data-testid="site-mock_cms"]', { timeout: 15_000 })
    await page.click('[data-testid="site-mock_cms"]')
    const site = boot.sites.find((item) => item.key === 'mock_cms')
    assert(site, 'mock repository missing')
    await page.evaluate(async (siteId) => {
      await window.macbox.savePlaybackProgress({
        siteId,
        videoId: '101',
        sourceIndex: 0,
        episodeIndex: 0,
        siteName: '本地测试仓',
        videoTitle: '星海航线',
        sourceName: '线路一',
        episodeTitle: '第 1 集',
        positionSeconds: 12,
        durationSeconds: 120
      })
    }, site.id)
    // The search below refreshes the renderer's bootstrap with the seeded record.
    await page.getByTestId('search-input').fill('星海航线')
    await page.getByTestId('search-input').press('Enter')
    boot = await waitForBootstrap(
      page,
      (b) =>
        b.searchHistory.some((entry) => entry.keyword === '星海航线') &&
        b.playbackHistory.length === 1,
      'search keyword and playback record present'
    )

    // 6) The history popover shortcut opens the same center.
    await page.click('[data-testid="recent-playback"]')
    await page.click('[data-testid="open-playback-history-settings"]')
    await page.waitForSelector('[data-testid="settings-history"]', { timeout: 10_000 })
    assert((await activeTab(page)) === 'settings-tab-history', 'history shortcut opened another tab')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="settings-search-history-count"]')?.textContent?.includes('1 条') &&
        document.querySelector('[data-testid="settings-playback-history-count"]')?.textContent?.includes('1 条'),
      null,
      { timeout: 10_000 }
    )
    const searchCountText = (await page.textContent('[data-testid="settings-search-history-count"]')) ?? ''
    const playbackCountText = (await page.textContent('[data-testid="settings-playback-history-count"]')) ?? ''
    assert(searchCountText.includes('1') && playbackCountText.includes('1'), `unexpected counts: ${searchCountText} / ${playbackCountText}`)
    await page.click('[data-testid="settings-clear-search-history"]')
    await page.click('[data-testid="settings-clear-search-history"]')
    boot = await waitForBootstrap(page, (b) => b.searchHistory.length === 0, 'search history cleared')
    await page.click('[data-testid="settings-clear-playback-history"]')
    await page.click('[data-testid="settings-clear-playback-history"]')
    boot = await waitForBootstrap(page, (b) => b.playbackHistory.length === 0, 'playback history cleared')
    await readStateWhen(
      stateDir,
      (state) =>
        Array.isArray(state.searchHistory) &&
        state.searchHistory.length === 0 &&
        Array.isArray(state.playbackHistory) &&
        state.playbackHistory.length === 0
    )
    evidence.steps.history = { searchHistory: boot.searchHistory.length, playbackHistory: boot.playbackHistory.length }
    await shot(page, 'item118-settings-history.png')

    // 7) Cache category reads real stats and clears without touching config or records.
    await page.click('[data-testid="settings-tab-cache"]')
    await page.waitForSelector('[data-testid="settings-cache-usage"]', { timeout: 10_000 })
    await page.click('[data-testid="settings-clear-cache"]')
    await page.click('[data-testid="settings-clear-cache"]')
    await page.waitForFunction(
      () => {
        const button = document.querySelector('[data-testid="settings-clear-cache"]')
        const usage = document.querySelector('[data-testid="settings-cache-usage"]')
        return Boolean(button && !button.hasAttribute('disabled') && usage?.textContent?.includes('0 B'))
      },
      null,
      { timeout: 10_000 }
    )
    boot = await page.evaluate(() => window.macbox.bootstrap())
    assert(boot.configs.length === 1, 'cache clear must not remove configs')
    evidence.steps.cache = { usage: await page.textContent('[data-testid="settings-cache-usage"]') }

    // 8) Cloud shortcut opens the same center; Aliyun stays a reserved, non-functional entry.
    await page.click('[data-testid="settings-close"]')
    await page.waitForSelector('[data-testid="settings-center"]', { state: 'detached', timeout: 10_000 })
    await openCenter(page, 'open-cloud-login', 'cloud')
    await page.waitForSelector('[data-testid="cloud-login-panel"]', { timeout: 10_000 })
    await page.waitForSelector('[data-testid="cloud-provider-quark"]', { timeout: 10_000 })
    await page.waitForSelector('[data-testid="cloud-provider-aliyun"]', { timeout: 10_000 })
    // Aliyun used to be a reserved entry; it now offers a login like Quark does.
    await page.waitForSelector('[data-testid="cloud-aliyun-start"]', { timeout: 10_000 })
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-testid="settings-center"]', { state: 'detached', timeout: 10_000 })
    evidence.steps.cloud = { aliyunLogin: true }
    await page.click('[data-testid="open-cloud-login"]')
    await page.waitForSelector('[data-testid="cloud-provider-aliyun"]', { timeout: 10_000 })
    await shot(page, 'item118-settings-cloud.png')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-testid="settings-center"]', { state: 'detached', timeout: 10_000 })

    // 9) Appearance shortcut opens the same center and updates the shared preferences.
    await openCenter(page, 'appearance-button', 'appearance')
    await page.click('[data-testid="appearance-mode-dark"]')
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 8_000 })
    await page.click('[data-testid="settings-tab-playback"]')
    await page.waitForSelector('[data-testid="settings-playback"]', { timeout: 10_000 })
    await shot(page, 'item118-settings-playback-dark.png')
    await page.click('[data-testid="settings-tab-appearance"]')
    await page.click('[data-testid="appearance-mode-light"]')
    await page.click('[data-testid="accent-theme-teal"]')
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.appearanceMode === 'light' && b.preferences.accentTheme === 'teal',
      'appearance saved'
    )
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.theme === 'light' &&
        document.documentElement.dataset.accent === 'teal',
      null,
      { timeout: 8_000 }
    )
    await shot(page, 'item118-settings-appearance-light.png')
    await page.click('[data-testid="settings-close"]')
    await page.waitForSelector('[data-testid="settings-center"]', { state: 'detached', timeout: 10_000 })
    evidence.steps.appearance = {
      appearanceMode: boot.preferences.appearanceMode,
      accentTheme: boot.preferences.accentTheme
    }

    const consoleErrors = logs.filter(
      (line) => line.startsWith('[console:error]') || line.startsWith('[pageerror]')
    )
    assert(consoleErrors.length === 0, `unexpected console/page errors: ${consoleErrors.join('\n')}`)
    await shot(page, 'item118-settings.png')

    // 10) Restart: the same state comes back and the legacy shortcut opens the center.
    await running.app.close()
    running = await launchApp(stateDir, logs)
    page = running.page
    boot = await page.evaluate(() => window.macbox.bootstrap())
    assert(boot.configs.length === 1, 'config lost after restart')
    assert(boot.preferences.spiderProxy.mode === 'manual' && boot.preferences.spiderProxy.url === 'http://127.0.0.1:7897',
      'Spider proxy lost after restart')
    assert(
      boot.playbackPreferences.playbackRate === 1.5 &&
        boot.playbackPreferences.forwardBufferSeconds === 45 &&
        boot.playbackPreferences.muted === false,
      `playback preferences lost after restart: ${JSON.stringify(boot.playbackPreferences)}`
    )
    assert(boot.searchHistory.length === 0 && boot.playbackHistory.length === 0, 'history reappeared after restart')
    assert(
      boot.preferences.appearanceMode === 'light' && boot.preferences.accentTheme === 'teal',
      'appearance lost after restart'
    )
    await openCenter(page, 'open-config', 'sources')
    await page.waitForSelector(`[data-testid="config-card-${config.id}"]`, { timeout: 10_000 })
    evidence.steps.restart = {
      configs: boot.configs.length,
      playbackPreferences: boot.playbackPreferences,
      appearanceMode: boot.preferences.appearanceMode,
      accentTheme: boot.preferences.accentTheme
    }

    const evidencePath = path.join(artifactsDir, 'item118-settings-smoke.json')
    await fs.writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8')
    console.log(`[item118-settings] PASSED: ${JSON.stringify(evidence.steps)}`)
    console.log(`[item118-settings] evidence: ${evidencePath}`)
  } catch (error) {
    evidence.failure = error instanceof Error ? error.message : String(error)
    evidence.logs = logs.slice(-80)
    const failurePath = path.join(artifactsDir, 'item118-settings-smoke-failure.json')
    await fs.writeFile(failurePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8').catch(() => undefined)
    console.error('[item118-settings] FAILED:', evidence.failure)
    if (logs.length > 0) console.error(logs.join('\n'))
    process.exitCode = 1
  } finally {
    if (running) await running.app.close().catch(() => undefined)
    if (server) server.processHandle.kill('SIGTERM')
  }
}

void main()
