#!/usr/bin/env node
/**
 * Read-only Android (csp_) Spider audit through the built Electron app and
 * window.macbox IPC. Each sample gets its own isolated desktop-state.json with
 * enabledSpiderSiteIds set to that one site only, so the Spider is authorized
 * without touching the real ~/.macbox state. No login, anti-bot bypass,
 * private-network access or full-media download.
 *
 * Keeps the same per-operation schema as the shared source-audit runner so
 * Android results combine with the general results; the Android helper's
 * stable failure signatures are classified into JAR / helper / rule / network /
 * upstream-empty / parse / playback buckets.
 */
import { _electron as electron } from 'playwright-core'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import ts from 'typescript'
import {
  classifyDiagnostic,
  isSourceStoppingError,
  sanitizeDiagnostic,
  summarizeAuditResults
} from './android-audit-lib.mjs'

const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)
// The electron npm package's main entry is the absolute binary path when loaded from Node.
const electronExecutablePath = require('electron')
const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopRoot, '..')
const COMMON_KEYWORDS = ['流浪地球', '斗罗大陆']
const STAGE_NAMES = ['categories', 'browse', 'search', 'detail', 'playbackResolve', 'playbackStart']

class StopSource extends Error {}
class StageTimeout extends Error {
  constructor(stage) {
    super(`${stage} exceeded its request/source time budget`)
    this.code = 'source-stage-timeout'
  }
}

function parseArgs(argv) {
  const options = { concurrency: 2, requestTimeoutMs: 30_000, sourceBudgetMs: 150_000, sampleIds: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    const value = () => {
      index += 1
      if (index >= argv.length) throw new Error(`${argument} requires a value`)
      return argv[index]
    }
    if (argument === '--input') options.input = value()
    else if (argument === '--output-dir') options.outputDir = value()
    else if (argument === '--sample-id') options.sampleIds.push(value())
    else if (argument === '--concurrency') options.concurrency = Number(value())
    else if (argument === '--request-timeout-ms') options.requestTimeoutMs = Number(value())
    else if (argument === '--source-budget-ms') options.sourceBudgetMs = Number(value())
    else if (argument === '--skip-playback-start') options.skipPlaybackStart = true
    else if (argument === '--help') options.help = true
    else throw new Error(`Unknown argument: ${argument}`)
  }
  if (options.help) return options
  if (!options.input || !options.outputDir) throw new Error('--input and --output-dir are required')
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 3) {
    throw new Error('--concurrency must be an integer from 1 to 3')
  }
  if (!Number.isInteger(options.requestTimeoutMs) || options.requestTimeoutMs < 1000 || options.requestTimeoutMs > 60_000) {
    throw new Error('--request-timeout-ms must be from 1000 to 60000')
  }
  if (!Number.isInteger(options.sourceBudgetMs) || options.sourceBudgetMs < 5000 || options.sourceBudgetMs > 300_000) {
    throw new Error('--source-budget-ms must be from 5000 to 300000')
  }
  options.input = path.resolve(options.input)
  options.outputDir = path.resolve(options.outputDir)
  return options
}

function usage() {
  return `Usage:\n  node desktop/scripts/android-source-audit.mjs --input /path/audit-input.json --output-dir /path/android-results [--sample-id S001] [--concurrency 2]\n  node desktop/scripts/android-source-audit.mjs --input /path/audit-input.json --output-dir /path/android-results --skip-playback-start\n\nThe output directory must be empty. Only androidSpider auditEntries are audited; other kinds are never selected.`
}

async function fileDigest(filePath) {
  return createHash('sha256').update(await fs.readFile(filePath)).digest('hex')
}

async function gitMetadata() {
  const run = async (args) => (await execFileAsync('git', args, { cwd: repoRoot })).stdout.trim()
  const [commit, branch, dirty] = await Promise.all([
    run(['rev-parse', 'HEAD']),
    run(['branch', '--show-current']),
    run(['status', '--porcelain'])
  ])
  return { commit, branch, dirty: dirty.length > 0 }
}

