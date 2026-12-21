#!/usr/bin/env node
/**
 * Item 109 focused real-Electron flow: default current-source aggregation,
 * duplicate video IDs across repositories, partial failures, cross-repository
 * detail, explicit all-source scope and restart persistence. Local fixtures only.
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
  assert(main && brokenHttp && brokenFormat, 'required mock repositories are missing')
  const primary = {
    ...original,
    name: 'Item109 主源',
    sites: [
      main,
      { ...main, key: 'mock_cms_second', name: '本地测试第二仓' },
      brokenHttp,
      brokenFormat
    ]
  }
  const other = {
    ...original,
    name: 'Item109 其他源',
    sites: [{ ...main, key: 'mock_cms_other', name: '其他源测试仓' }]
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
      state = JSON.parse(await fs.readFile(path.join(stateDir, 'state.json'), 'utf8'))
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
  await page.locator('[data-testid="video-card"]').first().waitFor({ state: 'visible', timeout: 20_000 })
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

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-item109-'))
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
    evidence.mockServer = mock.base
    running = await launchApp(stateDir, logs)
    let { page } = running

    await page.evaluate(async (base) => {
      await window.macbox.addRemoteConfig(`${base}/config/primary.json`, '主源别名')
      await window.macbox.addRemoteConfig(`${base}/config/other.json`, '其他源别名')
    }, configs.base)
    await page.reload()
    await page.waitForSelector('[data-testid="site-mock_cms"]', { timeout: 15_000 })
    await page.click('[data-testid="site-mock_cms"]')

    assert((await page.getByTestId('search-scope').textContent())?.includes('当前源'), 'default scope is not current source')
    await search(page)
    let cards = await scopedCards(page)
    assert(cards.length === 2, `current source should return two repositories, got ${cards.length}`)
    assert(new Set(cards.map((card) => card.repositoryId)).size === 2, 'same video ID collided across repositories')
    assert(cards.every((card) => card.title === '星海航线' && card.origin.includes('主源别名')), 'source alias/result labels are wrong')
    const partial = await page.getByTestId('search-partial-warning').textContent()
    assert(partial?.includes('2 / 4 个仓搜索失败'), `wrong partial failure notice: ${partial}`)
    evidence.steps.currentSource = { cards, partial }

    const second = page.locator('[data-testid="video-card"][data-repository-id*="mock_cms_second"]')
    await second.click()
    await page.waitForSelector('[data-testid="detail-view"]', { timeout: 15_000 })
    const detailText = await page.getByTestId('detail-view').textContent()
    assert(detailText?.includes('本地测试第二仓'), 'cross-repository detail opened the wrong repository')
    assert(detailText?.includes('星海航线'), 'cross-repository detail opened the wrong video')
    evidence.steps.crossRepositoryDetail = '本地测试第二仓 / 星海航线'
    await page.getByTestId('detail-back').click()

    await page.getByTestId('search-scope').click()
    await page.getByTestId('search-scope-all').click()
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="video-card"]').length === 3, null, { timeout: 20_000 })
    await page.waitForFunction(() => !document.querySelector('.loading-inline'), null, { timeout: 20_000 })
    cards = await scopedCards(page)
    assert(cards.length === 3, `all-source search should return three repositories, got ${cards.length}`)
    assert(cards.some((card) => card.origin.includes('其他源别名')), 'second source alias did not contribute results')
    assert((await page.getByTestId('search-partial-warning').textContent())?.includes('2 / 5 个仓搜索失败'), 'wrong multi-source partial failure count')
    const saved = await readStateWhen(
      stateDir,
      (state) => state.preferences?.searchSourceIds?.length === 2 && state.searchHistory?.some((entry) => entry.keyword === '星海航线')
    )
    evidence.steps.allSources = {
      cards,
      searchSourceIds: saved.preferences.searchSourceIds,
      searchHistory: saved.searchHistory
    }
    await page.screenshot({ path: path.join(artifactsDir, 'item109-all-sources.png') })

    await running.app.close()
    running = await launchApp(stateDir, logs)
    page = running.page
    await page.waitForSelector('[data-testid="site-mock_cms"]', { timeout: 15_000 })
    assert((await page.getByTestId('search-scope').textContent())?.includes('2 个源'), 'custom source scope was not restored')
    await page.getByTestId('search-input').focus()
    await page.getByTestId('search-history').waitFor({ state: 'visible' })
    await page.locator('.history-main').filter({ hasText: '星海航线' }).click()
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="video-card"]').length === 3, null, { timeout: 20_000 })
    await page.waitForFunction(() => !document.querySelector('.loading-inline'), null, { timeout: 20_000 })
    cards = await scopedCards(page)
    assert(cards.length === 3 && cards.some((card) => card.origin.includes('其他源别名')), 'history search did not reuse restored source scope')
    evidence.steps.afterRestart = { scope: '2 个源', cards }

    const pageErrors = logs.filter((line) => line.startsWith('[pageerror]'))
    assert(pageErrors.length === 0, `page errors: ${pageErrors.join('\n')}`)
    evidence.logs = logs
    evidence.passed = true
    await fs.writeFile(path.join(artifactsDir, 'item109-scoped-search-smoke.json'), JSON.stringify(evidence, null, 2))
    console.log('[verify-item109] PASSED')
    console.log(JSON.stringify({ currentSource: evidence.steps.currentSource, afterRestart: evidence.steps.afterRestart }, null, 2))
  } catch (error) {
    evidence.passed = false
    evidence.error = error?.stack || String(error)
    evidence.logs = logs
    await fs.writeFile(path.join(artifactsDir, 'item109-scoped-search-smoke-failure.json'), JSON.stringify(evidence, null, 2))
    console.error(`[verify-item109] FAILED: ${error?.message || String(error)}`)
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
