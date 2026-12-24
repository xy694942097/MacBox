#!/usr/bin/env node
/**
 * Phase 3 configuration persistence + recovery smoke.
 * Launches the built Electron app against an isolated state dir and a local
 * HTTP fixture server, exercises remote / multi-repo / local import, sidebar
 * preferences, theme persistence across restart, and cache retention on
 * refresh failures. Not a full UI test suite.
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
const executablePath = process.env.MACBOX_EXECUTABLE || undefined
const expectPackaged = Boolean(executablePath)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function startFixtureServer() {
  const state = { singleFail: false, childOneFail: false, requests: [] }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1`)
    state.requests.push(url.pathname)
    const base = `http://127.0.0.1:${server.address().port}`
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    if (url.pathname === '/single.json') {
      if (state.singleFail) return json(500, { error: 'fixture outage' })
      return json(200, {
        name: '单文件远程配置',
        author: 'Phase3 Smoke',
        sites: [
          {
            key: 'single_ok',
            name: '单文件 CMS 站',
            type: 1,
            api: `${base}/cms-single/api.php/provide/vod/`,
            searchable: 1,
            quickSearch: 1
          },
          {
            key: 'single_bad',
            name: '单文件不支持站',
            type: 0,
            api: `${base}/xml-single/`
          }
        ]
      })
    }
    if (url.pathname === '/multi.json') {
      return json(200, {
        name: '多仓总入口',
        urls: [
          { name: '多仓子站一', url: './child-one.json' },
          { name: '多仓子站二', url: './child-two.json' },
          { name: '多仓失败子站', url: './missing-child.json' }
        ]
      })
    }
    if (url.pathname === '/child-one.json') {
      if (state.childOneFail) return json(503, { error: 'child outage' })
      return json(200, {
        name: '多仓子站一配置',
        sites: [
          {
            key: 'child1_a',
            name: '子站一 CMS A',
            type: 1,
            api: `${base}/cms-one-a/api.php/provide/vod/`,
            searchable: 1,
            quickSearch: 1
          },
          {
            key: 'child1_b',
            name: '子站一 CMS B',
            type: 1,
            api: `${base}/cms-one-b/api.php/provide/vod/`,
            searchable: 1,
            quickSearch: 1
          }
        ]
      })
    }
    if (url.pathname === '/unsupported-only.json') {
      return json(200, {
        name: '仅不支持站点配置',
        sites: [
          {
            key: 'only_bad',
            name: '仅不支持站点',
            type: 0,
            api: `${base}/xml-only/`
          }
        ]
      })
    }
    if (url.pathname === '/child-two.json') {
      return json(200, {
        name: '多仓子站二配置',
        sites: [
          {
            key: 'child2_ok',
            name: '子站二 CMS',
            type: 1,
            api: `${base}/cms-two/api.php/provide/vod/`,
            searchable: 1,
            quickSearch: 1
          }
        ]
      })
    }
    return json(404, { error: 'missing fixture' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, state, base: `http://127.0.0.1:${server.address().port}` }
}

async function launchApp(stateDir, env = {}) {
  const launchOptions = {
    env: {
      ...process.env,
      MACBOX_STATE_DIR: stateDir,
      ELECTRON_ENABLE_LOGGING: '1',
      ...env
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
  await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15_000 })
  return { app, page, logs }
}

async function waitForBootstrap(page, predicate, description, timeout = 20_000) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      last = await page.evaluate(() => window.macbox.bootstrap())
      if (predicate(last)) return last
    } catch {
      // renderer may be mid-transition
    }
    await sleep(150)
  }
  throw new Error(`timed out waiting for bootstrap: ${description}; last=${JSON.stringify(last?.preferences ?? last)}`)
}

// The sidebar hides its filter and sort chips behind one toggle; open it only when it is closed.
async function showSidebarFilters(target) {
  const toggle = target.locator('[data-testid="site-filter-toggle"]')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
}

function siteByName(bootstrap, name) {
  return bootstrap.sites.find((site) => site.name === name)
}

function configByName(bootstrap, name) {
  return bootstrap.configs.find((config) => config.name === name)
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-phase3-state-'))
  const localDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-phase3-local-'))
  const localPath = path.join(localDir, 'local-config.json')
  const localContent = JSON.stringify({
    name: '本地单文件配置',
    sites: [
      {
        key: 'local_ok',
        name: '本地 CMS 站点',
        type: 1,
        api: 'https://local.example.com/api.php/provide/vod/',
        searchable: 1,
        quickSearch: 1
      },
      {
        key: 'local_bad',
        name: '本地不支持站点',
        type: 0,
        api: 'https://local.example.com/api.php/provide/vod/at/xml/'
      }
    ]
  })
  await fs.writeFile(localPath, localContent, 'utf8')

  const fixture = await startFixtureServer()
  const evidence = {
    generatedAt: new Date().toISOString(),
    appMode: expectPackaged ? 'packaged' : 'out-build',
    stateDir,
    localFixture: localPath,
    steps: {}
  }

  let first
  let second
  let corrupt
  let firstLogs = []
  let secondLogs = []
  let corruptLogs = []
  try {
    first = await launchApp(stateDir, { MACBOX_DISABLE_AUTO_DEFAULTS: '1' })
    const { page } = first
    let boot = await page.evaluate(() => window.macbox.bootstrap())
    assert(boot.configs.length === 0 && boot.sites.length === 0, 'expected clean isolated state')
    evidence.steps.cleanBoot = { configs: boot.configs.length, sites: boot.sites.length }

    await page.click('[data-testid="open-config"]')
    await page.waitForSelector('[data-testid="settings-center"]')

    // 1) Remote single config
    await page.fill('[data-testid="config-url-input"]', `${fixture.base}/single.json`)
    await page.click('[data-testid="config-add-remote"]')
    boot = await waitForBootstrap(
      page,
      (b) => b.configs.some((config) => config.name === '单文件远程配置'),
      'remote single config added'
    )
    const singleConfig = boot.configs.find((config) => config.name === '单文件远程配置')
    assert(singleConfig && singleConfig.kind === 'remote' && singleConfig.enabled, 'single remote view invalid')
    assert(singleConfig.siteCount === 2 && singleConfig.supportedCount === 1, 'single count mismatch')
    assert(siteByName(boot, '单文件 CMS 站'), 'single supported site missing')
    assert(singleConfig.id, 'single id missing')
    await page.click('[data-testid="settings-close"]')

    // 2) Remote multi-repo with one failed child
    await page.click('[data-testid="open-config"]')
    await page.fill('[data-testid="config-url-input"]', `${fixture.base}/multi.json`)
    await page.click('[data-testid="config-add-remote"]')
    boot = await waitForBootstrap(
      page,
      (b) => b.configs.some((config) => config.name === '多仓总入口'),
      'multi repo added'
    )
    const rootConfig = configByName(boot, '多仓总入口')
    assert(rootConfig && rootConfig.kind === 'repository', 'root repository config missing')
    const children = boot.configs.filter((config) => config.parentId === rootConfig.id)
    assert(children.length === 3, `expected 3 multi-repo children, got ${children.length}`)
    const childOne = configByName(boot, '多仓子站一')
    const childTwo = configByName(boot, '多仓子站二')
    const childFailed = configByName(boot, '多仓失败子站')
    assert(childOne && childTwo && childFailed, 'multi-repo child names missing')
    assert(childFailed.lastError && childFailed.lastError.includes('404'), 'failed child should expose 404 error')
    assert(boot.sites.filter((site) => site.configId === childOne.id).length === 2, 'child one sites mismatch')
    await page.waitForSelector(`[data-testid="repo-group-${childOne.id}"]`)
    const childOneText = await page.locator(`[data-testid="repo-group-${childOne.id}"]`).innerText()
    assert(childOneText.includes('多仓总入口'), 'multi-repo child group should show root name')

    // 3) Local JSON import via main dialog (stubbed in Electron main process by this harness)
    await first.app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
    }, localPath)
    await page.click('[data-testid="import-local-config"]')
    boot = await waitForBootstrap(
      page,
      (b) => b.configs.some((config) => config.kind === 'local' && config.name === '本地单文件配置'),
      'local config imported'
    )
    const localConfig = boot.configs.find((config) => config.name === '本地单文件配置')
    assert(localConfig && localConfig.fileName === 'local-config.json', 'local config metadata mismatch')
    assert(!JSON.stringify(localConfig).includes(localPath), 'absolute local path should not be exposed to renderer')
    assert(boot.sites.some((site) => site.name === '本地 CMS 站点'), 'local site missing')
    await page.click('[data-testid="settings-close"]')

    // First supported site is selected automatically after first config is added.
    assert(boot.selectedSiteId === siteByName(boot, '单文件 CMS 站').id, 'default selection should be first compatible site')

    // 4) Sidebar interactions: hide current site -> selection advances -> restore from hidden filter.
    await page.locator('[data-testid="site-single_ok"]').hover()
    await page.click('[data-testid="site-hide-single_ok"]')
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.hiddenSiteIds.includes(siteByName(b, '单文件 CMS 站').id),
      'single site hidden'
    )
    assert(boot.selectedSiteId === siteByName(boot, '子站一 CMS A').id, 'hiding selected site should advance selection')
    await showSidebarFilters(page)
    await page.click('[data-testid="site-filter-hidden"]')
    boot = await waitForBootstrap(page, (b) => b.preferences.siteFilterMode === 'hidden', 'hidden filter active')
    await page.waitForSelector('[data-testid="site-restore-single_ok"]')
    await page.click('[data-testid="site-restore-single_ok"]')
    boot = await waitForBootstrap(
      page,
      (b) => !b.preferences.hiddenSiteIds.includes(siteByName(b, '单文件 CMS 站').id),
      'single site restored'
    )

    // Back to all; hide local unsupported site and leave hidden across restart.
    await showSidebarFilters(page)
    await page.click('[data-testid="site-filter-all"]')
    boot = await waitForBootstrap(page, (b) => b.preferences.siteFilterMode === 'all', 'all filter active')
    const localBad = siteByName(boot, '本地不支持站点')
    await page.locator('[data-testid="site-local_bad"]').hover()
    await page.click('[data-testid="site-hide-local_bad"]')
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.hiddenSiteIds.includes(localBad.id),
      'local unsupported site hidden'
    )

    // Manual reorder in child-one: move A down so B is first.
    await showSidebarFilters(page)
    await page.click('[data-testid="site-sort-manual"]')
    boot = await waitForBootstrap(page, (b) => b.preferences.sortMode === 'manual', 'manual sort active')
    const childOneA = siteByName(boot, '子站一 CMS A')
    const childOneB = siteByName(boot, '子站一 CMS B')
    await page.locator('[data-testid="site-child1_a"]').hover()
    await page.click('[data-testid="site-move-down-child1_a"]')
    boot = await waitForBootstrap(
      page,
      (b) => (b.preferences.siteOrderByRepo[childOne.id] ?? [])[0] === childOneB.id,
      'manual site order persisted'
    )
    await page.waitForFunction(
      (groupId) => {
        const names = Array.from(
          document.querySelectorAll(`[data-testid="repo-group-${groupId}"] .site-name`)
        ).map((node) => node.textContent?.trim())
        return names[0] === '子站一 CMS B'
      },
      childOne.id,
      { timeout: 8_000 }
    )
    const childOneNames = await page
      .locator(`[data-testid="repo-group-${childOne.id}"] .site-name`)
      .allInnerTexts()
    assert(
      childOneNames[0] === '子站一 CMS B' && childOneNames[1] === '子站一 CMS A',
      `manual DOM order mismatch: ${JSON.stringify(childOneNames)}`
    )
    assert(boot.selectedSiteId === childOneA.id, 'reordering should not change selection')

    // Collapse child-one group and leave collapsed across restart.
    await page.click(`[data-testid="repo-collapse-${childOne.id}"]`)
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.collapsedRepoIds.includes(childOne.id),
      'child-one collapsed'
    )
    await page.waitForFunction(
      (id) =>
        document.querySelector(`[data-testid="repo-collapse-${id}"]`)?.getAttribute('aria-expanded') === 'false',
      childOne.id
    )

    // Hide child-two repository; verify hidden restore row, then leave hidden for restart.
    await page.click(`[data-testid="repo-hide-${childTwo.id}"]`)
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.hiddenRepoIds.includes(childTwo.id),
      'child-two repo hidden'
    )
    await showSidebarFilters(page)
    await page.click('[data-testid="site-filter-hidden"]')
    await waitForBootstrap(page, (b) => b.preferences.siteFilterMode === 'hidden', 'hidden filter for repo')
    await page.waitForSelector(`[data-testid="repo-restore-${childTwo.id}"]`)
    // Restore then hide again to leave hidden persisted state (exercises repo restore action).
    await page.click(`[data-testid="repo-restore-${childTwo.id}"]`)
    await waitForBootstrap(
      page,
      (b) => !b.preferences.hiddenRepoIds.includes(childTwo.id),
      'child-two repo restored'
    )
    await showSidebarFilters(page)
    await page.click('[data-testid="site-filter-all"]')
    await waitForBootstrap(page, (b) => b.preferences.siteFilterMode === 'all', 'all filter again')
    await page.click(`[data-testid="repo-hide-${childTwo.id}"]`)
    boot = await waitForBootstrap(
      page,
      (b) => b.preferences.hiddenRepoIds.includes(childTwo.id),
      'child-two repo hidden again'
    )

    // Appearance: light + violet, persisted across restart.
    await page.click('[data-testid="appearance-button"]')
    await page.waitForSelector('[data-testid="settings-center"]')
    await page.click('[data-testid="appearance-mode-light"]')
    await waitForBootstrap(page, (b) => b.preferences.appearanceMode === 'light', 'light mode saved')
    await page.click('[data-testid="accent-theme-violet"]')
    boot = await waitForBootstrap(page, (b) => b.preferences.accentTheme === 'violet', 'violet accent saved')
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.theme === 'light' &&
        document.documentElement.dataset.accent === 'violet',
      { timeout: 8_000 }
    )
    await page.click('[data-testid="settings-close"]')
    await page.waitForSelector('[data-testid="settings-center"]', { state: 'detached', timeout: 10_000 })
    const theme = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      accent: document.documentElement.dataset.accent,
      bodyBg: getComputedStyle(document.body).backgroundColor
    }))
    assert(theme.theme === 'light' && theme.accent === 'violet', `theme dataset mismatch: ${JSON.stringify(theme)}`)
    await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(244, 245, 247)')

    const savedSelected = boot.selectedSiteId
    assert(savedSelected === childOneA.id, 'expected child-one A selected before restart')
    const prefsBefore = boot.preferences
    evidence.steps.beforeRestart = {
      selectedSiteId: savedSelected,
      siteOrder: prefsBefore.siteOrderByRepo[childOne.id],
      hiddenSiteIds: prefsBefore.hiddenSiteIds,
      hiddenRepoIds: prefsBefore.hiddenRepoIds,
      collapsedRepoIds: prefsBefore.collapsedRepoIds,
      appearanceMode: prefsBefore.appearanceMode,
      accentTheme: prefsBefore.accentTheme,
      siteFilterMode: prefsBefore.siteFilterMode,
      childFailedError: childFailed.lastError,
      theme
    }

    firstLogs = first.logs.slice(-30)
    await first.app.close()
    first = null

    // State file must exist and contain no tokens/cookies from fixtures.
    const stateFile = path.join(stateDir, 'desktop-state.json')
    const persisted = JSON.parse(await fs.readFile(stateFile, 'utf8'))
    assert(persisted.preferences.appearanceMode === 'light', 'state file should persist appearance')
    assert(!JSON.stringify(persisted).includes('Cookie'), 'state file should not contain cookies')

    // Simulate outage + deleted local source, then restart.
    fixture.state.singleFail = true
    fixture.state.childOneFail = true
    await fs.unlink(localPath)

    second = await launchApp(stateDir, { MACBOX_DISABLE_AUTO_DEFAULTS: '1' })
    const page2 = second.page
    boot = await waitForBootstrap(
      page2,
      (b) => b.configs.some((config) => config.name === '单文件远程配置') && b.configs.length >= 6,
      'auto-loaded configs after restart'
    )
    const root2 = configByName(boot, '多仓总入口')
    const childOne2 = configByName(boot, '多仓子站一')
    const childTwo2 = configByName(boot, '多仓子站二')
    const local2 = configByName(boot, '本地单文件配置')
    assert(boot.preferences.appearanceMode === 'light' && boot.preferences.accentTheme === 'violet', 'theme prefs not restored')
    assert(boot.preferences.siteFilterMode === 'all', 'filter mode not restored')
    assert(boot.preferences.hiddenRepoIds.includes(childTwo2.id), 'hidden repo not restored')
    assert(boot.preferences.hiddenSiteIds.includes(localBad.id), 'hidden site not restored')
    assert(boot.preferences.collapsedRepoIds.includes(childOne2.id), 'collapsed repo not restored')
    assert((boot.preferences.siteOrderByRepo[childOne2.id] ?? [])[0] === childOneB.id, 'manual order not restored')
    assert(boot.selectedSiteId === savedSelected, 'selected site not restored')
    assert(siteByName(boot, '本地 CMS 站点'), 'cached local site should load offline')
    assert(boot.configs.filter((config) => config.parentId === root2.id).length === 3, 'multi-repo children not restored')
    await page2.waitForFunction(
      () =>
        document.documentElement.dataset.theme === 'light' &&
        document.documentElement.dataset.accent === 'violet',
      { timeout: 8_000 }
    )
    const theme2 = await page2.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      accent: document.documentElement.dataset.accent
    }))
    assert(theme2.theme === 'light' && theme2.accent === 'violet', 'theme dataset not applied after restart')
    // Hidden repo/site/collapsed state reflected in UI.
    assert((await page2.locator(`[data-testid="repo-group-${childTwo2.id}"]`).count()) === 0, 'hidden repo should not render in all view')
    assert((await page2.locator('[data-testid="site-local_bad"]').count()) === 0, 'hidden site should not render in all view')
    await page2.waitForFunction(
      (id) =>
        document.querySelector(`[data-testid="repo-collapse-${id}"]`)?.getAttribute('aria-expanded') === 'false',
      childOne2.id
    )

    evidence.steps.afterRestart = {
      configCount: boot.configs.length,
      siteCount: boot.sites.length,
      selectedSiteId: boot.selectedSiteId,
      prefs: boot.preferences,
      theme: theme2,
      localCachedSites: local2.siteCount
    }

    // Refresh all during outage: errors recorded, cached sites preserved.
    await page2.click('[data-testid="open-config"]')
    await page2.waitForSelector('[data-testid="settings-center"]')
    const singleId = configByName(boot, '单文件远程配置').id
    const localId = local2.id
    await page2.click('[data-testid="refresh-configs"]')
    boot = await waitForBootstrap(
      page2,
      (b) => {
        const single = b.configs.find((config) => config.id === singleId)
        const local = b.configs.find((config) => config.id === localId)
        const c1 = b.configs.find((config) => config.id === childOne2.id)
        return Boolean(single?.lastError && local?.lastError && c1?.lastError)
      },
      'refresh failures recorded'
    )
    const singleAfterFail = boot.configs.find((config) => config.id === singleId)
    const localAfterFail = boot.configs.find((config) => config.id === localId)
    const childOneAfterFail = boot.configs.find((config) => config.id === childOne2.id)
    assert(singleAfterFail.siteCount === 2 && singleAfterFail.supportedCount === 1, 'remote cached sites lost on failure')
    assert(localAfterFail.siteCount === 2 && localAfterFail.supportedCount === 1, 'local cached sites lost on failure')
    assert(childOneAfterFail.siteCount === 2 && childOneAfterFail.supportedCount === 2, 'multi-repo child cache lost on failure')
    assert(singleAfterFail.lastError.includes('500'), 'remote error detail missing')
    assert(localAfterFail.lastError.includes('本地配置文件不存在'), 'local missing error detail missing')
    assert(
      childOneAfterFail.lastError.includes('503'),
      `multi-repo child failure not preserved: ${childOneAfterFail.lastError}`
    )
    evidence.steps.refreshFailure = {
      singleLastError: singleAfterFail.lastError,
      localLastError: localAfterFail.lastError,
      childOneLastError: childOneAfterFail.lastError,
      singleSitesKept: singleAfterFail.siteCount,
      localSitesKept: localAfterFail.siteCount,
      childOneSitesKept: childOneAfterFail.siteCount
    }

    // Repair sources and refresh again: errors clear and caches refresh normally.
    fixture.state.singleFail = false
    fixture.state.childOneFail = false
    await fs.writeFile(localPath, localContent, 'utf8')
    await page2.click('[data-testid="refresh-configs"]')
    boot = await waitForBootstrap(
      page2,
      (b) => {
        const single = b.configs.find((config) => config.id === singleId)
        const local = b.configs.find((config) => config.id === localId)
        const c1 = b.configs.find((config) => config.id === childOne2.id)
        return Boolean(single && local && c1 && !single.lastError && !local.lastError && !c1.lastError)
      },
      'refresh recovery clears errors'
    )
    const childFailedRecovered = boot.configs.find((config) => config.name === '多仓失败子站')
    assert(childFailedRecovered.lastError && childFailedRecovered.lastError.includes('404'), 'permanently failed child should still report 404')
    evidence.steps.refreshRecovery = {
      singleLastError: boot.configs.find((config) => config.id === singleId).lastError ?? null,
      localLastError: boot.configs.find((config) => config.id === localId).lastError ?? null,
      childOneLastError: boot.configs.find((config) => config.id === childOne2.id).lastError ?? null,
      permanentChildError: childFailedRecovered.lastError
    }
    await page2.click('[data-testid="settings-close"]')

    // Restore hidden repo from UI after restart.
    await showSidebarFilters(page2)
    await page2.click('[data-testid="site-filter-hidden"]')
    await waitForBootstrap(page2, (b) => b.preferences.siteFilterMode === 'hidden', 'hidden filter after restart')
    await page2.click(`[data-testid="repo-restore-${childTwo2.id}"]`)
    boot = await waitForBootstrap(
      page2,
      (b) => !b.preferences.hiddenRepoIds.includes(childTwo2.id),
      'hidden repo restored after restart'
    )
    evidence.steps.repoRestoreAfterRestart = boot.preferences.hiddenRepoIds

    secondLogs = second.logs.slice(-30)
    await second.app.close()
    second = null

    // Corrupt state recovery: invalid JSON must back up, warn and launch with defaults disabled.
    const corruptDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-phase3-corrupt-'))
    await fs.writeFile(path.join(corruptDir, 'desktop-state.json'), '{ not valid json', 'utf8')
    corrupt = await launchApp(corruptDir, { MACBOX_DISABLE_AUTO_DEFAULTS: '1' })
    const warnText = await corrupt.page.locator('[data-testid="state-warning"]').innerText({ timeout: 10_000 })
    assert(warnText.includes('状态文件损坏'), 'corrupt state warning missing')
    const corruptFiles = await fs.readdir(corruptDir)
    assert(corruptFiles.some((name) => name.startsWith('desktop-state.json.corrupt-')), 'corrupt state backup missing')
    const resetState = JSON.parse(await fs.readFile(path.join(corruptDir, 'desktop-state.json'), 'utf8'))
    assert(resetState.version === 1 && Array.isArray(resetState.configs), 'state should be rewritten after recovery')
    evidence.steps.corruptRecovery = {
      warning: warnText,
      backupFiles: corruptFiles.filter((name) => name.startsWith('desktop-state.json.corrupt-')),
      configsAfterReset: resetState.configs.length
    }

    // 0-compatible warning + automatic fallback to showing unsupported sites.
    await corrupt.page.click('[data-testid="open-config"]')
    await corrupt.page.waitForSelector('[data-testid="settings-center"]')
    await corrupt.page.fill('[data-testid="config-url-input"]', `${fixture.base}/unsupported-only.json`)
    await corrupt.page.click('[data-testid="config-add-remote"]')
    boot = await waitForBootstrap(
      corrupt.page,
      (b) => b.sites.some((site) => site.name === '仅不支持站点'),
      'unsupported-only config added'
    )
    assert(!boot.selectedSiteId, '0-compatible config must not auto-select an unsupported site')
    assert(boot.preferences.siteFilterMode === 'available', 'requested filter should remain available')
    await corrupt.page.click('[data-testid="settings-close"]')
    await corrupt.page.waitForSelector('[data-testid="zero-compatible-warning"]')
    await corrupt.page.waitForSelector('[data-testid="site-filter-fallback-hint"]')
    const zeroView = await corrupt.page.evaluate(() => ({
      warning: document.querySelector('[data-testid="zero-compatible-warning"]')?.textContent?.trim(),
      fallbackHint: document.querySelector('[data-testid="site-filter-fallback-hint"]')?.textContent?.trim(),
      siteItems: Array.from(document.querySelectorAll('.site-item .site-name')).map((node) => node.textContent?.trim()),
      allChipActive: document.querySelector('[data-testid="site-filter-all"]')?.classList.contains('active') ?? false,
      noSelectionVisible: Boolean(document.querySelector('[data-testid="no-selection-state"]'))
    }))
    assert(zeroView.siteItems.includes('仅不支持站点'), 'fallback should display unsupported site')
    assert(zeroView.allChipActive, 'effective filter fallback should highlight all chip')
    assert(zeroView.noSelectionVisible, 'no-selection warning should be visible')
    evidence.steps.zeroCompatible = zeroView

    corruptLogs = corrupt.logs.slice(-30)
    await corrupt.app.close()
    corrupt = null

    evidence.passed = true
    evidence.logs = { first: firstLogs, second: secondLogs, corrupt: corruptLogs }
    evidence.fixtureRequests = fixture.state.requests.length
    await fs.writeFile(path.join(artifactsDir, 'phase3-config-smoke.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.log('[verify-phase3] PASSED')
    console.log(JSON.stringify(evidence, null, 2))
  } catch (error) {
    evidence.passed = false
    evidence.error = error?.stack || String(error)
    evidence.logs = { first: firstLogs, second: secondLogs, corrupt: corruptLogs }
    await fs.writeFile(path.join(artifactsDir, 'phase3-config-smoke-failure.json'), JSON.stringify(evidence, null, 2), 'utf8')
    console.error(`[verify-phase3] FAILED: ${error?.message || String(error)}`)
    if (first) await first.app.close().catch(() => undefined)
    if (second) await second.app.close().catch(() => undefined)
    if (corrupt) await corrupt.app.close().catch(() => undefined)
    process.exitCode = 1
  } finally {
    await new Promise((resolve) => fixture.server.close(resolve))
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
