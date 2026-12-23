#!/usr/bin/env node
/**
 * Real-Electron acceptance for source discovery and empty pages. Local fixtures
 * only: one imported TVBox config with six JS Spider rules, each missing or
 * failing a different list. Verifies that a failed category request keeps its
 * reason and a retry, that a source without a home list opens on its first real
 * category and keeps paging there, and that empty lists offer only real next
 * steps. The app runs on an isolated MACBOX_STATE_DIR and never touches the
 * owner's real state or the installed MacBox.app.
 */
import { _electron as electron } from 'playwright-core'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const artifactsDir = path.join(root, 'artifacts', 'source-discovery')
const debugLogs = []

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const classes = `[{ type_id: '1', type_name: '电影' }, { type_id: '2', type_name: '电视剧' }]`
// Written into the rule, where `page` is the rule's own argument.
const categoryPage = () => "return { list: [{ vod_id: 'c-' + page, vod_name: '分类影片第' + page + '页' }], page: page, pagecount: 3 }"

/** Rule name → rule script. Every rule only returns local data and makes no request. */
const rules = {
  'no-home-vod.js': `
    globalThis.spider = {
      home() { return { class: ${classes} } },
      category(id, page) { ${categoryPage()} }
    }`,
  'empty-first-category.js': `
    globalThis.spider = {
      home() { return { class: ${classes} } },
      homeVod() { return {} },
      category() { return { list: [] } },
      search(word) { return { list: [{ vod_id: 's1', vod_name: '搜索结果 ' + word }] } }
    }`,
  'search-only.js': `
    globalThis.spider = {
      home() { return { class: [] } },
      homeVod() { return {} },
      search(word) { return { list: [{ vod_id: 's2', vod_name: '仅搜索结果 ' + word }] } }
    }`,
  'empty-search.js': `
    globalThis.spider = {
      home() { return { class: [] } },
      homeVod() { return { list: [{ vod_id: 'h1', vod_name: '首页影片' }] } },
      search() { return {} }
    }`,
  'home-fails.js': `
    globalThis.spider = {
      home() { throw new Error('分类接口 503') },
      homeVod() { return { list: [{ vod_id: 'h2', vod_name: '有首页影片' }] } }
    }`,
  'home-list-fails.js': `
    globalThis.spider = {
      home() { return { class: ${classes} } },
      homeVod() { throw new Error('首页接口超时') }
    }`
}

const sites = [
  ['no_home_vod', '无首页源', 'no-home-vod.js'],
  ['empty_first_category', '首分类为空源', 'empty-first-category.js'],
  ['search_only', '仅可搜索源', 'search-only.js'],
  ['empty_search', '搜索为空源', 'empty-search.js'],
  ['home_fails', '分类失败源', 'home-fails.js'],
  ['home_list_fails', '首页失败源', 'home-list-fails.js']
]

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

async function waitUntil(page, predicate, message, timeout = 20_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate().catch(() => false)) return
    await page.waitForTimeout(100)
  }
  throw new Error(`timed out: ${message}`)
}

const cardNames = (page) => page.getByTestId('video-card').locator('.video-card-title').allTextContents()
/** True once the browse area stops showing its loading indicator. */
const settled = async (page) => (await page.getByTestId('browse-view').locator('.loading-inline').count()) === 0

async function openSource(page, key) {
  await page.getByTestId(`site-${key}`).click()
  const banner = page.getByTestId('spider-enable-banner')
  await banner.waitFor({ state: 'visible', timeout: 15_000 })
  await page.getByTestId('spider-enable').click()
  await banner.waitFor({ state: 'hidden', timeout: 15_000 })
}

