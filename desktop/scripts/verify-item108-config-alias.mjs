#!/usr/bin/env node
/**
 * Item 108 focused UI smoke: whole-config aliases in the config manager card
 * and sidebar (optional alias on add, save/fallback, duplicate disambiguation,
 * refresh/restart persistence, original site names untouched). Not a full UI suite.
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
    if (url.pathname === '/other.json') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(
        JSON.stringify({
          name: '另一个远程配置',
          sites: [
            {
              key: 'other_ok',
              name: '另一配置站点',
              type: 1,
              api: 'https://other.example.com/api.php/provide/vod/',
              searchable: 1,
              quickSearch: 1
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

// The sidebar hides its filter and sort chips behind one toggle; open it only when it is closed.
async function showSidebarFilters(target) {
  const toggle = target.locator('[data-testid="site-filter-toggle"]')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
}

async function waitForText(page, selector, expected, timeout = 8_000) {
  await page.waitForFunction(
    ({ selector, expected }) =>
      document.querySelector(selector)?.textContent?.trim() === expected,
    { selector, expected },
    { timeout }
  )
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-item108-state-'))
  const fixture = await startFixtureServer()
  const host = new URL(fixture.base).host
  const evidence = { generatedAt: new Date().toISOString(), stateDir, steps: {} }
  let running
  try {
    running = await launchApp(stateDir)
    const { page } = running
    let boot = await page.evaluate(() => window.macbox.bootstrap())
    assert(boot.configs.length === 0 && boot.sites.length === 0, 'expected clean isolated state')

    // Add first remote config without alias: card and sidebar show original config name/hostname.
    await page.click('[data-testid="open-config"]')
    await page.waitForSelector('[data-testid="settings-center"]')
    await page.fill('[data-testid="config-url-input"]', `${fixture.base}/single.json`)
    await page.click('[data-testid="config-add-remote"]')
    boot = await waitForBootstrap(page, (b) => b.configs.length === 1, 'first remote config added')
    const config = boot.configs[0]
    const originalSite = boot.sites.find((site) => site.key === 'single_ok')
    assert(originalSite, 'fixture site missing')
    assert(config.url === `${fixture.base}/single.json`, 'config source URL not retained')
    const originalConfigName = config.name
    const originalSiteName = originalSite.name
    const originalSiteApi = originalSite.api
    // Config has no declared name, so fallback is the remote host.
    assert(originalConfigName === host, `expected hostname fallback ${host}, got ${originalConfigName}`)
    await waitForText(page, `[data-testid="config-card-${config.id}"] .config-item-name`, host)
    await waitForText(page, `[data-testid="repo-group-${config.id}"] .repo-group-name`, host)

    // No per-site alias UI or legacy editor remains.
    const legacyAliasUi = await page.evaluate(() => ({
      toggleCount: document.querySelectorAll('[data-testid^="alias-toggle-"]').length,
      editorCount: document.querySelectorAll('.alias-editor').length,
      siteAliasInputCount: document.querySelectorAll('[data-testid^="site-alias-input-"]').length,
      hasSiteAliasText: document.body.innerText.includes('站点别名')
    }))
    assert(
      legacyAliasUi.toggleCount === 0 &&
        legacyAliasUi.editorCount === 0 &&
        legacyAliasUi.siteAliasInputCount === 0 &&
        !legacyAliasUi.hasSiteAliasText,
      `legacy per-site alias UI still present: ${JSON.stringify(legacyAliasUi)}`
    )

    // Edit whole-config alias on the remote config card.
    const aliasInput = page.locator(`[data-testid="config-alias-input-${config.id}"]`)
    await aliasInput.fill('老刘贝')
    await aliasInput.press('Enter')
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.configAliases[config.id] === '老刘贝',
      'config alias saved'
    )
    assert(Object.keys(boot.preferences.configAliases).length === 1, 'config alias should be keyed by config ID')
    assert(!('siteAliases' in boot.preferences), 'legacy siteAliases must not be exposed')
    await waitForText(page, `[data-testid="config-card-${config.id}"] .config-item-name`, '老刘贝')
    await waitForText(page, `[data-testid="repo-group-${config.id}"] .repo-group-name`, '老刘贝')
    await waitForText(page, '[data-testid="site-single_ok"] .site-name', originalSiteName)
    const cardDetails = await page.locator(`[data-testid="config-card-${config.id}"] .config-item-meta`).innerText()
    assert(cardDetails.includes(`原名：${originalConfigName}`), 'card should still show original config name')
    assert(cardDetails.includes(`地址：${config.url}`), 'card should still show original URL')
    assert(
      boot.sites.find((site) => site.id === originalSite.id).name === originalSiteName &&
        boot.sites.find((site) => site.id === originalSite.id).api === originalSiteApi,
      'site names/API must remain untouched by config alias'
    )
    evidence.steps.cardAlias = {
      configId: config.id,
      configName: boot.configs.find((item) => item.id === config.id).name,
      alias: boot.preferences.configAliases[config.id],
      cardTitle: '老刘贝',
      sidebarTitle: '老刘贝',
      siteName: originalSiteName
    }

    // Clearing/whitespace alias falls back to original config name/hostname.
    await aliasInput.fill('   ')
    await aliasInput.press('Enter')
    boot = await waitForBootstrap(
      page,
      (b) => !(config.id in b.preferences.configAliases),
      'blank alias cleared'
    )
    await waitForText(page, `[data-testid="config-card-${config.id}"] .config-item-name`, originalConfigName)
    await waitForText(page, `[data-testid="repo-group-${config.id}"] .repo-group-name`, originalConfigName)
    await waitForText(page, '[data-testid="site-single_ok"] .site-name', originalSiteName)
    evidence.steps.fallback = { cardTitle: originalConfigName, sidebarTitle: originalConfigName }

    // Set alias again, then refresh the config: stable config ID keeps alias.
    await aliasInput.fill('老刘贝')
    await aliasInput.press('Enter')
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.configAliases[config.id] === '老刘贝',
      'alias saved again'
    )
    const fetchedAtBefore = boot.configs.find((item) => item.id === config.id).fetchedAt
    await page.click(`[data-testid="config-refresh-${config.id}"]`)
    boot = await waitForBootstrap(
      page,
      (b) => {
        const refreshed = b.configs.find((item) => item.id === config.id)
        return Boolean(refreshed) && refreshed.fetchedAt !== fetchedAtBefore
      },
      'config refreshed'
    )
    assert(boot.preferences.configAliases[config.id] === '老刘贝', 'alias lost after refresh')
    await waitForText(page, `[data-testid="config-card-${config.id}"] .config-item-name`, '老刘贝')
    await waitForText(page, `[data-testid="repo-group-${config.id}"] .repo-group-name`, '老刘贝')
    await waitForText(page, '[data-testid="site-single_ok"] .site-name', originalSiteName)
    evidence.steps.refresh = {
      fetchedAtChanged: boot.configs.find((item) => item.id === config.id).fetchedAt !== fetchedAtBefore,
      alias: boot.preferences.configAliases[config.id]
    }

    // Add second remote config with optional alias filled: duplicates allowed + disambiguated.
    await page.fill('[data-testid="config-url-input"]', `${fixture.base}/other.json`)
    await page.fill('[data-testid="config-add-alias-input"]', '老刘贝')
    await page.click('[data-testid="config-add-remote"]')
    boot = await waitForBootstrap(
      page,
      (b) =>
        b.configs.length === 2 &&
        b.configs.every((item) => b.preferences.configAliases[item.id] === '老刘贝'),
      'second remote config added with alias'
    )
    const secondConfig = boot.configs.find((item) => item.url === `${fixture.base}/other.json`)
    assert(secondConfig, 'second config missing')
    assert(
      boot.sites.find((site) => site.key === 'other_ok')?.name === '另一配置站点',
      'second config site name changed'
    )
    await waitForText(page, `[data-testid="config-card-${secondConfig.id}"] .config-item-name`, '老刘贝')
    await page.waitForSelector(`[data-testid="config-card-${secondConfig.id}"] .config-alias-hint`)
    const duplicateState = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.config-item')].map((card) => ({
        title: card.querySelector('.config-item-name')?.textContent?.trim(),
        hint: card.querySelector('.config-alias-hint')?.textContent?.trim(),
        meta: card.querySelector('.config-item-meta')?.textContent || ''
      }))
      const groups = [...document.querySelectorAll('.repo-group')].map((group) => ({
        name: group.querySelector('.repo-group-name')?.textContent?.trim(),
        meta: group.querySelector('.repo-group-meta')?.textContent?.trim()
      }))
      return { cards, groups }
    })
    assert(
      duplicateState.cards.length === 2 &&
        duplicateState.cards.every((card) => card.title === '老刘贝' && card.hint?.includes('同名')),
      `duplicate config disambiguation missing: ${JSON.stringify(duplicateState.cards)}`
    )
    assert(
      duplicateState.cards[0].meta.includes(`${fixture.base}/single.json`) &&
        duplicateState.cards[1].meta.includes(`${fixture.base}/other.json`),
      'original URLs should stay visible on aliased cards'
    )
    assert(
      duplicateState.groups.filter((group) => group.name === '老刘贝').length === 2 &&
        duplicateState.groups.some((group) => group.meta?.includes('single.json')) &&
        duplicateState.groups.some((group) => group.meta?.includes('other.json')),
      `duplicate sidebar disambiguation missing: ${JSON.stringify(duplicateState.groups)}`
    )
    assert(
      await page.locator('[data-testid="config-add-alias-input"]').inputValue() === '',
      'add alias input should clear after add'
    )
    evidence.steps.duplicateAliases = duplicateState
    await page.screenshot({ path: path.join(artifactsDir, 'item108-config-alias.png') })

    // Hidden site restore still works and keeps original site name + config alias context.
    await page.click('[data-testid="settings-close"]')
    await page.waitForSelector('[data-testid="settings-center"]', { state: 'detached' })
    await page.locator('[data-testid="site-hide-single_ok"]').focus()
    await page.keyboard.press('Enter')
    await waitForBootstrap(page, (b) => b.preferences.hiddenSiteIds.includes(originalSite.id), 'site hidden')
    await showSidebarFilters(page)
    await page.click('[data-testid="site-filter-hidden"]')
    await waitForBootstrap(page, (b) => b.preferences.siteFilterMode === 'hidden', 'hidden filter')
    await page.waitForSelector('[data-testid="hidden-restore-list"]')
    const hiddenRowText = await page.locator('[data-testid="hidden-site-single_ok"]').innerText()
    assert(hiddenRowText.includes(originalSiteName), 'hidden site row must keep original site name')
    assert(hiddenRowText.includes('老刘贝'), 'hidden site row should identify config by alias')
    await page.click('[data-testid="site-restore-single_ok"]')
    await waitForBootstrap(page, (b) => !b.preferences.hiddenSiteIds.includes(originalSite.id), 'site restored')
    await showSidebarFilters(page)
    await page.click('[data-testid="site-filter-all"]')
    await waitForBootstrap(page, (b) => b.preferences.siteFilterMode === 'all', 'all filter')
    evidence.steps.hiddenRestore = { text: hiddenRowText }

    // Verify persisted state and restart survival.
    const firstLogs = running.logs.filter((line) => line.startsWith('[pageerror]'))
    await running.app.close()
    running = null

    const persisted = JSON.parse(await fs.readFile(path.join(stateDir, 'desktop-state.json'), 'utf8'))
    assert(
      persisted.preferences.configAliases[config.id] === '老刘贝' &&
        persisted.preferences.configAliases[secondConfig.id] === '老刘贝',
      `config aliases not persisted to desktop-state.json: ${JSON.stringify(persisted.preferences.configAliases)}`
    )
    assert(!('siteAliases' in persisted.preferences), 'legacy siteAliases should not persist in normalized state')

    running = await launchApp(stateDir)
    const page2 = running.page
    await waitForBootstrap(
      page2,
      (b) =>
        b.configs.length === 2 &&
        b.preferences.configAliases[config.id] === '老刘贝' &&
        b.preferences.configAliases[secondConfig.id] === '老刘贝',
      'persisted aliases reloaded'
    )
    await page2.waitForFunction(
      () =>
        [...document.querySelectorAll('.repo-group-name')].filter(
          (node) => node.textContent?.trim() === '老刘贝'
        ).length === 2,
      null,
      { timeout: 8_000 }
    )
    await page2.click('[data-testid="open-config"]')
    await page2.waitForSelector('[data-testid="settings-center"]')
    await waitForText(page2, `[data-testid="config-card-${config.id}"] .config-item-name`, '老刘贝')
    await waitForText(page2, `[data-testid="config-card-${secondConfig.id}"] .config-item-name`, '老刘贝')
    await waitForText(page2, '[data-testid="site-single_ok"] .site-name', originalSiteName)
    const afterRestart = await page2.evaluate(async () => {
      const boot = await window.macbox.bootstrap()
      return {
        aliases: boot.preferences.configAliases,
        configTitles: [...document.querySelectorAll('.config-item-name')].map((node) => node.textContent?.trim()),
        sidebarTitles: [...document.querySelectorAll('.repo-group-name')].map((node) => node.textContent?.trim()),
        siteNames: boot.sites.map((site) => site.name),
        legacyAliasToggle: document.querySelectorAll('[data-testid^="alias-toggle-"]').length
      }
    })
    evidence.steps.afterRestart = afterRestart
    const secondLogs = running.logs.filter((line) => line.startsWith('[pageerror]'))
    await running.app.close()
    running = null

    assert(firstLogs.length === 0, `page errors in first run: ${firstLogs.join('\n')}`)
    assert(secondLogs.length === 0, `page errors after restart: ${secondLogs.join('\n')}`)
    assert(
      afterRestart.configTitles.every((title) => title === '老刘贝') &&
        afterRestart.sidebarTitles.filter((title) => title === '老刘贝').length === 2,
      `alias display did not survive restart: ${JSON.stringify(afterRestart)}`
    )
    assert(afterRestart.siteNames.includes(originalSiteName), 'original site name lost after restart')
    evidence.passed = true
    await fs.writeFile(path.join(artifactsDir, 'item108-config-alias.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.log('[verify-item108] PASSED')
    console.log(
      JSON.stringify(
        {
          cardAlias: evidence.steps.cardAlias,
          fallback: evidence.steps.fallback,
          refresh: evidence.steps.refresh,
          duplicates: {
            cards: duplicateState.cards.map((card) => ({ title: card.title, hint: card.hint })),
            groups: duplicateState.groups
          },
          hiddenRestore: evidence.steps.hiddenRestore,
          afterRestart
        },
        null,
        2
      )
    )
  } catch (error) {
    evidence.passed = false
    evidence.error = error?.stack || String(error)
    await fs.mkdir(artifactsDir, { recursive: true })
    await fs.writeFile(path.join(artifactsDir, 'item108-config-alias-failure.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.error(`[verify-item108] FAILED: ${error?.message || String(error)}`)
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
