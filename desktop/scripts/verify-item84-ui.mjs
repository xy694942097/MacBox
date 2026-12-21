#!/usr/bin/env node
/**
 * Item 84 focused UI smoke: light/dark surface boundaries + config manager
 * core (remote config load, editable persisted site alias with fallback,
 * original key/API untouched, centralized hidden restore). Not a full UI suite.
 */

import { _electron as electron } from 'playwright-core'
import * as fs from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const artifactsDir = path.join(root, 'artifacts')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function startFixtureServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/single.json') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(
        JSON.stringify({
          name: '单文件远程配置',
          sites: [
            {
              key: 'single_ok',
              name: '单文件 CMS 站',
              type: 1,
              api: 'https://cms.example.com/api.php/provide/vod/',
              searchable: 1,
              quickSearch: 1
            },
            {
              key: 'single_bad',
              name: '单文件不支持站',
              type: 0,
              api: 'https://xml.example.com/'
            }
          ]
        })
      )
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{"error":"missing"}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, base: `http://127.0.0.1:${server.address().port}` }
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
  // Make computed-style assertions deterministic in a background/occluded window.
  await page.addStyleTag({
    content: '*, *::before, *::after { transition: none !important; animation: none !important; }'
  })
  return { app, page, logs }
}

async function waitForBootstrap(page, predicate, description, timeout = 15_000) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      last = await page.evaluate(() => window.macbox.bootstrap())
      if (predicate(last)) return last
    } catch {
      // renderer may be mid-transition
    }
    await sleep(120)
  }
  throw new Error(`timed out waiting for bootstrap: ${description}; last=${JSON.stringify(last?.preferences)}`)
}

