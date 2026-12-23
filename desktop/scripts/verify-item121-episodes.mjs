#!/usr/bin/env node
/** Item 121: one real-Electron smoke for compact, paginated episode grids. */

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
  processHandle.stderr.on('data', (data) => { output += String(data) })
  try {
    const port = await waitForFile(portFile)
    return { processHandle, base: `http://127.0.0.1:${port}`, getOutput: () => output }
  } catch (error) {
    processHandle.kill('SIGTERM')
    throw new Error(`${error.message}; server output: ${output}`)
  }
}

async function assertPage(page, pageIndex, buttonTestId, expectedCount = 50) {
  try {
    await page.waitForFunction(
      ({ pageIndex, buttonTestId, expectedCount }) => {
        const activeTab = document.querySelector('[data-testid="episode-page-tab"][aria-pressed="true"]')
        return activeTab?.getAttribute('data-page-index') === String(pageIndex) &&
          document.querySelectorAll(`[data-testid="${buttonTestId}"]`).length === expectedCount
      },
      { pageIndex, buttonTestId, expectedCount },
      { timeout: 10_000 }
    )
  } catch (error) {
    const state = await page.evaluate((id) => ({
      tabs: [...document.querySelectorAll('[data-testid="episode-page-tab"]')].map((node) => ({
        text: node.textContent,
        page: node.getAttribute('data-page-index'),
        pressed: node.getAttribute('aria-pressed')
      })),
      count: document.querySelectorAll(`[data-testid="${id}"]`).length,
      sources: document.querySelector('[data-testid="source-tabs"]')?.textContent,
      detail: document.querySelector('[data-testid="detail-view"]')?.textContent?.slice(-500)
    }), buttonTestId)
    throw new Error(`page assertion failed: ${JSON.stringify(state)}; ${error.message}`)
  }
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-item121-'))
  const stateDir = path.join(tmpDir, 'state')
  await fs.mkdir(stateDir, { recursive: true })
  const logs = []
  const evidence = { generatedAt: new Date().toISOString(), steps: {} }
  let server
  let app
  try {
    server = await startMockServer(tmpDir)
    app = await electron.launch({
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
    await page.evaluate(async (base) => {
      await window.macbox.addRemoteConfig(`${base}/config/tvbox.json`)
    }, server.base)

    // Keep the real navigation/IPC/components and replace only this detail response
    // with a deterministic 120-episode fixture; every entry uses the local MP4.
    await app.evaluate(({ ipcMain }, mediaURL) => {
      const makeEpisodes = () => Array.from({ length: 120 }, (_, index) => ({
        id: index,
        title: `第${index + 1}集`,
        rawURL: mediaURL
      }))
      ipcMain.removeHandler('macbox:cms:detail')
      ipcMain.handle('macbox:cms:detail', () => ({
        ok: true,
        value: {
          summary: { id: '121', name: '分页选集冒烟' },
          playSources: [
            { id: 0, name: '云盘主线', episodes: makeEpisodes() },
            { id: 1, name: '备用线路', episodes: makeEpisodes() }
          ]
        }
      }))
    }, `${server.base}/media/star_route_e1.mp4`)

    await page.reload()
    await page.waitForSelector('[data-testid="site-mock_cms"]', { timeout: 15_000 })
    await page.click('[data-testid="site-mock_cms"]')
    await page.waitForSelector('[data-testid="video-card"]', { timeout: 15_000 })
    await page.locator('[data-testid="video-card"]').first().click()
    await page.waitForSelector('[data-testid="detail-view"]', { timeout: 10_000 })
    await assertPage(page, 0, 'episode-button')
    assert(await page.locator('.episode-format').count() === 0, 'per-episode format badge is still rendered')
    assert(
      (await page.locator('[data-testid="source-tabs"]').first().textContent())?.includes('云盘主线'),
      'play-source cloud information was removed'
    )
    const ranges = await page.locator('[data-testid="episode-page-tab"]').allInnerTexts()
    assert(JSON.stringify(ranges) === JSON.stringify(['1–50', '51–100', '101–120']), `wrong ranges: ${ranges}`)
    evidence.steps.detail = { ranges, count: await page.getByTestId('episode-button').count() }

    await page.locator('[data-testid="episode-page-tab"][data-page-index="1"]').click()
    await page.locator('[data-testid="episode-button"][data-episode-index="74"]').click()
    // Player episodes live in a drawer over the video that opens from the control bar.
    await page.click('[data-testid="episodes-toggle"]')
    await page.waitForSelector('[data-testid="player-view"]', { timeout: 10_000 })
    await assertPage(page, 1, 'player-episode-button')
    await page.waitForSelector('[data-testid="player-episode-button"][data-episode-index="74"].active')
    assert(await page.locator('.episode-format').count() === 0, 'player episode format badge is still rendered')

    await page.locator('[data-testid="episode-page-tab"][data-page-index="2"]').click()
    await page.locator('[data-testid="player-episode-button"][data-episode-index="100"]').click()
    // Choosing an episode closes the drawer; reopen it for the page-range check below.
    await page.click('[data-testid="episodes-toggle"]')
    await page.waitForSelector('[data-testid="player-episode-button"][data-episode-index="100"].active')
    await page.getByTestId('player-back').click()
    await page.waitForSelector('[data-testid="detail-view"]')
    await assertPage(page, 2, 'episode-button', 20)
    await page.waitForSelector('[data-testid="episode-button"][data-episode-index="100"].active')
    evidence.steps.returnedDetail = { selected: 100, pageIndex: 2 }

    await page.getByTestId('source-tab').nth(1).click()
    await assertPage(page, 0, 'episode-button')
    assert(await page.locator('[data-testid="episode-button"].active').count() === 0, 'wrong line kept current selection')
    await page.getByTestId('source-tab').nth(0).click()
    await assertPage(page, 2, 'episode-button', 20)
    await page.waitForSelector('[data-testid="episode-button"][data-episode-index="100"].active')
    evidence.steps.sourceSwitch = { resetPage: 0, restoredCurrentPage: 2 }

    const pageErrors = logs.filter((line) => line.startsWith('[pageerror]'))
    assert(pageErrors.length === 0, `page errors: ${pageErrors.join('\n')}`)
    evidence.passed = true
    evidence.logs = logs
    await fs.writeFile(path.join(artifactsDir, 'item121-episodes.json'), JSON.stringify(evidence, null, 2))
    console.log(JSON.stringify({ passed: true, steps: evidence.steps }, null, 2))
  } finally {
    if (app) await app.close()
    if (server) server.processHandle.kill('SIGTERM')
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error.stack || error)
  process.exitCode = 1
})