/** Same source-id derivation as StateStore; used to hide every other site. */
function storedSiteIds(configs) {
  const ids = []
  for (const config of configs) {
    if (!config || typeof config.id !== 'string' || !Array.isArray(config.sites)) continue
    const occurrences = new Map()
    for (const site of config.sites) {
      const key = JSON.stringify([site.key, site.api])
      const occurrence = (occurrences.get(key) ?? 0) + 1
      occurrences.set(key, occurrence)
      ids.push(`${config.id}::${key}${occurrence === 1 ? '' : `::${occurrence}`}`)
    }
  }
  return ids
}

/** Map sourceId -> rule descriptor (jar/spider/api/ext) read from the input state once. */
function androidRuleDescriptors(state) {
  const descriptors = new Map()
  for (const config of state.configs ?? []) {
    if (!config || typeof config.id !== 'string' || !Array.isArray(config.sites)) continue
    const occurrences = new Map()
    for (const site of config.sites) {
      if (site?.compatibility?.kind !== 'androidSpider') continue
      const key = JSON.stringify([site.key, site.api])
      const occurrence = (occurrences.get(key) ?? 0) + 1
      occurrences.set(key, occurrence)
      const id = `${config.id}::${key}${occurrence === 1 ? '' : `::${occurrence}`}`
      descriptors.set(id, {
        api: typeof site.api === 'string' ? site.api : '',
        jar: typeof site.jar === 'string' ? site.jar : '',
        spider: typeof site.spider === 'string' ? site.spider : '',
        ext: typeof site.ext === 'string' ? site.ext : ''
      })
    }
  }
  return descriptors
}

/** Stable identity for dedup: prefer the declared MD5, else hash the descriptor. */
function jarIdentity(descriptor) {
  const text = (descriptor?.jar || descriptor?.spider || '').trim()
  if (!text) return 'no-jar'
  const parts = text.split(';md5;')
  if (parts.length > 1 && /^[a-fA-F0-9]{32}$/.test(parts[1].trim())) {
    return `md5:${parts[1].trim().toLowerCase()}`
  }
  return `sha256:${createHash('sha256').update(text).digest('hex').slice(0, 16)}`
}

async function prepareIsolatedState(input, siteId) {
  const sourceFile = path.join(input.stateDir, 'desktop-state.json')
  const state = JSON.parse(await fs.readFile(sourceFile, 'utf8'))
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-android-audit-'))
  const stateDir = path.join(root, 'state')
  const userDataDir = path.join(root, 'electron-profile')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.mkdir(userDataDir, { recursive: true })
  const allSiteIds = storedSiteIds(state.configs)
  // Authorize exactly this one Spider in the isolated copy; never the real state.
  state.preferences = {
    ...(state.preferences ?? {}),
    enabledSpiderSiteIds: [siteId],
    hiddenSiteIds: allSiteIds.filter((id) => id !== siteId),
    hiddenRepoIds: [],
    searchSourceIds: [],
    searchScopeMode: 'follow',
    siteSelectionMode: 'single'
  }
  state.playbackPreferences = {
    ...(state.playbackPreferences ?? {}),
    muted: true,
    volume: 0,
    danmakuEnabled: false,
    forwardBufferSeconds: 10
  }
  state.searchHistory = []
  state.playbackHistory = []
  state.selectedSiteId = siteId
  await fs.writeFile(path.join(stateDir, 'desktop-state.json'), JSON.stringify(state), { mode: 0o600 })
  return { root, stateDir, userDataDir, allSiteIds }
}

function loadPlaybackResourceDescriptor() {
  require.extensions['.ts'] = (module, filename) => {
    const source = require('node:fs').readFileSync(filename, 'utf8')
    const output = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: filename
    })
    module._compile(output.outputText, filename)
  }
  return require(path.join(desktopRoot, 'src/core/playbackResource.ts')).describePlaybackResource
}

