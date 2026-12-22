#!/usr/bin/env node
/**
 * Explicitly authorized real 4K progress-seek smoke for one exact current file.
 * After genuine startup, use the production progress slider to move beyond two
 * minutes, then verify displayed time, decoded dimensions and fresh media bytes.
 * Any newly created temporary copy is cleaned through its opaque main-owned
 * session, including failure paths. No credential, signed URL, QR payload or
 * response body is printed.
 *
 * MACBOX_CLOUD_TEST_PROFILE=/path/to/profile node scripts/verify-cloud-4k-playback.mjs aliyun
 * MACBOX_CLOUD_TEST_PROFILE=/path/to/profile node scripts/verify-cloud-4k-playback.mjs quark
 * Only the exact selected fixture is authorized for temporary-copy playback.
 */
import { _electron as electron } from 'playwright-core'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const provider = process.argv[2] || 'aliyun'
const targets = {
  aliyun: {
    title: '周杰伦 4K修复MV', source: '阿里云盘', episode: '米兰的小铁匠 4K',
    episodeTitle: '【TG·CH】周杰伦 - 米兰的小铁匠 4K修复版.mp4', size: 946510345,
    duration: 240,
    rawURL: `wogg://aliyun/eeH34CAmLaT/644d5db02960e23c6a444a84a7eb4b452572d1bc?${new URLSearchParams({ name: '【TG·CH】周杰伦 - 米兰的小铁匠 4K修复版.mp4', drive: '461867512' })}`
  },
  quark: {
    title: '灵笼：落子无悔', source: '夸克网盘', episode: '灵笼_落子无悔_4K_H.264',
    episodeTitle: '灵笼_落子无悔_4K_H.264.mp4', size: 834494260,
    duration: 1048,
    // Public metadata reports a 3840×1634 H.264 MP4, 1048 seconds and 834 MB.
    // The public file token is intentionally not embedded: playback refreshes it.
    rawURL: `wogg://quark/67c92a49724e/be418b9d29144422bc9ddf2c6dea99f4?${new URLSearchParams({ token: 'refresh-required', pdir: '5de1d3e6b50a4ad5b86cb53a13d7fec8', name: '灵笼_落子无悔_4K_H.264.mp4' })}`
  }
}
const target = targets[provider]
if (!target) throw new Error('Usage: node scripts/verify-cloud-4k-playback.mjs aliyun|quark')
const profile = process.env.MACBOX_CLOUD_TEST_PROFILE || process.env.MACBOX_ALIYUN_TEST_PROFILE
if (!profile) throw new Error('MACBOX_CLOUD_TEST_PROFILE is required')
const screenshotDir = process.env.MACBOX_CLOUD_SCREENSHOT_DIR || await fs.mkdtemp(path.join(os.tmpdir(), `macbox-${provider}-4k-`))
const playbackTimeoutMs = Number(process.env.MACBOX_CLOUD_PLAYBACK_TIMEOUT_MS || 600_000)
if (!Number.isSafeInteger(playbackTimeoutMs) || playbackTimeoutMs < 130_000) throw new Error('MACBOX_CLOUD_PLAYBACK_TIMEOUT_MS must be at least 130000')
await fs.mkdir(screenshotDir, { recursive: true })

