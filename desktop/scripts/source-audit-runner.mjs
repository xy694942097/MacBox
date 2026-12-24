#!/usr/bin/env node
/**
 * Read-only real-source audit through the built Electron app and window.macbox IPC.
 * No Spider auto-enable, Android execution, login, anti-bot bypass or full-media download.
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
  classifyPlaybackStartFailure,
  isSourceStoppingError,
  sanitizeDiagnostic,
  summarizeAuditResults
} from './source-audit-lib.mjs'

const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)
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
  const builtinMatrix = argv.includes('--builtin-matrix')
  const options = {
    builtinMatrix,
    concurrency: builtinMatrix ? 1 : 2,
    requestTimeoutMs: builtinMatrix ? 30_000 : 25_000,
    sourceBudgetMs: builtinMatrix ? 150_000 : 90_000,
    sampleIds: [],
    extraInputs: []
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    const value = () => {
      index += 1
      if (index >= argv.length) throw new Error(`${argument} requires a value`)
      return argv[index]
    }
    if (argument === '--builtin-matrix') continue
    if (argument === '--input') options.input = value()
    else if (argument === '--extra-input') options.extraInputs.push(value())
    else if (argument === '--output-dir') options.outputDir = value()
    else if (argument === '--sample-id') options.sampleIds.push(value())
    else if (argument === '--concurrency') options.concurrency = Number(value())
    else if (argument === '--request-timeout-ms') options.requestTimeoutMs = Number(value())
    else if (argument === '--source-budget-ms') options.sourceBudgetMs = Number(value())
    else if (argument === '--help') options.help = true
    else throw new Error(`Unknown argument: ${argument}`)
  }
  if (options.help) return options
  if ((!options.builtinMatrix && (!options.input || !options.outputDir)) || (options.builtinMatrix && options.input)) {
    throw new Error('Fixed audits require --input and --output-dir; --builtin-matrix creates its own preset state and forbids --input')
  }
  if (options.builtinMatrix && options.extraInputs.length > 0) throw new Error('--extra-input is not valid with --builtin-matrix')
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 3) {
    throw new Error('--concurrency must be an integer from 1 to 3')
  }
  if (!Number.isInteger(options.requestTimeoutMs) || options.requestTimeoutMs < 1000 || options.requestTimeoutMs > 30_000) {
    throw new Error('--request-timeout-ms must be from 1000 to 30000')
  }
  const maximumBudget = options.builtinMatrix ? 300_000 : 120_000
  if (!Number.isInteger(options.sourceBudgetMs) || options.sourceBudgetMs < 5000 || options.sourceBudgetMs > maximumBudget) {
    throw new Error(`--source-budget-ms must be from 5000 to ${maximumBudget}`)
  }
  if (options.input) options.input = path.resolve(options.input)
  options.extraInputs = options.extraInputs.map((file) => path.resolve(file))
  if (options.outputDir) options.outputDir = path.resolve(options.outputDir)
  return options
}

function usage() {
  return `Usage:\n  node desktop/scripts/source-audit-runner.mjs --input /path/audit-input.json --output-dir /path/results [--sample-id S001] [--concurrency 2]\n  node desktop/scripts/source-audit-runner.mjs --input /path/audit-input.json --extra-input /path/authorized-supplement.json --sample-id A001 --sample-id A002 --sample-id A003 --output-dir /path/js-results\n  node desktop/scripts/source-audit-runner.mjs --builtin-matrix [--output-dir /path/results] [--sample-id cms-360-hls]\n\nThe output directory must be empty. A full fixed run audits every auditEntry; sample-id is only for explicit runner verification. Extra inputs are separate cohorts and never alter the fixed random100/supplement input. The built-in matrix seeds a fresh preset, authorizes only the current Spider in a temporary state, and fails unless its declared format and real HTML5 playback expectations pass.`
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

function validateAuditInput(input) {
  if (input?.schemaVersion !== 1 || !Array.isArray(input.auditEntries)) throw new Error('Unsupported audit input schema')
  if (!Array.isArray(input.sample) || !Array.isArray(input.supplement)) throw new Error('Missing sample cohorts')
  if (input.sample.length !== 100 || input.supplement.length !== 30 || input.auditEntries.length !== 130) {
    throw new Error('Expected fixed sample=100, supplement=30, auditEntries=130')
  }
  if (typeof input.seed !== 'string' || !input.seed || typeof input.stateDir !== 'string') {
    throw new Error('Missing sampling seed or stateDir')
  }
  if (input.isolatedAuditAuthorization !== undefined && input.isolatedAuditAuthorization !== true) {
    throw new Error('isolatedAuditAuthorization must be true when provided')
  }
  const ids = new Set()
  const sources = new Set()
  for (const entry of input.auditEntries) {
    if (!entry?.sampleId || !entry?.sourceId || !['random100', 'supplement'].includes(entry.cohort)) {
      throw new Error('Invalid audit entry identity or cohort')
    }
    if (ids.has(entry.sampleId)) throw new Error(`Duplicate sampleId: ${entry.sampleId}`)
    if (sources.has(entry.sourceId)) throw new Error(`Duplicate sourceId in auditEntries: ${entry.sourceId}`)
    ids.add(entry.sampleId)
    sources.add(entry.sourceId)
  }
  if (input.sample.some((entry) => entry.cohort !== 'random100') || input.supplement.some((entry) => entry.cohort !== 'supplement')) {
    throw new Error('Cohort membership does not match sample/supplement')
  }
}

// Each extra cohort is reported on its own and is never added to random100/supplement.
const EXTRA_COHORTS = ['authorizedSupplement', 'jsReachableSupplement']

function validateExtraInput(extra, input, earlierExtras = []) {
  if (!EXTRA_COHORTS.includes(extra?.cohort) || extra?.schemaVersion !== 1 || !Array.isArray(extra.entries) || extra.entries.length === 0) {
    throw new Error(`Extra input must declare cohort ${EXTRA_COHORTS.join(' | ')} and contain a non-empty entries array`)
  }
  if (extra.seed !== input.seed) throw new Error('Extra input seed differs from the fixed audit seed')
  const originalSampleIds = new Set(input.auditEntries.map((entry) => entry.sampleId))
  const originalSourceIds = new Set(input.auditEntries.map((entry) => entry.sourceId))
  for (const earlier of earlierExtras) {
    for (const entry of earlier.input.entries) originalSampleIds.add(entry.sampleId)
    for (const entry of earlier.input.entries) originalSourceIds.add(entry.sourceId)
  }
  const seen = new Set()
  for (const entry of extra.entries) {
    if (entry?.cohort !== extra.cohort || entry.kind !== 'jsSpider' || !entry.sampleId || !entry.sourceId) {
      throw new Error(`Extra input entries must be ${extra.cohort} JS Spider sources`)
    }
    if (originalSampleIds.has(entry.sampleId) || originalSourceIds.has(entry.sourceId) || seen.has(entry.sampleId)) {
      throw new Error('Extra input duplicates the original audit or another extra entry')
    }
    seen.add(entry.sampleId)
  }
}

// How many independent units a cohort really covers: entries often share one
// spider script or one rule file, so 12 entries can be fewer than 12 rules.
function countUnits(entries) {
  const scripts = new Set()
  const rules = new Set()
  for (const entry of entries) {
    if (entry.script) scripts.add(entry.script)
    if (entry.rule) rules.add(entry.rule)
  }
  return {
    entries: entries.length,
    distinctScripts: scripts.size,
    distinctRules: rules.size,
    distinctScriptRulePairs: new Set(entries.filter((entry) => entry.script && entry.rule).map((entry) => JSON.stringify([entry.script, entry.rule]))).size
  }
}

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

function containsSensitiveRuleInput(value, key = '') {
  if (/(?:access|refresh|share)[_-]?token|api[_-]?key|client[_-]?secret|pass(?:word|wd|code)|cookie|authorization|credential/i.test(key)) return true
  if (Array.isArray(value)) return value.some((item) => containsSensitiveRuleInput(item))
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([childKey, child]) => containsSensitiveRuleInput(child, childKey))
  }
  if (typeof value !== 'string') return false
  if (/\bBearer\s+\S+|(?:access|refresh|share)[_-]?token\s*[:=]|cookie\s*[:=]|authorization\s*[:=]/i.test(value)) return true
  try {
    const url = new URL(value)
    if (url.username || url['pass' + 'word']) return true
    return [...url.searchParams.keys()].some((name) => containsSensitiveRuleInput('', name))
  } catch {
    return false
  }
}

function sensitiveRuleSourceIds(configs) {
  const sensitive = new Set()
  for (const config of configs) {
    if (!config || typeof config.id !== 'string' || !Array.isArray(config.sites)) continue
    const occurrences = new Map()
    for (const site of config.sites) {
      const key = JSON.stringify([site.key, site.api])
      const occurrence = (occurrences.get(key) ?? 0) + 1
      occurrences.set(key, occurrence)
      const id = `${config.id}::${key}${occurrence === 1 ? '' : `::${occurrence}`}`
      if (containsSensitiveRuleInput(site.ext) || containsSensitiveRuleInput(site.spider)) sensitive.add(id)
    }
  }
  return sensitive
}

async function prepareIsolatedState(input, entry) {
  const sourceFile = path.join(input.stateDir, 'desktop-state.json')
  const state = JSON.parse(await fs.readFile(sourceFile, 'utf8'))
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-source-audit-'))
  const stateDir = path.join(root, 'state')
  const userDataDir = path.join(root, 'electron-profile')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.mkdir(userDataDir, { recursive: true })
  const allSiteIds = storedSiteIds(state.configs)
  const sensitiveRuleInputs = sensitiveRuleSourceIds(state.configs)
  state.preferences = {
    ...(state.preferences ?? {}),
    hiddenSiteIds: allSiteIds,
    hiddenRepoIds: [],
    searchSourceIds: [],
    searchScopeMode: 'follow',
    siteSelectionMode: 'single'
  }
  if (input.builtinMatrix) {
    // Exactly the current Spider is authorized in this disposable copy. CMS,
    // Wogg and native Huya runs explicitly clear every inherited authorization.
    state.preferences.enabledSpiderSiteIds = entry.test.requiresSpiderAuthorization ? [entry.sourceId] : []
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
  delete state.selectedSiteId
  if (input.builtinMatrix) state.selectedSiteId = entry.sourceId
  await fs.writeFile(path.join(stateDir, 'desktop-state.json'), JSON.stringify(state), { mode: 0o600 })
  return { root, stateDir, userDataDir, allSiteIds, sensitiveRuleInputs }
}

function loadCoreModules() {
  // Run the repository's real classifiers without adding production audit IPC.
  require.extensions['.ts'] = (module, filename) => {
    const source = require('node:fs').readFileSync(filename, 'utf8')
    const output = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: filename
    })
    module._compile(output.outputText, filename)
  }
  const { describePlaybackResource } = require(path.join(desktopRoot, 'src/core/playbackResource.ts'))
  const { parseDefaultSources } = require(path.join(desktopRoot, 'src/core/defaultSources.ts'))
  const matrix = require(path.join(desktopRoot, 'src/core/sourceTestMatrix.ts'))
  return {
    describePlaybackResource,
    getSourceTestMatrix: () => matrix.getSourceTestMatrix(parseDefaultSources().sites),
    sourceTestFailures: matrix.sourceTestFailures
  }
}

async function prepareBuiltinMatrixInput(outputDir, core) {
  const definitions = core.getSourceTestMatrix()
  const root = path.join(outputDir, '.builtin-seed')
  const stateDir = path.join(root, 'state')
  const userDataDir = path.join(root, 'electron-profile')
  let app
  try {
    app = await electron.launch({
      args: [desktopRoot, `--user-data-dir=${userDataDir}`],
      env: { ...process.env, MACBOX_STATE_DIR: stateDir, MACBOX_DISABLE_AUTO_DEFAULTS: '0' },
      timeout: 30_000
    })
    const page = await app.firstWindow({ timeout: 30_000 })
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15_000 })
    const bootstrap = await page.evaluate(() => window.macbox.bootstrap())
    if (bootstrap.configs.length !== 1 || bootstrap.configs[0].id !== 'preset-default') {
      throw new Error('Built-in matrix must start from exactly one fresh preset')
    }
    const auditEntries = definitions.map((definition) => {
      const matches = bootstrap.sites.filter((site) => site.key === definition.sourceKey)
      if (matches.length !== 1) throw new Error(`Expected one runtime site for ${definition.sourceKey}, got ${matches.length}`)
      const site = matches[0]
      if (site.compatibility.kind !== definition.kind) throw new Error(`Runtime kind mismatch for ${definition.id}`)
      if (site.spiderEnabled === true) throw new Error(`Fresh preset unexpectedly authorized Spider ${definition.id}`)
      return {
        sampleId: definition.id,
        cohort: 'builtinMatrix',
        sourceId: site.id,
        configId: site.configId,
        name: site.name,
        kind: site.compatibility.kind,
        test: definition
      }
    })
    return {
      input: {
        schemaVersion: 1,
        builtinMatrix: true,
        seed: 'builtin-preset-v1',
        stateDir,
        isolatedAuditAuthorization: true,
        auditEntries
      },
      seedRoot: root,
      manifestSha256: createHash('sha256').update(JSON.stringify(definitions)).digest('hex')
    }
  } finally {
    if (app) await app.close().catch(() => undefined)
  }
}

function emptyResult(entry, run, startedAt) {
  return {
    schemaVersion: 1,
    run,
    sampleId: entry.sampleId,
    cohort: entry.cohort,
    sourceId: entry.sourceId,
    configId: entry.configId,
    name: sanitizeDiagnostic(entry.name, 160),
    inputKind: entry.kind,
    isolatedAuditAuthorization: run.isolatedAuditAuthorization === true,
    startedAt,
    finishedAt: undefined,
    durationMs: 0,
    executed: false,
    skipReason: undefined,
    classifications: [],
    stages: {
      bootstrap: { status: 'not-run' },
      ...Object.fromEntries(STAGE_NAMES.map((name) => [name, { status: 'not-run' }]))
    }
  }
}

function addClassification(result, code) {
  if (!result.classifications.includes(code)) result.classifications.push(code)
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
  return {
    ...stage,
    status: 'failed',
    durationMs: Date.now() - started,
    error: diagnostic
  }
}

async function callIpc(result, name, deadline, requestTimeoutMs, operation, mapValue) {
  const started = Date.now()
  const stage = { status: 'failed', support: result.stages[name]?.support, durationMs: 0 }
  try {
    const value = await withinBudget(operation(), name, deadline, requestTimeoutMs)
    const mapped = mapValue(value)
    result.stages[name] = { ...stage, status: 'ok', ...mapped, durationMs: Date.now() - started }
    return { value, stage: result.stages[name] }
  } catch (error) {
    result.stages[name] = failedStage(stage, started, error, error instanceof StageTimeout ? 'source-stage-timeout' : undefined)
    addClassification(result, result.stages[name].error.code)
    if (name === 'playbackResolve') addClassification(result, 'playback-resolve-failed')
    if (error instanceof StageTimeout || isSourceStoppingError(result.stages[name].error)) throw new StopSource()
    return { value: undefined, stage: result.stages[name] }
  }
}

function skipStages(result, reason) {
  result.executed = false
  result.skipReason = reason
  addClassification(result, reason)
  for (const name of STAGE_NAMES) {
    result.stages[name] = {
      status: 'skipped',
      skipReason: reason,
      executed: false,
      notAPass: true
    }
  }
}

function publicSummary(summary) {
  return {
    title: sanitizeDiagnostic(summary?.name ?? '', 200),
    ...(summary?.typeName ? { typeName: sanitizeDiagnostic(summary.typeName, 80) } : {}),
    ...(summary?.year ? { year: sanitizeDiagnostic(summary.year, 20) } : {}),
    ...(summary?.remarks ? { remarks: sanitizeDiagnostic(summary.remarks, 100) } : {})
  }
}

function publicDetail(detail) {
  const metadata = {}
  for (const key of ['director', 'actors', 'area', 'language', 'score', 'updatedAt']) {
    if (detail?.[key]) metadata[key] = sanitizeDiagnostic(detail[key], 240)
  }
  return {
    ...publicSummary(detail?.summary),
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

async function waitForSelectedCard(page, resource, keyword, deadline, requestTimeoutMs) {
  if (resource.origin === 'search') {
    const input = page.locator('[data-testid="search-input"]')
    await input.fill(keyword)
    await input.press('Enter')
  }
  await withinBudget(
    page.waitForFunction(
      (title) => [...document.querySelectorAll('[data-testid="video-card"]')].some((card) => card.getAttribute('title') === title),
      resource.title,
      { polling: 200 }
    ),
    'playbackStart-ui-list',
    deadline,
    requestTimeoutMs
  )
  return findCard(page, resource.title)
}

async function verifyPlaybackStart(page, app, input, site, detail, selected, resource, deadline, requestTimeoutMs, httpResponses) {
  page.on('response', (response) => {
    const resourceType = response.request().resourceType()
    if (['media', 'xhr', 'fetch'].includes(resourceType)) httpResponses.push({ status: response.status(), resourceType })
  })
  const hiddenSiteIds = input.allSiteIds.filter((id) => id !== site.id)
  await page.evaluate(async ({ hidden, siteId }) => {
    await window.macbox.updatePreferences({ hiddenSiteIds: hidden, searchScopeMode: 'follow', searchSourceIds: [] })
    await window.macbox.selectSite(siteId)
  }, { hidden: hiddenSiteIds, siteId: site.id })
  await page.reload()
  await page.waitForSelector('[data-testid="app-shell"]')
  const card = await waitForSelectedCard(page, resource, resource.keyword, deadline, requestTimeoutMs)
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
  const result = emptyResult(entry, context.run, startedAt)
  const deadline = started + context.options.sourceBudgetMs
  let isolated
  let app
  let childProcess
  const logs = []
  const addLog = (value) => {
    logs.push(sanitizeDiagnostic(value, 220))
    if (logs.length > 20) logs.shift()
  }
  const logFlushes = []
  const captureLogStream = (stream, name) => {
    let pending = ''
    const flush = () => {
      if (pending.trim()) addLog(`${name}: ${pending}`)
      pending = ''
    }
    stream?.on('data', (chunk) => {
      pending += chunk.toString()
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) addLog(`${name}: ${line}`)
    })
    stream?.on('end', flush)
    logFlushes.push(flush)
  }
  try {
    isolated = await prepareIsolatedState(context.input, entry)
    app = await electron.launch({
      args: [desktopRoot, `--user-data-dir=${isolated.userDataDir}`],
      env: {
        ...process.env,
        MACBOX_STATE_DIR: isolated.stateDir,
        MACBOX_DISABLE_AUTO_DEFAULTS: '1',
        ELECTRON_ENABLE_LOGGING: '1'
      },
      timeout: 30_000
    })
    childProcess = app.process()
    captureLogStream(childProcess.stdout, 'main-stdout')
    captureLogStream(childProcess.stderr, 'main-stderr')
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
    const spiderRuntime = ['jsSpider', 'androidSpider', 'pythonSpider'].includes(site.compatibility.kind)
    result.runtime = {
      kind: site.compatibility.kind,
      capabilities: site.capabilities.operations,
      searchable: site.searchable,
      spiderEnabled: site.spiderEnabled === true,
      runtimeAuthorized: spiderRuntime ? site.spiderEnabled === true : undefined,
      sensitiveRuleInput: site.compatibility.kind === 'jsSpider' ? isolated.sensitiveRuleInputs.has(site.id) : undefined,
      kindMatchesInput: site.compatibility.kind === entry.kind
    }
    if (site.compatibility.kind === 'unsupported') {
      result.runtime.unsupportedCode = site.compatibility.reason.code
      skipStages(result, 'declared-unsupported')
      return result
    }
    if (site.compatibility.kind === 'androidSpider' && !context.input.builtinMatrix) {
      skipStages(result, 'android-jar-not-run')
      return result
    }
    if (spiderRuntime && site.spiderEnabled !== true) {
      skipStages(result, 'unauthorized-runtime')
      return result
    }
    if (site.compatibility.kind === 'jsSpider' && isolated.sensitiveRuleInputs.has(site.id)) {
      skipStages(result, 'sensitive-rule-input-not-run')
      return result
    }
    result.executed = true
    const runtimeAuthorized = site.spiderEnabled === true
    const available = (operation) => {
      const support = site.capabilities.operations[operation]
      return support === 'supported' || (support === 'runtime-dependent' && runtimeAuthorized)
    }

    if (available('categories')) {
      const response = await callIpc(result, 'categories', deadline, context.options.requestTimeoutMs,
        () => page.evaluate((siteId) => window.macbox.cmsCategories(siteId), site.id),
        (items) => ({
          status: items.length > 0 ? 'ok' : 'empty',
          categoryCount: items.length,
          categories: items.slice(0, 30).map((item) => ({ name: sanitizeDiagnostic(item.name, 100) }))
        }))
      if (response.stage.status === 'ok') addClassification(result, 'categories-ok')
      if (response.stage.status === 'empty') addClassification(result, 'empty-upstream-content')
    } else skipStagesAfterBootstrap(result, 'categories', 'declared-unsupported')

    let browseItems = []
    if (available('browse')) {
      const response = await callIpc(result, 'browse', deadline, context.options.requestTimeoutMs,
        () => page.evaluate((query) => window.macbox.cmsVideos(query), { siteId: site.id, page: 1 }),
        (pageValue) => ({
          status: pageValue.items.length > 0 ? 'ok' : 'empty',
          itemCount: pageValue.items.length,
          page: pageValue.page,
          pageCount: pageValue.pageCount,
          ...(pageValue.total === undefined ? {} : { total: pageValue.total }),
          categoryFilterUnsupported: pageValue.categoryFilterUnsupported === true
        }))
      browseItems = response.value?.items ?? []
      if (response.stage.status === 'ok') addClassification(result, 'browse-ok')
      if (response.stage.status === 'empty') addClassification(result, 'empty-upstream-content')
    } else skipStagesAfterBootstrap(result, 'browse', 'declared-unsupported')

    let searchItems = []
    let selectedSearchKeyword
    if (entry.test?.search === 'skip') {
      skipStagesAfterBootstrap(result, 'search', 'matrix-not-requested')
    } else if (available('search')) {
      const searchStarted = Date.now()
      const keywords = entry.test
        ? entry.test.selection.keywords.slice()
        : browseItems[0]?.name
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
          attempts.push({
            keyword: sanitizeDiagnostic(keyword, 200),
            status: 'failed',
            durationMs: Date.now() - attemptStarted,
            error: diagnostic
          })
          addClassification(result, diagnostic.code)
          if (error instanceof StageTimeout || isSourceStoppingError(diagnostic)) {
            result.stages.search = {
              status: 'failed', attempts, durationMs: Date.now() - searchStarted, support: 'available'
            }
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
    } else skipStagesAfterBootstrap(result, 'search', 'declared-unsupported')

    const resourceOrigin = entry.test?.selection.origin ?? (browseItems.length > 0 ? 'browse' : 'search')
    const candidates = resourceOrigin === 'browse' ? browseItems : searchItems
    const titleIncludes = entry.test?.selection.titleIncludes
    const selectedResource = candidates.find((item) => !titleIncludes || String(item.name).includes(titleIncludes))
    if (!selectedResource) {
      for (const name of ['detail', 'playbackResolve', 'playbackStart']) {
        result.stages[name] = { status: 'not-run', reason: titleIncludes ? 'matrix-resource-not-found' : 'no-browse-or-search-resource' }
      }
      return result
    }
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
      result.playback.actual = { formatKind: selected.resource.formatKind, isLive: false, officialPreview: false }
      result.stages.playbackResolve = {
        status: 'direct-ready',
        ipcRequired: false,
        resource: selected.resource,
        durationMs: 0
      }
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
          temporaryPlaybackCreated: Boolean(playback.temporaryPlayback),
          mediaUrlRecorded: false
        }))
      if (response.stage.status === 'ok') {
        result.playback.actual = {
          formatKind: response.value.format?.kind,
          isLive: response.value.isLive === true,
          officialPreview: Boolean(response.value.officialPreviewNotice)
        }
        addClassification(result, 'playback-resolve-ok')
        mayStart = true
        if (response.value.temporaryPlayback) {
          // The isolated run has no credentials and never requests a temporary copy.
          await page.evaluate((id) => window.macbox.cloudCleanupTemporaryPlayback(id), response.value.temporaryPlayback.sessionID)
            .catch(() => undefined)
        }
      } else {
        addClassification(result, 'playback-resolve-failed')
      }
    }
    if (!mayStart) {
      result.stages.playbackStart = { status: 'not-run', reason: 'playback-resolve-failed' }
      return result
    }

    const startStarted = Date.now()
    const playbackHttpResponses = []
    try {
      const media = await verifyPlaybackStart(page, app, isolated, site, detail, selected, {
        title: sanitizeDiagnostic(selectedResource.name, 200),
        origin: resourceOrigin,
        keyword: selectedSearchKeyword
      }, deadline, context.options.requestTimeoutMs, playbackHttpResponses)
      result.stages.playbackStart = {
        status: 'started',
        durationMs: Date.now() - startStarted,
        media,
        httpResponses: playbackHttpResponses
      }
      addClassification(result, 'playback-started')
    } catch (error) {
      const timedOut = error instanceof StageTimeout
      const engineFailed = error?.playbackEngineFailed === true
      const diagnostic = timedOut
        ? { code: 'playback-start-not-verified', signature: 'playback-start-not-verified', message: sanitizeDiagnostic(error) }
        : classifyPlaybackStartFailure(error, playbackHttpResponses)
      result.stages.playbackStart = {
        status: timedOut ? 'not-verified' : 'failed',
        durationMs: Date.now() - startStarted,
        error: diagnostic,
        httpResponses: playbackHttpResponses
      }
      addClassification(result, engineFailed ? 'playback-engine-failed' : 'playback-start-not-verified')
      if (selected.resource.resolution === 'deferred') addClassification(result, 'playback-resolve-only')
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
    if (app) {
      await Promise.race([app.close().catch((error) => addLog(error)), new Promise((resolve) => setTimeout(resolve, 5000))])
      if (childProcess?.exitCode === null && childProcess?.signalCode === null) childProcess.kill('SIGTERM')
    }
    for (const flush of logFlushes) flush()
    result.logs = logs.slice(-12)
    result.finishedAt = new Date().toISOString()
    result.durationMs = Date.now() - started
    if (isolated) await fs.rm(isolated.root, { recursive: true, force: true }).catch(() => undefined)
  }
}

function skipStagesAfterBootstrap(result, name, reason) {
  result.stages[name] = { status: 'skipped', skipReason: reason, executed: false, notAPass: true }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }
  if (!options.outputDir) options.outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-source-test-matrix-'))
  await fs.mkdir(options.outputDir, { recursive: true })
  const existing = await fs.readdir(options.outputDir)
  if (existing.length > 0) throw new Error(`Output directory is not empty: ${options.outputDir}`)
  await fs.access(path.join(desktopRoot, 'out/main/index.js'))
  const core = loadCoreModules()
  let input
  let inputSha256
  let manifestSha256
  let seedRoot
  const extraInputs = []
  if (options.builtinMatrix) {
    const prepared = await prepareBuiltinMatrixInput(options.outputDir, core)
    input = prepared.input
    manifestSha256 = prepared.manifestSha256
    seedRoot = prepared.seedRoot
  } else {
    input = JSON.parse(await fs.readFile(options.input, 'utf8'))
    validateAuditInput(input)
    inputSha256 = await fileDigest(options.input)
    // Checked one after another, so each extra input is compared with the earlier ones.
    for (const file of options.extraInputs) {
      const extra = JSON.parse(await fs.readFile(file, 'utf8'))
      validateExtraInput(extra, input, extraInputs)
      extraInputs.push({ file, input: extra, sha256: await fileDigest(file) })
    }
  }
  const allEntries = [...input.auditEntries, ...extraInputs.flatMap((extra) => extra.input.entries)]
  const selectedIds = new Set(options.sampleIds)
  const unknownIds = [...selectedIds].filter((id) => !allEntries.some((entry) => entry.sampleId === id))
  if (unknownIds.length > 0) throw new Error(`Unknown sample IDs: ${unknownIds.join(', ')}`)
  const entries = selectedIds.size > 0
    ? allEntries.filter((entry) => selectedIds.has(entry.sampleId))
    : allEntries
  await fs.mkdir(path.join(options.outputDir, 'entries'))
  await fs.mkdir(path.join(options.outputDir, 'fixtures'))
  const stateFile = path.join(input.stateDir, 'desktop-state.json')
  const stateDigestBefore = await fileDigest(stateFile)
  const code = await gitMetadata()
  const run = {
    command: ['node', 'desktop/scripts/source-audit-runner.mjs', ...process.argv.slice(2)],
    code,
    suite: options.builtinMatrix ? 'builtin-matrix' : 'fixed-source-audit',
    seed: input.seed,
    inputSha256,
    manifestSha256,
    extraInputs: extraInputs.map((extra) => ({
      cohort: extra.input.cohort,
      file: extra.file,
      sha256: extra.sha256,
      selection: sanitizeDiagnostic(extra.input.selection ?? '', 300),
      units: countUnits(extra.input.entries)
    })),
    mainAtSampling: input.mainAtSampling,
    isolatedAuditAuthorization: input.isolatedAuditAuthorization === true,
    selection: selectedIds.size > 0 ? { sampleIds: [...selectedIds] } : { allEntries: true },
    concurrency: options.concurrency,
    requestTimeoutMs: options.requestTimeoutMs,
    sourceBudgetMs: options.sourceBudgetMs,
    stateIsolation: options.builtinMatrix
      ? 'fresh preset seed; temporary desktop-state.json and Electron profile per source; only the current Spider authorized; no credentials copied'
      : 'temporary desktop-state.json only; all sites hidden during IPC; separate Electron user-data-dir; no credentials copied'
  }
  const context = { input, options, run, describePlaybackResource: core.describePlaybackResource }
  const results = new Array(entries.length)
  let cursor = 0
  let writeQueue = Promise.resolve()
  const jsonlPath = path.join(options.outputDir, 'results.jsonl')
  const worker = async () => {
    while (cursor < entries.length) {
      const index = cursor
      cursor += 1
      const entry = entries[index]
      console.log(`[audit] start ${entry.sampleId} ${entry.cohort} ${entry.kind}`)
      const result = await auditEntry(entry, context)
      if (entry.test) {
        const failures = core.sourceTestFailures(entry.test, result)
        result.matrix = { passed: failures.length === 0, failures }
      }
      results[index] = result
      const serialized = JSON.stringify(result)
      writeQueue = writeQueue.then(async () => {
        await fs.writeFile(path.join(options.outputDir, 'entries', `${entry.sampleId}.json`), JSON.stringify(result, null, 2))
        await fs.appendFile(jsonlPath, `${serialized}\n`)
      })
      await writeQueue
      for (const [name, stage] of Object.entries(result.stages)) {
        const diagnostics = [
          { error: stage?.error, suffix: '' },
          ...(stage?.attempts ?? []).map((attempt, index) => ({ error: attempt.error, suffix: `-attempt-${index + 1}` }))
        ]
        for (const { error, suffix } of diagnostics) {
          if (error?.code !== 'parse-or-contract-failure') continue
          const fixture = {
            schemaVersion: 1,
            sampleId: entry.sampleId,
            sourceId: entry.sourceId,
            stage: name,
            error,
            note: 'Sanitized IPC diagnostic only; no response body, URL, query or credentials retained.',
            result: `../entries/${entry.sampleId}.json`
          }
          await fs.writeFile(path.join(options.outputDir, 'fixtures', `${entry.sampleId}-${name}${suffix}.json`), JSON.stringify(fixture, null, 2))
        }
      }
      console.log(`[audit] done ${entry.sampleId} ${result.matrix ? (result.matrix.passed ? 'PASS' : `FAIL:${result.matrix.failures.join(',')}`) : result.classifications.join(',') || 'no-classification'} ${result.durationMs}ms`)
    }
  }
  await Promise.all(Array.from({ length: Math.min(options.concurrency, entries.length) }, worker))
  await writeQueue
  const stateDigestAfter = await fileDigest(stateFile)
  if (stateDigestAfter !== stateDigestBefore) throw new Error('Input state changed during the audit; refusing to certify isolation')
  const summary = input.builtinMatrix ? {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    run,
    passed: results.every((result) => result.matrix?.passed === true),
    resultCount: results.length,
    passedCount: results.filter((result) => result.matrix?.passed === true).length,
    inputStateSha256: stateDigestBefore,
    inputStateUnchanged: true,
    resultsJsonl: jsonlPath,
    note: 'Every entry requires real HTML5 playback. Skips, empty required searches, format mismatches and resolve-only results are failures.',
    results: results.map((result) => ({
      id: result.sampleId,
      sourceKey: entries.find((entry) => entry.sampleId === result.sampleId)?.test.sourceKey,
      kind: result.runtime?.kind,
      passed: result.matrix?.passed === true,
      failures: result.matrix?.failures ?? ['matrix-not-evaluated'],
      actual: result.playback?.actual,
      stages: Object.fromEntries(Object.entries(result.stages).map(([name, stage]) => [name, stage.status]))
    }))
  } : summarizeAuditResults(results, {
    run,
    isolatedAuditAuthorization: run.isolatedAuditAuthorization,
    resultCount: results.length,
    inputStateSha256: stateDigestBefore,
    inputStateUnchanged: true,
    resultsJsonl: jsonlPath
  })
  const summaryPath = path.join(options.outputDir, 'summary.json')
  await fs.writeFile(summaryPath, JSON.stringify(summary, null, 2))
  if (seedRoot) await fs.rm(seedRoot, { recursive: true, force: true })
  if (input.builtinMatrix && !summary.passed) process.exitCode = 1
  console.log(`[audit] complete ${results.length} results; summary=${summaryPath}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`[audit] FATAL ${sanitizeDiagnostic(error)}`)
    process.exitCode = 1
  })
}