function emptyResult(entry, run, descriptor, startedAt) {
  return {
    schemaVersion: 1,
    run,
    sampleId: entry.sampleId,
    cohort: entry.cohort,
    sourceId: entry.sourceId,
    configId: entry.configId,
    name: sanitizeDiagnostic(entry.name, 160),
    inputKind: entry.kind,
    startedAt,
    finishedAt: undefined,
    durationMs: 0,
    executed: false,
    skipReason: undefined,
    classifications: [],
    runtime: {
      api: sanitizeDiagnostic(descriptor?.api ?? '', 120),
      jarIdentity: jarIdentity(descriptor)
    },
    stages: {
      bootstrap: { status: 'not-run' },
      ...Object.fromEntries(STAGE_NAMES.map((name) => [name, { status: 'not-run' }]))
    }
  }
}

function addClassification(result, code) {
  if (code && !result.classifications.includes(code)) result.classifications.push(code)
}

function remainingMs(deadline) {
  return Math.max(0, deadline - Date.now())
}

async function withinBudget(promise, stage, deadline, requestTimeoutMs) {
  const timeout = Math.min(requestTimeoutMs, remainingMs(deadline))
  if (timeout <= 0) throw new StageTimeout(stage)
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new StageTimeout(stage)), timeout)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

function failedStage(stage, started, error, forcedCode) {
  const diagnostic = forcedCode
    ? { code: forcedCode, signature: forcedCode, message: sanitizeDiagnostic(error) }
    : classifyDiagnostic(error)
  return { ...stage, status: 'failed', durationMs: Date.now() - started, error: diagnostic }
}

async function callIpc(result, name, deadline, requestTimeoutMs, operation, mapValue) {
  const started = Date.now()
  const stage = { status: 'failed', support: result.stages[name]?.support, durationMs: 0 }
  try {
    const value = await withinBudget(operation(), name, deadline, requestTimeoutMs)
    const mapped = mapValue(value)
    result.stages[name] = { ...stage, ...mapped, durationMs: Date.now() - started }
    return { value, stage: result.stages[name] }
  } catch (error) {
    result.stages[name] = failedStage(stage, started, error, error instanceof StageTimeout ? 'source-stage-timeout' : undefined)
    addClassification(result, result.stages[name].error.code)
    if (error instanceof StageTimeout || isSourceStoppingError(result.stages[name].error)) throw new StopSource()
    return { value: undefined, stage: result.stages[name] }
  }
}

function skipStage(result, name, reason) {
  result.stages[name] = { status: 'skipped', skipReason: reason, executed: false, notAPass: true }
}

function publicDetail(detail) {
  const metadata = {}
  for (const key of ['director', 'actors', 'area', 'language', 'score', 'updatedAt']) {
    if (detail?.[key]) metadata[key] = sanitizeDiagnostic(detail[key], 240)
  }
  return {
    status: 'ok',
    title: sanitizeDiagnostic(detail?.summary?.name ?? '', 200),
    ...(detail?.summary?.typeName ? { typeName: sanitizeDiagnostic(detail.summary.typeName, 80) } : {}),
    ...(detail?.summary?.year ? { year: sanitizeDiagnostic(detail.summary.year, 20) } : {}),
    metadata,
    contentLength: typeof detail?.content === 'string' ? detail.content.length : 0,
    playSourceCount: detail?.playSources?.length ?? 0,
    episodeCount: detail?.playSources?.reduce((sum, source) => sum + source.episodes.length, 0) ?? 0,
    playSources: (detail?.playSources ?? []).map((source) => ({
      name: sanitizeDiagnostic(source.name, 120),
      episodeCount: source.episodes.length
    }))
  }
}

function firstPlayableEpisode(detail, sourceKind, describePlaybackResource) {
  for (let sourceIndex = 0; sourceIndex < (detail?.playSources?.length ?? 0); sourceIndex += 1) {
    const source = detail.playSources[sourceIndex]
    for (let episodeIndex = 0; episodeIndex < source.episodes.length; episodeIndex += 1) {
      const episode = source.episodes[episodeIndex]
      const resource = describePlaybackResource(episode.rawURL, sourceKind)
      if (resource.resolution !== 'unsupported') {
        return {
          sourceIndex,
          episodeIndex,
          sourceName: sanitizeDiagnostic(source.name, 120),
          episodeTitle: sanitizeDiagnostic(episode.title, 160),
          resource: {
            resolution: resource.resolution,
            kind: resource.kind,
            ...(resource.transport ? { transport: resource.transport } : {}),
            formatKind: resource.format?.kind,
            ...(resource.reason ? { reason: sanitizeDiagnostic(resource.reason) } : {})
          }
        }
      }
    }
  }
  return undefined
}