let app
let page
let temporarySessionID
let temporaryFileID
let cleanupCompleted = false
let lastVideoTime = 0
let mediaBytesAfter120 = 0
let totalMediaBytes = 0
const requestKinds = new Map()
const mediaSegments = []
const mediaNetworkFailures = []
const mediaResponses = []
const originalByteTotals = []
const safeError = (error) => error instanceof Error ? error.message : String(error)
const timeLabelSeconds = (label) => {
  const parts = String(label ?? '').trim().split(':')
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !/^\d+$/.test(part))) return Number.NaN
  return parts.reduce((total, part) => total * 60 + Number(part), 0)
}
const videoEvidence = () => page.evaluate(() => {
  const video = document.querySelector('video[data-engine="html5"]')
  return {
    currentTime: video?.currentTime ?? null,
    duration: video && Number.isFinite(video.duration) ? video.duration : null,
    readyState: video?.readyState ?? null,
    networkState: video?.networkState ?? null,
    mediaErrorCode: video?.error?.code ?? null,
    paused: video?.paused ?? null,
    ended: video?.ended ?? null,
    videoWidth: video?.videoWidth ?? null,
    videoHeight: video?.videoHeight ?? null,
    playbackRate: video?.playbackRate ?? null,
    bufferedEnd: video ? Array.from({ length: video.buffered.length }, (_, index) => video.buffered.end(index)).reduce((latest, end) => Math.max(latest, end), 0) : null,
    droppedVideoFrames: video?.getVideoPlaybackQuality?.().droppedVideoFrames ?? null,
    totalVideoFrames: video?.getVideoPlaybackQuality?.().totalVideoFrames ?? null,
    seekCount: window.__macboxCloud4kAudit?.seekCount ?? null,
    maxObservedTime: window.__macboxCloud4kAudit?.maxCurrentTime ?? null
  }
})