async function main() {
  await fs.mkdir(artifactsDir, { recursive: true })
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-source-discovery-'))
  const stateDir = path.join(tmpDir, 'state')
  await fs.mkdir(stateDir, { recursive: true })
  for (const [file, code] of Object.entries(rules)) await fs.writeFile(path.join(tmpDir, file), code)
  const configPath = path.join(tmpDir, 'discovery.json')
  await fs.writeFile(configPath, JSON.stringify({
    sites: sites.map(([key, name, file]) => ({ key, name, type: 3, api: `./${file}`, searchable: true }))
  }))
  const evidence = { generatedAt: new Date().toISOString(), steps: {} }
  const logs = debugLogs
  let running
  try {
    running = await launchApp(stateDir, logs)
    const { page, app } = running
    await page.evaluate(() => window.macbox.updatePreferences({ appearanceMode: 'dark' }))
    await page.reload()
    await page.getByTestId('open-settings').click()
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
    }, configPath)
    await page.getByTestId('import-local-config').click()
    await page.getByTestId(`site-${sites[0][0]}`).waitFor({ state: 'visible', timeout: 15_000 })
    await page.getByTestId('settings-close').click()

    // 1) No homeVod(): the source opens on its first real category and pages inside it.
    await openSource(page, 'no_home_vod')
    const fallback = page.getByTestId('home-list-unavailable')
    await fallback.waitFor({ state: 'visible' })
    await waitUntil(page, async () => (await cardNames(page)).length > 0, 'first category cards')
    assert((await fallback.textContent()).includes('该源没有首页列表，以下为分类「电影」的内容'), 'fallback banner does not name the category')
    assert(await page.getByTestId('category-all').count() === 0, '"全部" is still offered for a source without a home list')
    assert((await page.getByTestId('category-1').getAttribute('class')).includes('active'), 'first category is not selected')
    assert((await page.locator('.section-title').textContent()).includes('电影'), 'title does not name the category')
    assert(!(await page.getByTestId('browse-view').textContent()).includes('推荐'), 'category content is presented as recommendations')
    assert(await page.getByTestId('browse-empty').count() === 0, 'page with content shows an empty state')
    const firstPage = await cardNames(page)
    await page.screenshot({ path: path.join(artifactsDir, '1-no-home-vod.png') })
    await page.locator('.pagination button').filter({ hasText: '下一页' }).click()
    await waitUntil(page, async () => settled(page) && (await page.getByTestId('browse-view').locator('.section-meta').first().textContent()).includes('第 2 / 3 页'), 'second category page')
    const secondPage = await cardNames(page)
    assert(JSON.stringify(secondPage) !== JSON.stringify(firstPage) && secondPage[0].includes('第2页'), `paging left the category: ${secondPage}`)
    evidence.steps.noHomeVod = { banner: await fallback.textContent(), firstPage, secondPage }

    // 2) Home empty and first category empty too: the page stays on that category and says so.
    await openSource(page, 'empty_first_category')
    const categoryEmpty = page.getByTestId('browse-empty')
    await categoryEmpty.waitFor({ state: 'visible' })
    assert((await categoryEmpty.textContent()).includes('分类「电影」暂无内容'), 'empty category is not named')
    assert(await page.getByTestId('empty-show-latest').count() === 0, 'latest list is offered although the home list is empty')
    assert((await cardNames(page)).length === 0, 'empty category shows cards')
    const searchEntry = page.getByTestId('empty-search-source')
    await searchEntry.click()
    assert(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'search-input'), 'search entry did not focus the real search field')
    await page.screenshot({ path: path.join(artifactsDir, '2-empty-first-category.png') })
    evidence.steps.emptyFirstCategory = { text: await categoryEmpty.textContent(), searchFocusesRealField: true }

    // 3) No browsable list, searchable: the real search entry is the primary action.
    await openSource(page, 'search_only')
    const noList = page.getByTestId('browse-empty')
    await noList.waitFor({ state: 'visible' })
    assert((await noList.textContent()).includes('该源暂时没有可浏览的内容'), 'no-list source does not say so')
    assert((await cardNames(page)).length === 0, 'no-list source shows made-up cards')
    assert((await page.getByTestId('empty-search-source').getAttribute('class')).includes('primary'), 'search is not the primary action')
    assert(await page.getByTestId('empty-show-latest').count() === 0, 'latest list is offered for a source that has none')
    await page.screenshot({ path: path.join(artifactsDir, '3-search-only.png') })
    await page.getByTestId('empty-search-source').click()
    await page.keyboard.type('关键词')
    await page.keyboard.press('Enter')
    await waitUntil(page, async () => settled(page) && (await cardNames(page)).length > 0, 'search-only results')
    assert((await cardNames(page))[0].includes('仅搜索结果'), 'search-only source did not return its own results')
    evidence.steps.searchOnly = { results: await cardNames(page) }

    // 4) Empty search: offers the latest list only because this source really loaded one.
    await openSource(page, 'empty_search')
    await waitUntil(page, async () => settled(page) && (await cardNames(page)).length > 0, 'home list of empty_search')
    assert(await page.getByTestId('home-list-unavailable').count() === 0, 'source with a home list is treated as having none')
    assert(await page.getByTestId('category-all').count() === 0, 'source without categories shows a category row')
    await page.getByTestId('search-input').fill('不存在的影片')
    await page.getByTestId('search-input').press('Enter')
    const emptySearch = page.getByTestId('browse-empty')
    await emptySearch.waitFor({ state: 'visible' })
    assert((await emptySearch.textContent()).includes('没有找到与“不存在的影片”相关的内容'), 'empty search is not reported as empty')
    assert(await page.getByTestId('list-error').count() === 0, 'empty search is shown as a failure')
    assert((await cardNames(page)).length === 0, 'empty search shows other content')
    await page.screenshot({ path: path.join(artifactsDir, '4-empty-search.png') })
    const emptySearchText = await emptySearch.textContent()
    await page.getByTestId('empty-show-latest').click()
    await waitUntil(page, async () => settled(page) && (await cardNames(page)).length > 0, 'latest list after empty search')
    assert(await page.getByTestId('browse-empty').count() === 0, 'latest list did not replace the empty search')

    // 5) Failed category request: reason and retry stay, the home list still loads.
    await openSource(page, 'home_fails')
    const categoriesError = page.getByTestId('categories-error')
    await categoriesError.waitFor({ state: 'visible' })
    assert((await categoriesError.textContent()).includes('分类接口 503'), 'category failure reason is missing')
    await waitUntil(page, async () => settled(page) && (await cardNames(page)).length > 0, 'home list with failing categories')
    assert(await page.getByTestId('browse-empty').count() === 0, 'failed categories turned the page into an empty state')
    await page.getByTestId('categories-retry').click()
    await categoriesError.waitFor({ state: 'visible' })
    assert((await categoriesError.textContent()).includes('分类接口 503'), 'retry did not ask again and report the result')
    await page.screenshot({ path: path.join(artifactsDir, '5-categories-failed.png') })
    evidence.steps.categoriesFailed = { banner: await categoriesError.textContent(), cards: await cardNames(page) }

    evidence.steps.emptySearch = { text: emptySearchText, replacedByLatestList: true }

    // 6) Failed home request: an error with retry, never an empty page.
    await openSource(page, 'home_list_fails')
    const listError = page.getByTestId('list-retry')
    await listError.waitFor({ state: 'visible' })
    assert((await page.getByTestId('list-error').textContent()).includes('首页接口超时'), 'home failure reason is missing')
    assert(await page.getByTestId('browse-empty').count() === 0, 'failed home request became an empty page')
    assert(await page.getByTestId('home-list-unavailable').count() === 0, 'failed home request became a category fallback')
    await listError.click()
    await page.getByTestId('list-error').waitFor({ state: 'visible' })
    await page.screenshot({ path: path.join(artifactsDir, '6-home-list-failed.png') })
    evidence.steps.homeFailed = { error: await page.getByTestId('list-error').textContent() }

    const pageErrors = logs.filter((line) => line.startsWith('[pageerror]'))
    assert(pageErrors.length === 0, `renderer errors: ${pageErrors.join(' | ')}`)
    await fs.writeFile(path.join(artifactsDir, 'evidence.json'), JSON.stringify(evidence, null, 2))
    console.log(JSON.stringify({ ok: true, steps: Object.keys(evidence.steps), artifactsDir }, null, 2))
  } finally {
    await running?.app.close().catch(() => undefined)
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(`verify-source-discovery failed: ${error.stack || error.message}`)
  if (debugLogs.length) console.error(debugLogs.slice(-12).join('\n'))
  process.exitCode = 1
})