async function findCard(page, title) {
  const cards = page.locator('[data-testid="video-card"]')
  const count = await cards.count()
  for (let index = 0; index < count; index += 1) {
    if ((await cards.nth(index).getAttribute('title')) === title) return cards.nth(index)
  }
  throw new Error('The selected resource was not present in the existing browse/search UI')
}

async function verifyPlaybackStart(page, selected, title, searchKeyword, deadline, requestTimeoutMs) {
  // Fresh UI state still has the audited site selected and every other site hidden.
  await page.reload()
  await page.waitForSelector('[data-testid="app-shell"]')
  if (searchKeyword) {
    // A search-origin resource is not on the home list; drive the search input
    // once so the same UI path a user follows surfaces the selected title.
    await withinBudget(
      page.fill('[data-testid="search-input"]', searchKeyword).then(() => page.click('[data-testid="search-button"]')),
      'playbackStart-ui-search', deadline, requestTimeoutMs
    )
  }
  const card = await withinBudget(
    page.waitForFunction(
      (expected) => [...document.querySelectorAll('[data-testid="video-card"]')].some((card) => card.getAttribute('title') === expected),
      title,
      { polling: 200 }
    ),
    'playbackStart-ui-list',
    deadline,
    requestTimeoutMs
  ).then(() => findCard(page, title))
  await card.click()
  await page.waitForSelector('[data-testid="detail-view"]')
  await withinBudget(
    page.waitForFunction(() => !document.querySelector('[data-testid="detail-view"] .loading-inline'), null, { polling: 100 }),
    'playbackStart-ui-detail', deadline, requestTimeoutMs
  )
  if (await page.locator('[data-testid="detail-error"]').count()) {
    throw new Error(await page.locator('[data-testid="detail-error"]').textContent())
  }
  if (selected.sourceIndex > 0) await page.locator('[data-testid="source-tab"]').nth(selected.sourceIndex).click()
  const episode = page.locator('[data-testid="episode-button"]').nth(selected.episodeIndex)
  if (await episode.getAttribute('data-playable') !== 'true') throw new Error('Selected episode is disabled in the existing UI')
  await episode.click()
  await page.waitForSelector('[data-testid="player-view"]')
  const media = await withinBudget(
    page.waitForFunction(() => {
      const video = document.querySelector('video[data-engine="html5"]')
      const status = document.querySelector('[data-testid="player-status"]')
      const started = video && !video.paused && video.readyState >= 2 && video.currentTime >= 0.5
      const failed = status?.classList.contains('error') || status?.getAttribute('data-state') === 'error'
      if (started) return { started: true }
      if (failed) return { started: false, error: status?.textContent || 'Playback engine error' }
      return false
    }, null, { polling: 100 }),
    'playbackStart-media', deadline, requestTimeoutMs
  ).then((handle) => handle.jsonValue())
  if (!media.started) {
    const error = new Error(media.error)
    error.playbackEngineFailed = true
    throw error
  }
  return page.evaluate(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    video?.pause()
    return {
      engine: 'html5',
      currentTime: video?.currentTime ?? 0,
      duration: Number.isFinite(video?.duration) ? video.duration : null,
      readyState: video?.readyState ?? 0,
      videoWidth: video?.videoWidth ?? 0,
      videoHeight: video?.videoHeight ?? 0,
      pausedAfterCheck: video?.paused ?? null,
      fullMediaDownloaded: false
    }
  })
}