async function readbackTemporaryCopy() {
  if (!app || !temporaryFileID) throw new Error('No new copy ID is available for readback')
  // Verification-only code stays in main. It decrypts the existing isolated
  // credential through the production store and returns booleans, never tokens.
  return app.evaluate(async ({ safeStorage }, input) => {
    const nodePath = process.getBuiltinModule('node:path')
    const { createRequire } = process.getBuiltinModule('node:module')
    const require = createRequire(nodePath.join(input.root, 'package.json'))
    const compiler = require('typescript')
    // Transpile only the app's own TS inside the existing Electron main process.
    const extensions = require.extensions
    const oldTS = extensions['.ts']
    extensions['.ts'] = (module, filename) => {
      const source = require('node:fs').readFileSync(filename, 'utf8')
      const output = compiler.transpileModule(source, { compilerOptions: { module: compiler.ModuleKind.CommonJS, target: compiler.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
      module._compile(output, filename)
    }
    try {
      const { EncryptedFileCredentialStore } = require(nodePath.join(input.root, 'src/main/secureCredentialStore.ts'))
      const { AliyunAuthService } = require(nodePath.join(input.root, 'src/core/aliyunAuth.ts'))
      const store = new EncryptedFileCredentialStore(nodePath.join(input.profile, 'credentials'), {
        isAvailable: () => safeStorage.isEncryptionAvailable(),
        encrypt: (plainText) => safeStorage.encryptString(plainText),
        decrypt: (encrypted) => safeStorage.decryptString(Buffer.from(encrypted))
      })
      const credentials = await new AliyunAuthService({ credentialStore: store }).loadStoredCredentials()
      if (!credentials) throw new Error('Aliyun credentials unavailable for readback')
      const post = async (pathname, body) => {
        const response = await fetch(`https://api.alipan.com${pathname}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${credentials.accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        })
        if (!response.ok) throw new Error(`Readback HTTP ${response.status}`)
        return response.json()
      }
      const [exact, root, trash] = await Promise.all([
        post('/v2/file/get', { drive_id: credentials.defaultDriveID, file_id: input.fileID }).then((value) => ({ status: 200, value }), (error) => ({ status: Number(error.message.replace(/\D/g, '')) || 0 })),
        post('/adrive/v3/file/list', { drive_id: credentials.defaultDriveID, parent_file_id: 'root', limit: 100, order_by: 'updated_at', order_direction: 'DESC' }),
        post('/adrive/v3/file/list', { drive_id: credentials.defaultDriveID, parent_file_id: 'root', trashed: true, limit: 100, order_by: 'updated_at', order_direction: 'DESC' })
      ])
      const contains = (listing) => Array.isArray(listing?.items) && listing.items.some((item) => item.file_id === input.fileID)
      return {
        exactState: exact.status === 404 ? 'notFound' : exact.value?.trashed === true ? 'trashed' : exact.value ? 'stillPresent' : 'unavailable',
        rootResidual: contains(root), trashResidual: contains(trash)
      }
    } finally {
      if (oldTS) extensions['.ts'] = oldTS
      else delete extensions['.ts']
    }
  }, { root, profile, fileID: temporaryFileID })
}

async function cleanupTemporaryCopy(reason) {
  if (!page || !temporarySessionID || cleanupCompleted) return undefined
  const result = await page.evaluate(async (sessionID) => window.macbox.cloudCleanupTemporaryPlayback(sessionID), temporarySessionID)
  if (!['trashed', 'deleted', 'notFound'].includes(result.state)) throw new Error('Unexpected cleanup state')
  if (result.fileID !== temporaryFileID) throw new Error('Cleanup returned a different file ID')
  const readback = provider === 'aliyun' ? await readbackTemporaryCopy() : undefined
  if (readback && (!['trashed', 'notFound'].includes(readback.exactState) || readback.rootResidual || readback.trashResidual)) {
    throw new Error(`Cleanup readback failed: ${JSON.stringify(readback)}`)
  }
  cleanupCompleted = true
  console.log(`${provider.toUpperCase()}_CLEANUP ${JSON.stringify({ reason, state: result.state, readback })}`)
  return result
}

try {
  app = await electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    cwd: root,
    env: { ...process.env, MACBOX_STATE_DIR: profile },
    timeout: 30_000
  })
  page = await app.firstWindow({ timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.setBackgroundThrottling(false)
  })
  const loginButton = page.getByTestId('open-cloud-login')
  await loginButton.waitFor({ timeout: 20_000 })
  await page.waitForFunction((providerKind) => {
    const text = document.querySelector('[data-testid="open-cloud-login"]')?.textContent ?? ''
    return text.includes('已登录') && text.includes(providerKind === 'quark' ? '夸克' : '阿里云盘')
  }, provider, { timeout: 20_000 })

  await page.evaluate(() => window.macbox.updatePlaybackPreferences({ playbackRate: 1 }))

  const repositoryID = await page.evaluate(async () => {
    const bootstrap = await window.macbox.bootstrap()
    return bootstrap.sites.find((site) => site.compatibility.kind === 'woggCloud')?.id
  })
  if (!repositoryID) throw new Error('Wogg site is missing')

  // Fix only the already-verified public catalog entry. Cloud authentication,
  // exact-file lookup/copy, playback URL resolution and cleanup remain real.
  await app.evaluate(({ ipcMain }, fixture) => {
    const replace = (channel, value) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async () => ({ ok: true, value }))
    }
    const summary = { id: fixture.id, name: fixture.title, remarks: '4K' }
    replace('macbox:cms:search-scoped', {
      items: [{ ...summary, searchKey: fixture.id, sourceId: fixture.repositoryID, sourceName: '已核实固定目录', repositoryId: fixture.repositoryID, repositoryName: '玩偶哥哥' }],
      page: 1, pageCount: 1, total: 1, limit: 20, failures: [], searchedRepositoryCount: 1
    })
    replace('macbox:cms:detail', {
      summary,
      playSources: [{ id: 'cloud', name: fixture.source, episodes: [{ id: fixture.id, title: fixture.episodeTitle, rawURL: fixture.rawURL }] }]
    })
  }, { id: `fixed-${provider}-4k-${Date.now()}`, repositoryID, ...target })

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  cdp.on('Network.requestWillBeSent', (event) => {
    try {
      const parsed = new URL(event.request.url)
      if (parsed.protocol !== 'https:') return
      const pathname = parsed.pathname
      if (/\.m3u8$/i.test(pathname)) requestKinds.set(event.requestId, 'playlist')
      if (event.type === 'Media' || /\.(ts|m4s|mp4|aac)$/i.test(pathname) || /\/(segment|seg)[-_/]/i.test(pathname)) {
        const match = pathname.match(/(?:segment|seg|chunk)?[-_]?(\d+)\.[a-z0-9]+$/i)
        mediaSegments.push({ sequence: match ? Number(match[1]) : null, videoTime: lastVideoTime })
        requestKinds.set(event.requestId, 'media')
      }
    } catch { /* Never echo a URL. */ }
  })
  cdp.on('Network.dataReceived', (event) => {
    if (requestKinds.get(event.requestId) !== 'media') return
    totalMediaBytes += event.dataLength
    if (lastVideoTime > 120) mediaBytesAfter120 += event.dataLength
  })
  cdp.on('Network.loadingFailed', (event) => {
    if (requestKinds.get(event.requestId) === 'media') mediaNetworkFailures.push({ error: event.errorText, canceled: event.canceled === true })
  })
  cdp.on('Network.responseReceived', (event) => {
    if (requestKinds.get(event.requestId) !== 'media') return
    try {
      const headers = Object.fromEntries(Object.entries(event.response.headers).map(([key, value]) => [key.toLowerCase(), String(value)]))
      const rangeTotal = Number(headers['content-range']?.match(/\/(\d+)$/)?.[1])
      const fullLength = event.response.status === 200 ? Number(headers['content-length']) : null
      const total = Number.isSafeInteger(rangeTotal) && rangeTotal > 0 ? rangeTotal : fullLength
      mediaResponses.push({ status: event.response.status, total: Number.isSafeInteger(total) ? total : null })
      if (Number.isSafeInteger(total) && total > 0) originalByteTotals.push(total)
    } catch { /* Never echo a signed media URL. */ }
  })

  await page.getByTestId('site-wogg').click()
  const input = page.getByTestId('search-input')
  await input.fill('4K')
  await input.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="video-card"]').length > 0 || document.querySelector('[data-testid="list-error"]'), undefined, { timeout: 45_000 })
  const cards = page.getByTestId('video-card')
  const count = await cards.count()
  let targetCard = -1
  for (let index = 0; index < count; index += 1) {
    const text = await cards.nth(index).innerText()
    if (text.includes(target.title) && text.includes('玩偶哥哥')) { targetCard = index; break }
  }
  if (targetCard < 0) throw new Error(`Exact ${target.title} Wogg card was not found`)
  const cardRepositoryID = await cards.nth(targetCard).getAttribute('data-repository-id')
  const selectedSiteID = await page.evaluate(async () => (await window.macbox.bootstrap()).selectedSiteId)
  console.log(`${provider.toUpperCase()}_FIXTURE ${JSON.stringify({ cardRepositoryID, selectedSiteID })}`)
  await cards.nth(targetCard).focus()
  await cards.nth(targetCard).press('Enter')
  await page.getByTestId('detail-view').waitFor({ timeout: 20_000 })
  const tabs = page.getByTestId('source-tab')
  await tabs.first().waitFor({ timeout: 60_000 })
  let sourceIndex = -1
  for (let index = 0; index < await tabs.count(); index += 1) {
    if ((await tabs.nth(index).innerText()).includes(target.source)) { sourceIndex = index; break }
  }
  if (sourceIndex < 0) throw new Error(`${target.source} source is missing`)
  await tabs.nth(sourceIndex).click()
  const episodes = page.getByTestId('episode-button')
  await episodes.first().waitFor({ timeout: 30_000 })
  let episodeIndex = -1
  for (let index = 0; index < await episodes.count(); index += 1) {
    if ((await episodes.nth(index).innerText()).includes(target.episode)) { episodeIndex = index; break }
  }
  if (episodeIndex < 0) throw new Error(`Exact episode containing ${target.episode} was not found`)
  const selectedEpisode = await episodes.nth(episodeIndex).innerText()
  await page.evaluate(() => {
    window.__macboxCloud4kAudit = { seekCount: 0, maxCurrentTime: 0 }
    const auditVideo = (event) => {
      if (event.target?.tagName !== 'VIDEO') return
      const video = event.target
      const audit = window.__macboxCloud4kAudit
      audit.maxCurrentTime = Math.max(audit.maxCurrentTime, Number.isFinite(video.currentTime) ? video.currentTime : 0)
      if (event.type === 'seeking') audit.seekCount += 1
    }
    document.addEventListener('seeking', auditVideo, true)
    document.addEventListener('timeupdate', auditVideo, true)
  })
  await episodes.nth(episodeIndex).click()
  await page.getByTestId('player-view').waitFor({ timeout: 20_000 })

  // Aliyun must stop at display-only consent. No temporary session or media
  // playback may exist before this real production confirmation click.
  let confirmedName = target.episodeTitle
  if (provider === 'aliyun') {
    const confirmation = page.getByTestId('transfer-confirmation')
    await Promise.race([
      confirmation.waitFor({ state: 'attached', timeout: 180_000 }),
      page.locator('.player-status-overlay.error').waitFor({ timeout: 180_000 })
    ])
    if (await confirmation.count() === 0) throw new Error(`Playback resolution failed: ${await page.getByTestId('player-status').innerText()}`)
    await confirmation.waitFor({ state: 'attached', timeout: 5_000 })
    if (await page.getByTestId('temporary-playback').count() !== 0) throw new Error('A copy appeared before confirmation')
    const mediaStartedBeforeConfirmation = await page.evaluate(() => {
      const video = document.querySelector('video[data-engine="html5"]')
      // The player shell may render an inert black video element behind the
      // consent dialog. Forbid an actual source or activity, not the element.
      return Boolean(video && (
        video.currentSrc || video.srcObject || video.readyState > 0 ||
        video.networkState > 0 || !video.paused || video.currentTime > 0
      ))
    })
    if (mediaStartedBeforeConfirmation) throw new Error('Media loaded before confirmation')
    confirmedName = await page.getByTestId('transfer-file-name').innerText()
    const confirmedSize = await page.getByTestId('transfer-file-size').innerText()
    if (confirmedName !== target.episodeTitle || !confirmedSize.includes(target.size.toLocaleString('zh-CN'))) {
      throw new Error('Confirmation did not show the exact authorized filename and size')
    }
    console.log(`ALIYUN_CONFIRMATION_PRESENTED ${JSON.stringify({ confirmedName, exactSize: target.size, temporaryCopy: false })}`)
    await page.getByTestId('confirm-aliyun-transfer').click()
    console.log('ALIYUN_PRODUCTION_CONFIRMATION_CLICKED')
  }

  // Use the actual network path without artificial throttling; never seek.
  const temporary = page.getByTestId('temporary-playback')
  await Promise.race([
    temporary.waitFor({ state: 'attached', timeout: 180_000 }),
    page.locator('.player-status-overlay.error').waitFor({ timeout: 180_000 })
  ])
  if (await temporary.count() === 0) throw new Error(`Media startup failed: ${await page.getByTestId('player-status').innerText()}`)
  temporarySessionID = await temporary.getAttribute('data-session-id')
  temporaryFileID = await temporary.getAttribute('data-temp-file-id')
  const temporaryProvider = await temporary.getAttribute('data-provider')
  const temporaryFileName = await temporary.getAttribute('data-file-name')
  const temporarySize = Number(await temporary.getAttribute('data-file-size'))
  const temporaryParent = await temporary.getAttribute('data-parent-id')
  const sourceFileID = new URL(target.rawURL).pathname.split('/').at(-1)
  if (!temporarySessionID || !temporaryFileID || temporaryFileID === sourceFileID || temporaryProvider !== provider || temporaryFileName !== target.episodeTitle || temporarySize !== target.size || temporaryParent !== 'root') {
    console.error(`${provider.toUpperCase()}_TEMPORARY_IDENTITY_MISMATCH ${JSON.stringify({
      hasSession: Boolean(temporarySessionID), hasNewFileID: Boolean(temporaryFileID), newCopy: temporaryFileID !== sourceFileID,
      providerMatched: temporaryProvider === provider, actualName: temporaryFileName, expectedName: target.episodeTitle,
      actualSize: temporarySize, expectedSize: target.size, actualParent: temporaryParent
    })}`)
    throw new Error('Temporary-copy provider, file identity, size or directory verification failed')
  }
  console.log(`${provider.toUpperCase()}_TEMPORARY_COPY_VERIFIED ${JSON.stringify({ exactName: confirmedName, size: temporarySize, parentID: temporaryParent, newCopy: true })}`)
  // Capture the session before media startup so a decoder/network failure still
  // has a live main-owned cleanup handle.
  await Promise.race([
    page.waitForFunction(() => {
      const video = document.querySelector('video[data-engine="html5"]')
      return Boolean(video && !video.paused && video.readyState >= 2 && video.currentTime > 1)
    }, undefined, { timeout: 180_000, polling: 250 }),
    page.locator('.player-status-overlay.error').waitFor({ timeout: 180_000 })
  ])
  if (await page.locator('.player-status-overlay.error').count()) {
    throw new Error(`Media startup failed: ${await page.getByTestId('player-status').innerText()}`)
  }
  const quality = await page.locator('.format-provider').innerText()
  const startedEvidence = await videoEvidence()
  console.log(`${provider.toUpperCase()}_STARTED ${JSON.stringify({ title: target.title, selectedEpisode, quality, temporaryCopy: Boolean(temporarySessionID), seeked: startedEvidence.seekCount !== 0 })}`)
  if (startedEvidence.seekCount !== 0) throw new Error('Unexpected seek before the explicit progress-slider interaction')

  // The owner explicitly accepts a real progress-slider jump instead of waiting
  // for two minutes of linear playback. Decode and receive new data after it.
  const seekTarget = Math.min(130, (startedEvidence.duration ?? 0) - 5)
  if (seekTarget <= 121) throw new Error('The selected media cannot seek beyond two minutes')
  const slider = page.getByTestId('seek-slider')
  const sliderBox = await slider.boundingBox()
  if (!sliderBox) throw new Error('Production progress slider is not visible')
  mediaBytesAfter120 = 0
  await slider.click({
    position: {
      x: Math.max(1, Math.min(sliderBox.width - 1, sliderBox.width * seekTarget / startedEvidence.duration)),
      y: sliderBox.height / 2
    }
  })
  await page.waitForFunction(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    return Boolean(video && video.currentTime > 121)
  }, undefined, { timeout: 30_000, polling: 100 })
  lastVideoTime = (await videoEvidence()).currentTime ?? 0
  console.log(`${provider.toUpperCase()}_PROGRESS_SEEK_CLICKED ${JSON.stringify({ requested: seekTarget, actual: lastVideoTime })}`)

  const deadline = Date.now() + playbackTimeoutMs
  let evidence
  let lastProgressAt = 0
  let resumedAfterSeek = false
  while (Date.now() < deadline) {
    evidence = await videoEvidence()
    if (Date.now() - lastProgressAt >= 30_000) {
      lastProgressAt = Date.now()
      console.log(`${provider.toUpperCase()}_PROGRESS ${JSON.stringify({ ...evidence, totalMediaBytes })}`)
    }
    if (typeof evidence.currentTime === 'number') lastVideoTime = evidence.currentTime
    if (evidence.paused && evidence.currentTime > 121 && !evidence.ended && !resumedAfterSeek) {
      await page.getByTestId('play-pause').click()
      resumedAfterSeek = true
      await new Promise((resolve) => setTimeout(resolve, 500))
      continue
    }
    if (evidence.paused && evidence.currentTime > 1) break
    if (evidence.currentTime > 121 && evidence.readyState >= 2 && !evidence.paused && evidence.videoWidth > 0 && evidence.videoHeight > 0 && mediaBytesAfter120 > 0 && originalByteTotals.includes(target.size) && Math.abs((evidence.duration ?? 0) - target.duration) <= 2) break
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  const is4K = Boolean(evidence && (evidence.videoWidth >= 3840 || evidence.videoHeight >= 2160))
  const laterSegments = mediaSegments.filter((segment) => segment.videoTime > 120)
  const sourceIdentityMatched = originalByteTotals.includes(target.size) && Math.abs((evidence?.duration ?? 0) - target.duration) <= 2
  const displayedTime = await page.getByTestId('current-time').textContent()
  const displayedSeconds = timeLabelSeconds(displayedTime)
  const passed = Boolean(
    evidence?.currentTime > 121 && evidence.duration > 121 && evidence.readyState >= 2 && !evidence.paused &&
    evidence.seekCount >= 1 && displayedSeconds > 121 && Math.abs(displayedSeconds - evidence.currentTime) < 2 &&
    is4K && mediaBytesAfter120 > 0 && evidence.playbackRate === 1 && sourceIdentityMatched
  )
  const result = {
    provider,
    acceptanceMode: 'progress-slider-seek',
    title: target.title,
    selectedEpisode,
    quality,
    ...evidence,
    displayedTime,
    is4K,
    mediaBytesAfter120,
    totalMediaBytes,
    laterSegmentCount: laterSegments.length,
    originalByteTotalCount: originalByteTotals.length,
    mediaNetworkFailures,
    mediaResponses,
    sourceIdentityMatched,
    realLogin: true,
    seeked: evidence?.seekCount !== 0,
    temporaryCopy: Boolean(temporarySessionID)
  }
  console.log(`${provider.toUpperCase()}_${passed ? '4K_FULL_PLAYBACK_PASSED' : '4K_FULL_PLAYBACK_FAILED'} ${JSON.stringify(result)}`)
  const screenshot = path.join(screenshotDir, `${provider}-4k-playback.png`)
  try {
    await page.screenshot({ path: screenshot, fullPage: true })
  } catch {
    await page.screenshot({ path: screenshot })
  }
  console.log(`SCREENSHOT ${screenshot}`)
  if (!passed) process.exitCode = 1
  await cleanupTemporaryCopy(passed ? '4k-playback-verified' : '4k-playback-failed')
} catch (error) {
  console.error(`${provider.toUpperCase()}_4K_ERROR ${safeError(error)}`)
  if (page) {
    const status = await page.getByTestId('player-status').innerText().catch(() => '')
    const evidence = await videoEvidence().catch(() => ({}))
    const cleanupMessages = await page.locator('.player-diagnostics-entry').filter({ hasText: '清理结果：' }).allInnerTexts().catch(() => [])
    console.error(`${provider.toUpperCase()}_FAILURE_STATE ${JSON.stringify({ status, evidence, cleanupMessages, mediaResponses, mediaNetworkFailures })}`)
    const failureShot = path.join(screenshotDir, `${provider}-4k-failure.png`)
    await page.screenshot({ path: failureShot, fullPage: true }).catch(() => undefined)
    console.error(`SCREENSHOT ${failureShot}`)
  }
  process.exitCode = 1
} finally {
  if (!temporarySessionID) console.log(`${provider.toUpperCase()}_CLEANUP_NOT_REQUIRED {"temporaryCopy":false}`)
  if (!cleanupCompleted && temporarySessionID) {
    try {
      await cleanupTemporaryCopy('finally-cleanup')
    } catch (error) {
      console.error(`${provider.toUpperCase()}_CLEANUP_FAILED ${safeError(error)}`)
      process.exitCode = 1
    }
  }
  if (app) await app.close().catch(() => undefined)
}