async function styleSnapshot(page) {
  return page.evaluate(() => {
    const css = (selector) => {
      const node = document.querySelector(selector)
      if (!node) return null
      const style = getComputedStyle(node)
      return {
        backgroundColor: style.backgroundColor,
        color: style.color,
        borderTopWidth: style.borderTopWidth,
        borderRightWidth: style.borderRightWidth,
        borderTopColor: style.borderTopColor,
        borderRightColor: style.borderRightColor,
        opacity: style.opacity,
        outlineColor: style.outlineColor
      }
    }
    return {
      theme: document.documentElement.dataset.theme,
      body: css('body'),
      sidebar: css('.sidebar'),
      modal: css('.modal'),
      configItem: css('.config-item'),
      input: css('.alias-input'),
      configModal: css('[data-testid="config-modal"]')
    }
  })
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-item84-state-'))
  const fixture = await startFixtureServer()
  const evidence = { generatedAt: new Date().toISOString(), stateDir, steps: {} }
  let running
  try {
    running = await launchApp(stateDir)
    const { page } = running
    let boot = await page.evaluate(() => window.macbox.bootstrap())
    assert(boot.configs.length === 0 && boot.sites.length === 0, 'expected clean isolated state')

    // Add remote config through config manager UI.
    await page.click('[data-testid="open-config"]')
    await page.waitForSelector('[data-testid="config-modal"]')
    await page.fill('[data-testid="config-url-input"]', `${fixture.base}/single.json`)
    await page.click('[data-testid="config-add-remote"]')
    boot = await waitForBootstrap(
      page,
      (b) => b.configs.some((config) => config.name === '单文件远程配置'),
      'remote config added'
    )
    const config = boot.configs.find((item) => item.name === '单文件远程配置')
    const originalSite = boot.sites.find((site) => site.key === 'single_ok')
    assert(config && originalSite, 'fixture config/site missing')
    const originalName = originalSite.name
    const originalApi = originalSite.api

    // Open alias editor and set a display alias.
    await page.click(`[data-testid="alias-toggle-${config.id}"]`)
    await page.waitForSelector(`[data-testid="alias-list-${config.id}"]`)
    const aliasInput = page.locator('[data-testid="site-alias-input-single_ok"]')
    await aliasInput.fill('客厅主源')
    await aliasInput.press('Enter')
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.siteAliases[originalSite.id] === '客厅主源',
      'alias saved'
    )
    assert(boot.sites.find((site) => site.id === originalSite.id).name === originalName, 'original site name changed')
    assert(boot.sites.find((site) => site.id === originalSite.id).key === 'single_ok', 'original site key changed')
    assert(boot.sites.find((site) => site.id === originalSite.id).api === originalApi, 'original site api changed')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="site-single_ok"] .site-name')?.textContent?.trim() === '客厅主源',
      null,
      { timeout: 8_000 }
    )
    // Clearing alias falls back to the original name.
    await aliasInput.fill('')
    await aliasInput.press('Enter')
    boot = await waitForBootstrap(
      page,
      (b) => !(originalSite.id in b.preferences.siteAliases),
      'blank alias cleared'
    )
    await page.waitForFunction(
      (name) => document.querySelector('[data-testid="site-single_ok"] .site-name')?.textContent?.trim() === name,
      originalName,
      { timeout: 8_000 }
    )
    // Set alias again for persistence + final state.
    await aliasInput.fill('客厅主源')
    await aliasInput.press('Enter')
    await waitForBootstrap(
      page,
      (b) => b.preferences.siteAliases[originalSite.id] === '客厅主源',
      'alias saved again'
    )
    assert(
      await page.locator(`[data-testid="alias-row-single_ok"] .alias-original-meta`).innerText()
        .then((text) => text.includes('single_ok') && text.includes(originalApi)),
      'alias editor should preserve/show original key and api'
    )
    await page.click('[data-testid="config-close"]')
    await page.waitForSelector('[data-testid="config-modal"]', { state: 'detached' })

    // Alias is searchable and displays in the sidebar filter.
    await page.fill('[data-testid="site-filter-input"]', '客厅')
    await page.waitForSelector('[data-testid="site-single_ok"]')
    await page.click('[data-testid="site-filter-clear"]')

    // Row actions are overlay-only (visible on hover/focus, not permanently taking row space)
    // and keyboard reachable via focus-within. Then restore from centralized hidden list.
    const actionLayout = await page.evaluate(() => {
      const row = document.querySelector('.site-row')
      const item = row.querySelector('.site-item')
      const actions = row.querySelector('.site-row-actions')
      const a = actions.getBoundingClientRect()
      const r = row.getBoundingClientRect()
      const itemBox = item.getBoundingClientRect()
      return {
        restOpacity: getComputedStyle(actions).opacity,
        actionsPosition: getComputedStyle(actions).position,
        itemFillsRow: itemBox.width >= r.width - 2,
        actionsOverlayRight: Math.abs(a.right - r.right) <= 8
      }
    })
    assert(actionLayout.restOpacity === '0', 'row actions should be hidden by default')
    assert(actionLayout.actionsPosition === 'absolute', 'row actions should overlay instead of reserving row space')
    assert(actionLayout.itemFillsRow && actionLayout.actionsOverlayRight, `row action layout mismatch: ${JSON.stringify(actionLayout)}`)
    await page.locator('[data-testid="site-hide-single_ok"]').focus()
    await page.waitForFunction(() => document.querySelector('.site-row')?.matches(':focus-within') === true)
    await page.keyboard.press('Enter')
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.hiddenSiteIds.includes(originalSite.id),
      'site hidden'
    )
    await page.click('[data-testid="site-filter-hidden"]')
    await waitForBootstrap(page, (b) => b.preferences.siteFilterMode === 'hidden', 'hidden filter')
    await page.waitForSelector('[data-testid="hidden-restore-list"]')
    assert(
      (await page.locator('[data-testid="hidden-restore-list"] [data-testid="site-restore-single_ok"]').count()) === 1,
      'hidden site should be in centralized restore list'
    )
    await page.click('[data-testid="site-restore-single_ok"]')
    await waitForBootstrap(
      page,
      (b) => !b.preferences.hiddenSiteIds.includes(originalSite.id),
      'hidden site restored'
    )
    await page.click('[data-testid="site-filter-all"]')
    await waitForBootstrap(page, (b) => b.preferences.siteFilterMode === 'all', 'all filter')

    // Dark theme: restrained but visible borders and a solid, distinct config manager.
    await page.click('[data-testid="appearance-button"]')
    await page.click('[data-testid="appearance-mode-dark"]')
    await waitForBootstrap(page, (b) => b.preferences.appearanceMode === 'dark', 'dark mode')
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
    await page.click('[data-testid="appearance-button"]')
    await page.click('[data-testid="open-config"]')
    await page.waitForSelector('[data-testid="config-modal"]')
    await page.click(`[data-testid="alias-toggle-${config.id}"]`)
    await page.waitForSelector(`[data-testid="alias-list-${config.id}"]`)
    await page.mouse.move(1, 1)
    await sleep(350)
    const dark = await styleSnapshot(page)
    assert(dark.theme === 'dark', 'dark theme dataset missing')
    assert(dark.body.backgroundColor === 'rgb(16, 18, 21)', `unexpected dark app bg: ${dark.body.backgroundColor}`)
    assert(dark.sidebar.backgroundColor === 'rgb(21, 24, 28)', `unexpected dark sidebar: ${dark.sidebar.backgroundColor}`)
    assert(dark.sidebar.borderRightWidth === '1px', 'dark sidebar border missing')
    assert(dark.modal.opacity === '1' && dark.modal.backgroundColor === 'rgb(32, 37, 44)', `dark modal not solid raised surface: ${JSON.stringify(dark.modal)}`)
    assert(dark.configModal.opacity === '1', 'dark config modal must not be transparent')
    assert(dark.modal.borderTopWidth === '1px' && dark.modal.borderTopColor === 'rgb(75, 85, 99)', `dark modal border mismatch: ${JSON.stringify(dark.modal)}`)
    assert(dark.configItem.backgroundColor === 'rgb(23, 27, 32)', `dark config card surface mismatch: ${JSON.stringify(dark.configItem)}`)
    assert(dark.configItem.borderTopWidth === '1px' && dark.configItem.borderTopColor === 'rgb(53, 61, 72)', `dark config card border mismatch: ${JSON.stringify(dark.configItem)}`)
    assert(dark.input.backgroundColor === 'rgb(19, 22, 26)', `dark input surface mismatch: ${JSON.stringify(dark.input)}`)
    evidence.steps.dark = dark
    await page.screenshot({ path: path.join(artifactsDir, 'item84-dark-config.png') })

    // Light theme: preserve existing light surfaces and readable borders.
    await page.click('[data-testid="config-close"]')
    await page.click('[data-testid="appearance-button"]')
    await page.click('[data-testid="appearance-mode-light"]')
    await waitForBootstrap(page, (b) => b.preferences.appearanceMode === 'light', 'light mode')
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
    await page.click('[data-testid="appearance-button"]')
    await page.click('[data-testid="open-config"]')
    await page.waitForSelector('[data-testid="config-modal"]')
    await page.click(`[data-testid="alias-toggle-${config.id}"]`)
    await page.waitForSelector(`[data-testid="alias-list-${config.id}"]`)
    await page.mouse.move(1, 1)
    await sleep(350)
    const light = await styleSnapshot(page)
    assert(light.theme === 'light', 'light theme dataset missing')
    assert(light.body.backgroundColor === 'rgb(244, 245, 247)', `light app bg regressed: ${light.body.backgroundColor}`)
    assert(light.sidebar.backgroundColor === 'rgb(236, 238, 242)', `light sidebar regressed: ${light.sidebar.backgroundColor}`)
    assert(light.modal.backgroundColor === 'rgb(255, 255, 255)' && light.modal.opacity === '1', `light modal mismatch: ${JSON.stringify(light.modal)}`)
    assert(light.configItem.borderTopWidth === '1px' && light.configItem.borderTopColor === 'rgb(215, 219, 226)', `light config card border mismatch: ${JSON.stringify(light.configItem)}`)
    evidence.steps.light = light
    await page.screenshot({ path: path.join(artifactsDir, 'item84-light-config.png') })
    await page.click('[data-testid="config-close"]')

    const firstLogs = running.logs.filter((line) => line.startsWith('[pageerror]'))
    await running.app.close()
    running = null

    const persisted = JSON.parse(await fs.readFile(path.join(stateDir, 'state.json'), 'utf8'))
    assert(persisted.preferences.siteAliases[originalSite.id] === '客厅主源', 'alias not persisted to state.json')
    assert(persisted.preferences.appearanceMode === 'light', 'appearance mode not persisted')

    // Restart: alias, configuration load and light theme survive.
    running = await launchApp(stateDir)
    const page2 = running.page
    await waitForBootstrap(
      page2,
      (b) => b.sites.some((site) => site.id === originalSite.id) && b.preferences.siteAliases[originalSite.id] === '客厅主源',
      'persisted state reloaded'
    )
    await page2.waitForFunction(
      () =>
        document.documentElement.dataset.theme === 'light' &&
        document.querySelector('[data-testid="site-single_ok"] .site-name')?.textContent?.trim() === '客厅主源',
      null,
      { timeout: 8_000 }
    )
    await sleep(350)
    const afterRestart = await page2.evaluate(async () => {
      const boot = await window.macbox.bootstrap()
      const site = boot.sites.find((item) => item.key === 'single_ok')
      return {
        theme: document.documentElement.dataset.theme,
        aliasText: document.querySelector('[data-testid="site-single_ok"] .site-name')?.textContent?.trim(),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        siteKey: site?.key,
        siteName: site?.name,
        siteApi: site?.api
      }
    })
    evidence.steps.afterRestart = afterRestart
    const secondLogs = running.logs.filter((line) => line.startsWith('[pageerror]'))
    await running.app.close()
    running = null

    assert(firstLogs.length === 0, `page errors in first run: ${firstLogs.join('\n')}`)
    assert(secondLogs.length === 0, `page errors after restart: ${secondLogs.join('\n')}`)
    evidence.passed = true
    await fs.writeFile(path.join(artifactsDir, 'item84-ui-smoke.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.log('[verify-item84] PASSED')
    console.log(JSON.stringify({ dark: { modal: dark.modal, configItem: dark.configItem }, light: { modal: light.modal, configItem: light.configItem }, afterRestart }, null, 2))
  } catch (error) {
    evidence.passed = false
    evidence.error = error?.stack || String(error)
    await fs.mkdir(artifactsDir, { recursive: true })
    await fs.writeFile(path.join(artifactsDir, 'item84-ui-smoke-failure.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.error(`[verify-item84] FAILED: ${error?.message || String(error)}`)
    if (running) await running.app.close().catch(() => undefined)
    process.exitCode = 1
  } finally {
    await new Promise((resolve) => fixture.server.close(resolve))
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