async function auditEntry(entry, context) {
  const startedAt = new Date().toISOString()
  const started = Date.now()
  const descriptor = context.descriptors.get(entry.sourceId)
  const result = emptyResult(entry, context.run, descriptor, startedAt)
  const deadline = started + context.options.sourceBudgetMs
  let isolated
  let app
  const logs = []
  const addLog = (value) => {
    logs.push(sanitizeDiagnostic(value, 220))
    if (logs.length > 20) logs.shift()
  }
  try {
    isolated = await prepareIsolatedState(context.input, entry.sourceId)
    app = await electron.launch({
      executablePath: electronExecutablePath,
      args: [desktopRoot, `--user-data-dir=${isolated.userDataDir}`],
      env: {
        ...process.env,
        MACBOX_STATE_DIR: isolated.stateDir,
        MACBOX_DISABLE_AUTO_DEFAULTS: '1',
        ELECTRON_ENABLE_LOGGING: '1'
      },
      timeout: 30_000
    })
    app.process().stdout?.on('data', (chunk) => addLog(chunk.toString()))
    app.process().stderr?.on('data', (chunk) => addLog(chunk.toString()))
    const page = await app.firstWindow({ timeout: 30_000 })
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') addLog(`renderer-${message.type()}: ${message.text()}`)
    })
    page.on('pageerror', (error) => addLog(`renderer-pageerror: ${error.message}`))
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15_000 })
    const bootstrapStarted = Date.now()
    const bootstrap = await withinBudget(
      page.evaluate(() => window.macbox.bootstrap()), 'bootstrap', deadline, context.options.requestTimeoutMs
    )
    const site = bootstrap.sites.find((item) => item.id === entry.sourceId)
    result.stages.bootstrap = {
      status: site ? 'ok' : 'failed',
      durationMs: Date.now() - bootstrapStarted,
      found: Boolean(site),
      siteCount: bootstrap.sites.length,
      ...(site ? {} : { error: classifyDiagnostic('Audit sourceId was not found in runtime bootstrap') })
    }
    if (!site) {
      result.skipReason = 'bootstrap-source-missing'
      addClassification(result, 'operation-failed')
      return result
    }
    Object.assign(result.runtime, {
      kind: site.compatibility.kind,
      searchable: site.searchable,
      spiderEnabled: site.spiderEnabled === true,
      runtimeAuthorized: site.spiderEnabled === true,
      kindMatchesInput: site.compatibility.kind === entry.kind
    })
    if (site.compatibility.kind !== 'androidSpider') {
      result.skipReason = 'not-android-spider'
      addClassification(result, 'not-android-spider')
      return result
    }
    if (site.spiderEnabled !== true) {
      result.skipReason = 'unauthorized-runtime'
      addClassification(result, 'unauthorized-runtime')
      return result
    }
    result.executed = true
    const available = (operation) => {
      const support = site.capabilities.operations[operation]
      return support === 'supported' || (support === 'runtime-dependent' && site.spiderEnabled === true)
    }

    if (available('categories')) {
      const response = await callIpc(result, 'categories', deadline, context.options.requestTimeoutMs,
        () => page.evaluate((siteId) => window.macbox.cmsCategories(siteId), site.id),
        (items) => ({
          status: items.length > 0 ? 'ok' : 'empty',
          categoryCount: items.length,
          categories: items.slice(0, 30).map((item) => ({ id: sanitizeDiagnostic(item.id, 80), name: sanitizeDiagnostic(item.name, 100) }))
        }))
      if (response.stage.status === 'ok') addClassification(result, 'categories-ok')
      if (response.stage.status === 'empty') addClassification(result, 'empty-upstream-content')
      result.categories = response.value ?? []
    } else skipStage(result, 'categories', 'declared-unsupported')

    let browseItems = []
    if (available('browse')) {
      const response = await callIpc(result, 'browse', deadline, context.options.requestTimeoutMs,
        () => page.evaluate((query) => window.macbox.cmsVideos(query), { siteId: site.id, page: 1 }),
        (pageValue) => ({
          status: pageValue.items.length > 0 ? 'ok' : 'empty',
          itemCount: pageValue.items.length,
          page: pageValue.page,
          pageCount: pageValue.pageCount,
          ...(pageValue.total === undefined ? {} : { total: pageValue.total })
        }))
      browseItems = response.value?.items ?? []
      if (response.stage.status === 'ok') addClassification(result, 'browse-ok')
      if (response.stage.status === 'empty') addClassification(result, 'empty-upstream-content')
    } else skipStage(result, 'browse', 'declared-unsupported')

    let searchItems = []
    let selectedSearchKeyword
    if (available('search')) {
      const searchStarted = Date.now()
      const keywords = browseItems[0]?.name
        ? [String(browseItems[0].name).slice(0, 200)]
        : COMMON_KEYWORDS.slice(0, 2)
      const attempts = []
      for (const keyword of keywords) {
        const attemptStarted = Date.now()
        try {
          const pageValue = await withinBudget(
            page.evaluate((query) => window.macbox.cmsSearch(query), { siteId: site.id, keyword, page: 1 }),
            'search', deadline, context.options.requestTimeoutMs
          )
          const attempt = {
            keyword: sanitizeDiagnostic(keyword, 200),
            status: pageValue.items.length > 0 ? 'ok' : 'empty',
            itemCount: pageValue.items.length,
            page: pageValue.page,
            pageCount: pageValue.pageCount,
            durationMs: Date.now() - attemptStarted
          }
          attempts.push(attempt)
          if (pageValue.items.length > 0 && searchItems.length === 0) {
            searchItems = pageValue.items
            selectedSearchKeyword = keyword
          }
          if (searchItems.length > 0) break
        } catch (error) {
          const diagnostic = error instanceof StageTimeout
            ? { code: 'source-stage-timeout', signature: 'source-stage-timeout', message: sanitizeDiagnostic(error) }
            : classifyDiagnostic(error)
          attempts.push({ keyword: sanitizeDiagnostic(keyword, 200), status: 'failed', durationMs: Date.now() - attemptStarted, error: diagnostic })
          if (error instanceof StageTimeout || isSourceStoppingError(diagnostic)) {
            result.stages.search = { status: 'failed', attempts, durationMs: Date.now() - searchStarted, support: 'available' }
            addClassification(result, diagnostic.code)
            throw new StopSource()
          }
        }
      }
      const status = searchItems.length > 0 ? 'ok' : attempts.every((attempt) => attempt.status === 'empty') ? 'empty' : 'failed'
      result.stages.search = { status, attempts, durationMs: Date.now() - searchStarted, support: 'available' }
      if (status === 'ok') addClassification(result, 'search-ok')
      if (status === 'empty') addClassification(result, 'empty-upstream-content')
      if (status === 'failed') {
        const diagnostic = attempts.find((attempt) => attempt.error)?.error
        if (diagnostic) addClassification(result, diagnostic.code)
      }
    } else skipStage(result, 'search', 'declared-unsupported')

    const selectedResource = browseItems[0] ?? searchItems[0]
    if (!selectedResource) {
      for (const name of ['detail', 'playbackResolve', 'playbackStart']) {
        result.stages[name] = { status: 'not-run', reason: 'no-browse-or-search-resource' }
      }
      return result
    }
    const resourceOrigin = browseItems.length > 0 ? 'browse' : 'search'
    const detailResponse = await callIpc(result, 'detail', deadline, context.options.requestTimeoutMs,
      () => page.evaluate((query) => window.macbox.cmsDetail(query), { siteId: site.id, videoId: selectedResource.id }),
      publicDetail)
    if (!detailResponse.value) return result
    addClassification(result, 'detail-ok')
    const detail = detailResponse.value
    const selected = firstPlayableEpisode(detail, site.compatibility.kind, context.describePlaybackResource)
    if (!selected) {
      result.stages.playbackResolve = { status: 'unsupported', reason: 'no-supported-episode' }
      result.stages.playbackStart = { status: 'not-run', reason: 'no-supported-episode' }
      addClassification(result, 'upstream-unsupported')
      return result
    }
    result.playback = { selection: selected }

    let mayStart = false
    if (selected.resource.resolution === 'ready') {
      result.stages.playbackResolve = { status: 'direct-ready', ipcRequired: false, resource: selected.resource, durationMs: 0 }
      mayStart = true
    } else {
      const response = await callIpc(result, 'playbackResolve', deadline, context.options.requestTimeoutMs,
        () => page.evaluate((query) => window.macbox.cmsResolvePlayback(query), {
          siteId: site.id,
          rawUrl: detail.playSources[selected.sourceIndex].episodes[selected.episodeIndex].rawURL,
          flag: detail.playSources[selected.sourceIndex].name,
          videoId: detail.summary.id
        }),
        (playback) => ({
          status: 'ok',
          resource: selected.resource,
          provider: playback.provider,
          formatKind: playback.format?.kind,
          isLive: playback.isLive === true,
          officialPreview: Boolean(playback.officialPreviewNotice),
          mediaUrlRecorded: false
        }))
      if (response.stage.status === 'ok') {
        addClassification(result, 'playback-resolve-ok')
        mayStart = true
      } else {
        addClassification(result, 'playback-resolve-failed')
      }
    }
    if (!mayStart) {
      result.stages.playbackStart = { status: 'not-run', reason: 'playback-resolve-failed' }
      return result
    }

    // Playback start is best-effort: a real media URL resolved and the existing
    // player can be driven within budget. Browse-origin reuses the home list;
    // search-origin drives the search input once. No full media is downloaded.
    if (context.options.skipPlaybackStart) {
      result.stages.playbackStart = { status: 'not-run', reason: 'playback-start-not-requested' }
      return result
    }

    const startStarted = Date.now()
    try {
      const media = await verifyPlaybackStart(
        page,
        selected,
        sanitizeDiagnostic(selectedResource.name, 200),
        resourceOrigin === 'search' ? selectedSearchKeyword : undefined,
        deadline,
        context.options.requestTimeoutMs
      )
      result.stages.playbackStart = { status: 'started', durationMs: Date.now() - startStarted, media }
      addClassification(result, 'playback-started')
    } catch (error) {
      const timedOut = error instanceof StageTimeout
      const engineFailed = error?.playbackEngineFailed === true
      const diagnostic = timedOut
        ? { code: 'playback-start-not-verified', signature: 'playback-start-not-verified', message: sanitizeDiagnostic(error) }
        : classifyDiagnostic(error)
      result.stages.playbackStart = {
        status: timedOut ? 'not-verified' : 'failed',
        durationMs: Date.now() - startStarted,
        error: diagnostic
      }
      addClassification(result, engineFailed ? 'playback-engine-failed' : 'playback-start-not-verified')
      if (timedOut) throw new StopSource()
    }
    return result
  } catch (error) {
    if (!(error instanceof StopSource)) {
      result.runnerError = classifyDiagnostic(error)
      addClassification(result, result.runnerError.code)
    }
    return result
  } finally {
    let proc
    if (app) {
      try {
        proc = app.process()
      } catch {
        proc = undefined
      }
      await Promise.race([app.close().catch((error) => addLog(error)), new Promise((resolve) => setTimeout(resolve, 5000))])
      if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill('SIGTERM')
    }
    result.logs = logs.slice(-12)
    result.finishedAt = new Date().toISOString()
    result.durationMs = Date.now() - started
    if (isolated) await fs.rm(isolated.root, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }
  const input = JSON.parse(await fs.readFile(options.input, 'utf8'))
  if (input?.schemaVersion !== 1 || !Array.isArray(input.auditEntries)) throw new Error('Unsupported audit input schema')
  if (!Array.isArray(input.sample) || !Array.isArray(input.supplement)) throw new Error('Missing sample cohorts')
  if (typeof input.seed !== 'string' || !input.seed || typeof input.stateDir !== 'string') throw new Error('Missing sampling seed or stateDir')

  const state = JSON.parse(await fs.readFile(path.join(input.stateDir, 'desktop-state.json'), 'utf8'))
  const descriptors = androidRuleDescriptors(state)

  const androidEntries = input.auditEntries.filter((entry) => entry.kind === 'androidSpider')
  if (androidEntries.length === 0) throw new Error('No androidSpider audit entries in input')
  const selectedIds = new Set(options.sampleIds)
  const unknownIds = [...selectedIds].filter((id) => !androidEntries.some((entry) => entry.sampleId === id))
  if (unknownIds.length > 0) throw new Error(`Unknown sample IDs: ${unknownIds.join(', ')}`)
  const entries = selectedIds.size > 0
    ? androidEntries.filter((entry) => selectedIds.has(entry.sampleId))
    : androidEntries

  await fs.mkdir(options.outputDir, { recursive: true })
  const existing = await fs.readdir(options.outputDir)
  if (existing.length > 0) throw new Error(`Output directory is not empty: ${options.outputDir}`)
  await fs.mkdir(path.join(options.outputDir, 'entries'))
  await fs.mkdir(path.join(options.outputDir, 'fixtures'))
  await fs.access(path.join(desktopRoot, 'out/main/index.js'))

  const stateFile = path.join(input.stateDir, 'desktop-state.json')
  const stateDigestBefore = await fileDigest(stateFile)
  const [inputSha256, code] = await Promise.all([fileDigest(options.input), gitMetadata()])
  const run = {
    command: ['node', 'desktop/scripts/android-source-audit.mjs', ...process.argv.slice(2)],
    code,
    seed: input.seed,
    inputSha256,
    mainAtSampling: input.mainAtSampling,
    selection: selectedIds.size > 0 ? { sampleIds: [...selectedIds] } : { allAndroidAuditEntries: true },
    concurrency: options.concurrency,
    requestTimeoutMs: options.requestTimeoutMs,
    sourceBudgetMs: options.sourceBudgetMs,
    skipPlaybackStart: options.skipPlaybackStart === true,
    stateIsolation: 'temporary desktop-state.json only; enabledSpiderSiteIds set to the single audited site; other sites hidden; separate Electron user-data-dir; no credentials copied'
  }
  const context = { input, options, run, descriptors, describePlaybackResource: loadPlaybackResourceDescriptor() }
  const results = new Array(entries.length)
  let cursor = 0
  let writeQueue = Promise.resolve()
  const jsonlPath = path.join(options.outputDir, 'results.jsonl')
  const worker = async () => {
    while (cursor < entries.length) {
      const index = cursor
      cursor += 1
      const entry = entries[index]
      console.log(`[android-audit] start ${entry.sampleId} ${entry.cohort} ${entry.kind}`)
      const result = await auditEntry(entry, context)
      results[index] = result
      const serialized = JSON.stringify(result)
      writeQueue = writeQueue.then(async () => {
        await fs.writeFile(path.join(options.outputDir, 'entries', `${entry.sampleId}.json`), JSON.stringify(result, null, 2))
        await fs.appendFile(jsonlPath, `${serialized}\n`)
      })
      await writeQueue
      for (const [name, stage] of Object.entries(result.stages)) {
        if (stage?.error?.code === 'parse-or-contract-failure' || stage?.error?.code === 'helper-protocol-incompatibility') {
          const fixture = {
            schemaVersion: 1,
            sampleId: entry.sampleId,
            sourceId: entry.sourceId,
            stage: name,
            error: stage.error,
            jarIdentity: result.runtime?.jarIdentity,
            api: result.runtime?.api,
            note: 'Sanitized IPC diagnostic only; no response body, URL, query or credentials retained.',
            result: `../entries/${entry.sampleId}.json`
          }
          await fs.writeFile(path.join(options.outputDir, 'fixtures', `${entry.sampleId}-${name}.json`), JSON.stringify(fixture, null, 2))
        }
      }
      console.log(`[android-audit] done ${entry.sampleId} ${result.classifications.join(',') || 'no-classification'} ${result.durationMs}ms`)
    }
  }
  await Promise.all(Array.from({ length: Math.min(options.concurrency, entries.length) }, worker))
  await writeQueue
  const stateDigestAfter = await fileDigest(stateFile)
  if (stateDigestAfter !== stateDigestBefore) throw new Error('Input state changed during the audit; refusing to certify isolation')

  const summary = summarizeAuditResults(results, {
    run,
    resultCount: results.length,
    androidAuditEntryCount: androidEntries.length,
    inputStateSha256: stateDigestBefore,
    inputStateUnchanged: true,
    resultsJsonl: jsonlPath
  })
  const summaryPath = path.join(options.outputDir, 'summary.json')
  await fs.writeFile(summaryPath, JSON.stringify(summary, null, 2))
  console.log(`[android-audit] complete ${results.length} results; summary=${summaryPath}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`[android-audit] FATAL ${sanitizeDiagnostic(error)}`)
    console.error(error?.stack ?? error)
    process.exitCode = 1
  })
}
