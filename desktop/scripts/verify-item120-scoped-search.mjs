#!/usr/bin/env node
/**
 * Item 120 real-Electron smoke: one configuration URL is one warehouse and
 * TVBox sites[] entries are sources. Verifies the source switcher immediately
 * left of the search field, follow-one/follow-all, custom one/multiple/empty
 * scopes, select-all, restore-follow, restart restoration, warehouse switching
 * and main-process rejection of cross-warehouse targets. Local fixtures only;
 * screenshots use dark theme.
 */
import { _electron as electron } from 'playwright-core'
import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as http from 'node:http'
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

async function startConfigServer(mockBase) {
  const original = await (await fetch(`${mockBase}/config/tvbox.json`)).json()
  const main = original.sites.find((site) => site.key === 'mock_cms')
  const brokenHttp = original.sites.find((site) => site.key === 'broken_http')
  const brokenFormat = original.sites.find((site) => site.key === 'broken_format')
  assert(main && brokenHttp && brokenFormat, 'required mock sources are missing')
  const primary = {
    ...original,
    name: 'Item120 主仓',
    sites: [
      main,
      { ...main, key: 'mock_cms_second', name: '本地测试第二源' },
      brokenHttp,
      brokenFormat
    ]
  }
  const other = {
    ...original,
    name: 'Item120 其他仓',
    sites: [{ ...main, key: 'mock_cms_other', name: '其他仓测试源' }]
  }
  const server = http.createServer((request, response) => {
    const body = request.url === '/config/other.json' ? other : primary
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(body))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  assert(address && typeof address === 'object', 'config server did not bind')
  return { server, base: `http://127.0.0.1:${address.port}` }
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

async function search(page, keyword = '星海航线') {
  await page.getByTestId('search-input').fill(keyword)
  await page.getByTestId('search-input').press('Enter')
  await page.locator('.section-title').filter({ hasText: `搜索 “${keyword}”` }).waitFor({ state: 'visible', timeout: 20_000 })
  await page.locator('[data-testid="video-card"] .video-card-origin').first().waitFor({ state: 'visible', timeout: 20_000 })
  await page.waitForFunction(() => !document.querySelector('.loading-inline'), null, { timeout: 20_000 })
}

async function scopedCards(page) {
  return page.locator('[data-testid="video-card"]').evaluateAll((cards) =>
    cards.map((card) => ({
      repositoryId: card.getAttribute('data-repository-id'),
      title: card.querySelector('.video-card-title')?.textContent || '',
      origin: card.querySelector('.video-card-origin')?.textContent || ''
    }))
  )
}

async function waitForSourceCards(page, ids) {
  await page.waitForFunction((expectedIds) => {
    const actual = [...document.querySelectorAll('[data-testid="video-card"]')]
      .map((card) => card.getAttribute('data-repository-id'))
    return actual.length === expectedIds.length && expectedIds.every((id) => actual.includes(id))
  }, ids, { timeout: 20_000 })
  await page.waitForFunction(() => !document.querySelector('.loading-inline'), null, { timeout: 20_000 })
}

async function setScope(page, sourceIds) {
  await page.getByTestId('search-scope').click()
  await page.getByTestId('search-scope-popover').waitFor({ state: 'visible' })
  const checkedIds = await page.locator('[data-testid="search-scope-option"]').evaluateAll((rows) =>
    rows.filter((row) => row.querySelector('input')?.checked)
      .map((row) => row.getAttribute('data-source-id') || '')
  )
  const change = async (id, checked) => {
    const input = page.locator(`[data-testid="search-scope-option"][data-source-id=${JSON.stringify(id)}]`).locator('input')
    if ((await input.isChecked()) !== checked) await input.click()
    await page.waitForFunction(({ sourceId, expected }) => {
      const row = [...document.querySelectorAll('[data-testid="search-scope-option"]')]
        .find((item) => item.getAttribute('data-source-id') === sourceId)
      return row?.querySelector('input')?.checked === expected
    }, { sourceId: id, expected: checked })
  }
  for (const id of checkedIds) {
    if (!sourceIds.includes(id)) await change(id, false)
  }
  for (const id of sourceIds) {
    if (!checkedIds.includes(id)) await change(id, true)
  }
  await page.getByTestId('search-scope').click()
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-item120-'))
  const stateDir = path.join(tmpDir, 'state')
  await fs.mkdir(stateDir, { recursive: true })
  const evidence = { generatedAt: new Date().toISOString(), steps: {} }
  const logs = []
  let mock
  let configs
  let running
  try {
    mock = await startMockServer(tmpDir)
    configs = await startConfigServer(mock.base)
    running = await launchApp(stateDir, logs)
    let { page } = running

    await page.evaluate(async (base) => {
      await window.macbox.addRemoteConfig(`${base}/config/primary.json`, '主仓别名')
      await window.macbox.addRemoteConfig(`${base}/config/other.json`, '其他仓别名')
      await window.macbox.updatePreferences({ appearanceMode: 'dark' })
    }, configs.base)
    await page.reload()
    await page.waitForSelector('[data-testid="site-mock_cms"]', { timeout: 15_000 })
    await page.click('[data-testid="site-mock_cms"]')

    const initial = await page.evaluate(async () => {
      const bootstrap = await window.macbox.bootstrap()
      const selected = bootstrap.sites.find((site) => site.id === bootstrap.selectedSiteId)
      return {
        mainId: bootstrap.sites.find((site) => site.key === 'mock_cms')?.id,
        secondId: bootstrap.sites.find((site) => site.key === 'mock_cms_second')?.id,
        otherId: bootstrap.sites.find((site) => site.key === 'mock_cms_other')?.id,
        selectedName: selected?.name
      }
    })
    const { mainId, secondId, otherId, selectedName } = initial
    assert(mainId && secondId && otherId && selectedName, 'could not identify fixture source IDs and selected name')
    const initialScope = await page.getByTestId('search-scope').textContent()
    assert(initialScope?.includes('跟随'), `default scope does not follow the selected source: ${initialScope}`)
    const pickerBeforeInput = await page.evaluate(() => {
      const picker = document.querySelector('[data-testid="search-source-picker"]')
      const input = document.querySelector('[data-testid="search-input"]')
      return Boolean(picker && input && picker.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING)
    })
    assert(pickerBeforeInput, 'source switcher is not positioned before the search input')
    assert(await page.locator('.topbar-heading').count() === 0, 'duplicate non-clickable source heading is still rendered')
    assert((await page.getByTestId('search-source-picker').textContent())?.includes(selectedName), 'search-left source switcher shows the wrong source')
    await search(page)
    await waitForSourceCards(page, [mainId])
    let cards = await scopedCards(page)
    assert(cards.length === 1 && cards[0].repositoryId === mainId, 'single-source follow returned the wrong results')
    evidence.steps.followSingleSource = { selectedName, cards }

    await page.getByTestId('search-source-picker').click()
    await page.getByTestId('search-source-menu').waitFor({ state: 'visible' })
    const switcherText = await page.getByTestId('search-source-menu').textContent()
    assert(switcherText?.includes('全部源') && switcherText.includes('本地测试第二源'), 'search-left switcher is missing all or single-source choices')
    assert(!switcherText?.includes(mainId) && !switcherText?.includes(secondId), 'internal source IDs leaked into search-left switcher')
    await page.screenshot({ path: path.join(artifactsDir, 'item120-search-source-switcher.png') })
    await page.getByTestId('search-source-all').click()
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="search-source-picker"]')?.textContent?.includes('全部源') &&
      document.querySelector('[data-testid="search-scope"]')?.textContent?.includes('全部源')
    )
    await waitForSourceCards(page, [mainId, secondId])
    cards = await scopedCards(page)
    assert(cards.length === 2, `all-source selection should return two sources, got ${cards.length}`)
    assert(new Set(cards.map((card) => card.repositoryId)).size === 2, 'same video ID collided across sources')
    assert(cards.every((card) => card.title === '星海航线' && card.origin.includes('主仓别名')), 'warehouse alias/result labels are wrong')
    assert(cards.every((card) => !card.origin.includes('其他仓别名')), 'all-source search crossed into another warehouse')
    const partial = await page.getByTestId('search-partial-warning').textContent()
    assert(partial?.includes('2 / 4 个源搜索失败'), `wrong partial failure notice: ${partial}`)
    evidence.steps.followAllSources = { cards, partial }

    await page.getByTestId('search-scope').click()
    const popoverText = await page.getByTestId('search-scope-popover').textContent()
    assert(popoverText?.includes('本地测试第二源'), 'friendly source name is missing from scope popover')
    assert(!popoverText?.includes(mainId) && !popoverText?.includes(secondId), 'internal source IDs leaked into scope popover')
    await page.screenshot({ path: path.join(artifactsDir, 'item120-source-picker.png') })
    await page.getByTestId('search-scope').click()

    const crossWarehouseError = await page.evaluate(async (sourceId) => {
      try {
        await window.macbox.cmsSearchScoped({ sourceIds: [sourceId], keyword: '跨仓请求必须拒绝', page: 1 })
        return ''
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }, otherId)
    assert(crossWarehouseError.includes('当前配置'), `cross-warehouse request was not rejected: ${crossWarehouseError}`)
    evidence.steps.crossWarehouseRejected = crossWarehouseError

    // Source IDs contain quotes, so they cannot be put inside a CSS selector; pick the card by its source name.
    await page.locator('[data-testid="video-card"]').filter({ hasText: '本地测试第二源' }).first().click()
    await page.waitForSelector('[data-testid="detail-view"]', { timeout: 15_000 })
    const detailText = await page.getByTestId('detail-view').textContent()
    assert(detailText?.includes('本地测试第二源'), 'same-warehouse detail opened the wrong source')
    assert(detailText?.includes('星海航线'), 'same-warehouse detail opened the wrong video')
    evidence.steps.sameWarehouseDetail = '本地测试第二源 / 星海航线'
    await page.getByTestId('detail-back').click()

    await setScope(page, [mainId])
    await waitForSourceCards(page, [mainId])
    cards = await scopedCards(page)
    assert(cards.length === 1 && cards[0].repositoryId === mainId, 'single-source selection returned the wrong results')
    assert((await page.getByTestId('search-scope').textContent())?.includes('1 个源'), 'single-source scope label is wrong')
    await readStateWhen(stateDir, (state) =>
      state.preferences?.searchSourceIds?.length === 1 && state.preferences.searchSourceIds[0] === mainId
    )
    evidence.steps.singleSource = { cards, sourceIds: [mainId] }

    await running.app.close()
    running = await launchApp(stateDir, logs)
    page = running.page
    await page.waitForSelector('[data-testid="site-mock_cms"]', { timeout: 15_000 })
    assert((await page.getByTestId('search-scope').textContent())?.includes('1 个源'), 'custom source scope was not restored')
    await page.getByTestId('search-input').focus()
    await page.getByTestId('search-history').waitFor({ state: 'visible' })
    await page.locator('.history-main').filter({ hasText: '星海航线' }).click()
    await waitForSourceCards(page, [mainId])
    evidence.steps.afterRestart = { scope: '1 个源', cards: await scopedCards(page) }

    await setScope(page, [mainId, secondId])
    await waitForSourceCards(page, [mainId, secondId])
    cards = await scopedCards(page)
    assert(cards.every((card) => card.origin.includes('主仓别名') && !card.origin.includes('其他仓别名')), 'multi-source search crossed warehouses')
    evidence.steps.multipleSources = { cards, sourceIds: [mainId, secondId] }

    await page.getByTestId('search-scope').click()
    await page.getByTestId('search-scope-none').click()
    await readStateWhen(stateDir, (state) =>
      state.preferences?.searchScopeMode === 'custom' && state.preferences.searchSourceIds.length === 0
    )
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="search-input"]')?.disabled &&
      document.querySelector('[data-testid="search-button"]')?.disabled &&
      document.querySelector('[data-testid="search-scope"]')?.textContent?.includes('未选择')
    )
    assert(await page.getByTestId('search-input').isDisabled(), 'empty scope did not disable search input')
    assert(await page.getByTestId('search-button').isDisabled(), 'empty scope did not disable search button')
    assert((await page.getByTestId('search-scope').textContent())?.includes('未选择'), 'empty scope label is wrong')
    await page.screenshot({ path: path.join(artifactsDir, 'item120-source-picker-empty.png') })
    await page.getByTestId('search-scope-all').click()
    await page.getByTestId('search-scope').click()
    await waitForSourceCards(page, [mainId, secondId])
    await readStateWhen(stateDir, (state) =>
      state.preferences?.searchScopeMode === 'custom' && state.preferences.searchSourceIds.length === 4
    )
    evidence.steps.selectNoneAndAll = { emptyDisabled: true, selectedAllCount: 4 }

    await page.getByTestId('search-source-picker').click()
    await page.locator(`[data-testid="search-source-option"][data-source-id=${JSON.stringify(secondId)}]`).click()
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="search-source-picker"]')?.textContent?.includes('本地测试第二源') &&
      document.querySelector('[data-testid="search-scope"]')?.textContent?.includes('4 个源')
    )
    assert((await page.getByTestId('search-scope').textContent())?.includes('4 个源'), 'search-left source switch overwrote custom scope')
    await page.getByTestId('search-scope').click()
    await page.getByTestId('search-scope-follow').click()
    await page.getByTestId('search-scope').click()
    await search(page)
    await waitForSourceCards(page, [secondId])
    assert((await page.getByTestId('search-scope').textContent())?.includes('跟随'), 'restore-follow did not use the selected source')
    evidence.steps.restoreFollow = { selectedName: '本地测试第二源', cards: await scopedCards(page) }

    await setScope(page, [mainId, secondId])
    await waitForSourceCards(page, [mainId, secondId])
    await page.screenshot({ path: path.join(artifactsDir, 'item120-single-warehouse.png') })

    await page.click('[data-testid="site-mock_cms_other"]')
    const switched = await readStateWhen(stateDir, (state) =>
      state.selectedSiteId === otherId &&
      state.preferences?.searchScopeMode === 'follow' &&
      state.preferences.searchSourceIds.length === 0
    )
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="search-scope"]')?.textContent?.includes('跟随') &&
      document.querySelector('[data-testid="search-input"]')?.value === ''
    )
    await search(page)
    await waitForSourceCards(page, [otherId]).catch(async (error) => {
      evidence.steps.switchFailureDebug = {
        cards: await scopedCards(page),
        listError: await page.getByTestId('list-error').allTextContents(),
        searchInput: await page.getByTestId('search-input').inputValue(),
        scope: await page.getByTestId('search-scope').textContent()
      }
      throw error
    })
    cards = await scopedCards(page)
    assert(cards.length === 1 && cards.every((card) => card.origin.includes('其他仓别名')), 'warehouse switch returned stale warehouse results')
    assert((await page.getByTestId('search-scope').textContent())?.includes('跟随'), 'warehouse switch did not restore follow-selection')
    evidence.steps.afterWarehouseSwitch = {
      selectedSiteId: switched.selectedSiteId,
      searchSourceIds: switched.preferences.searchSourceIds,
      cards
    }

    const staleSelectionError = await page.evaluate(async (sourceId) => {
      try {
        await window.macbox.cmsSearchScoped({ sourceIds: [sourceId], keyword: '旧仓选择必须拒绝', page: 1 })
        return ''
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }, mainId)
    assert(staleSelectionError.includes('当前配置'), `stale warehouse selection was not rejected: ${staleSelectionError}`)
    evidence.steps.staleSelectionRejected = staleSelectionError

    const pageErrors = logs.filter((line) => line.startsWith('[pageerror]'))
    assert(pageErrors.length === 0, `page errors: ${pageErrors.join('\n')}`)
    evidence.logs = logs
    evidence.passed = true
    await fs.writeFile(path.join(artifactsDir, 'item120-scoped-search-smoke.json'), JSON.stringify(evidence, null, 2))
    console.log('[verify-item120] PASSED')
    console.log(JSON.stringify({
      followSingleSource: evidence.steps.followSingleSource,
      followAllSources: evidence.steps.followAllSources,
      selectNoneAndAll: evidence.steps.selectNoneAndAll,
      restoreFollow: evidence.steps.restoreFollow,
      singleSource: evidence.steps.singleSource,
      multipleSources: evidence.steps.multipleSources,
      afterWarehouseSwitch: evidence.steps.afterWarehouseSwitch,
      crossWarehouseRejected: evidence.steps.crossWarehouseRejected
    }, null, 2))
  } catch (error) {
    evidence.passed = false
    evidence.error = error?.stack || String(error)
    if (running) {
      evidence.debug = await running.page.evaluate(async () => ({
        bootstrap: await window.macbox.bootstrap(),
        scope: document.querySelector('[data-testid="search-scope"]')?.textContent,
        sourcePicker: document.querySelector('[data-testid="search-source-picker"]')?.textContent
      })).catch((debugError) => ({ error: String(debugError) }))
      await running.page.screenshot({ path: path.join(artifactsDir, 'item120-source-picker-failure.png') }).catch(() => undefined)
    }
    evidence.logs = logs
    await fs.writeFile(path.join(artifactsDir, 'item120-scoped-search-smoke-failure.json'), JSON.stringify(evidence, null, 2))
    console.error(`[verify-item120] FAILED: ${error?.message || String(error)}`)
    process.exitCode = 1
  } finally {
    if (running) await running.app.close().catch(() => undefined)
    if (configs) await new Promise((resolve) => configs.server.close(resolve))
    if (mock) mock.processHandle.kill('SIGTERM')
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
