#!/usr/bin/env node
/**
 * One explicitly authorized flow: JOJO 不灭钻石 episode 01 only.
 * Real UI playback -> one automatic temporary copy -> natural playback past
 * 120s with later media-segment evidence -> ordinary deletion of that new copy.
 * Signed URLs, tokens, cookies and QR data are never printed.
 */
import { _electron as electron } from 'playwright-core'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const profile = process.env.MACBOX_ALIYUN_TEST_PROFILE
if (!profile) throw new Error('MACBOX_ALIYUN_TEST_PROFILE is required')
let app
let page
let temporarySessionID
let temporaryFileID
let cleanupCompleted = false
let lastVideoTime = 0
let mediaBytesAfter120 = 0
let originalPlayback = false
let captureOriginalResponses = false
const originalByteTotals = []
const mediaSegments = []
const playlists = []
const requestKinds = new Map()

const safeError = (error) => error instanceof Error ? error.message : String(error)
const videoEvidence = () => page.evaluate(() => {
  const video = document.querySelector('video[data-engine="html5"]')
  return {
    currentTime: video?.currentTime ?? null,
    duration: video && Number.isFinite(video.duration) ? video.duration : null,
    readyState: video?.readyState ?? null,
    paused: video?.paused ?? null,
    ended: video?.ended ?? null,
    videoWidth: video?.videoWidth ?? null,
    videoHeight: video?.videoHeight ?? null
  }
})

async function cleanupTemporaryCopy(reason) {
  if (!page || !temporarySessionID || cleanupCompleted) return
  const result = await page.evaluate(async (sessionID) => {
    return window.macbox.cloudCleanupTemporaryPlayback(sessionID)
  }, temporarySessionID)
  if (result.fileID !== temporaryFileID) throw new Error('Cleanup returned a different file ID')
  cleanupCompleted = true
  console.log(`ALIYUN_TEMPORARY_COPY_CLEANED ${JSON.stringify({ reason, fileID: result.fileID, state: result.state })}`)
}

try {
  app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: root, timeout: 30_000 })
  page = await app.firstWindow({ timeout: 30_000 })
  const loginButton = page.getByTestId('open-cloud-login')
  await loginButton.waitFor({ timeout: 20_000 })
  await page.waitForFunction(() => (document.querySelector('[data-testid="open-cloud-login"]')?.getAttribute('title') ?? '').includes('阿里云盘已登录'), undefined, { timeout: 20_000 }).catch(async () => {
    const text = (await loginButton.getAttribute('title')) ?? ''
    throw new Error(`Encrypted Aliyun session did not survive restart; badge=${text}`)
  })
  const loginText = await loginButton.innerText()
  if (!loginText.includes('阿里云盘已登录')) throw new Error('Encrypted Aliyun session did not survive restart')

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  cdp.on('Network.requestWillBeSent', (event) => {
    try {
      const parsed = new URL(event.request.url)
      if (parsed.protocol !== 'https:') return
      const pathname = parsed.pathname
      if (/\.m3u8$/i.test(pathname)) {
        requestKinds.set(event.requestId, 'playlist')
      } else if (event.type === 'Media' || /\.(ts|m4s|mp4|aac)$/i.test(pathname) || /\/(segment|seg)[-_/]/i.test(pathname)) {
        const match = pathname.match(/(?:segment|seg|chunk)?[-_]?(\d+)\.[a-z0-9]+$/i)
        mediaSegments.push({ sequence: match ? Number(match[1]) : null, videoTime: lastVideoTime })
        requestKinds.set(event.requestId, 'media')
      }
    } catch { /* Never echo a URL. */ }
  })
  cdp.on('Network.dataReceived', (event) => {
    if (requestKinds.get(event.requestId) !== 'media') return
    if (lastVideoTime > 120) mediaBytesAfter120 += event.dataLength
  })
  cdp.on('Network.responseReceived', (event) => {
    if (requestKinds.get(event.requestId) !== 'media' || !captureOriginalResponses) return
    try {
      const headers = Object.fromEntries(Object.entries(event.response.headers).map(([key, value]) => [key.toLowerCase(), String(value)]))
      const rangeTotal = Number(headers['content-range']?.match(/\/(\d+)$/)?.[1])
      const fullLength = event.response.status === 200 ? Number(headers['content-length']) : null
      const total = Number.isSafeInteger(rangeTotal) && rangeTotal > 0 ? rangeTotal : fullLength
      if (Number.isSafeInteger(total) && total > 0) originalByteTotals.push(total)
    } catch { /* Never echo a signed media URL. */ }
  })
  cdp.on('Network.loadingFinished', async (event) => {
    if (requestKinds.get(event.requestId) !== 'playlist') return
    try {
      const response = await cdp.send('Network.getResponseBody', { requestId: event.requestId })
      const text = response.base64Encoded ? Buffer.from(response.body, 'base64').toString('utf8') : response.body
      const durations = [...text.matchAll(/#EXTINF:([0-9.]+)/g)].map((match) => Number(match[1]))
      const sequence = Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1] ?? 0)
      playlists.push({
        listedSegments: durations.length,
        listedDuration: durations.reduce((sum, value) => sum + value, 0),
        mediaSequence: Number.isFinite(sequence) ? sequence : 0,
        ended: text.includes('#EXT-X-ENDLIST')
      })
    } catch { /* Body may already have been evicted; playback evidence remains authoritative. */ }
  })

  await page.getByTestId('site-wogg').click()
  const input = page.getByTestId('search-input')
  await input.fill('不灭钻石')
  await input.press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="video-card"]')].some((card) => card.textContent?.includes('不灭钻石')), undefined, { timeout: 30_000 })
  const cards = page.getByTestId('video-card')
  const count = await cards.count()
  let target = -1
  for (let index = 0; index < count; index += 1) {
    if ((await cards.nth(index).innerText()).includes('JOJO的奇妙冒险 不灭钻石')) { target = index; break }
  }
  if (target < 0) throw new Error('The exact previously verified title was not found')
  await cards.nth(target).click()
  const episodes = page.locator('[data-testid="episode-button"][data-playable="true"]')
  await episodes.first().waitFor({ timeout: 60_000 })
  const detailTitle = await page.locator('.detail-title').innerText()
  const selectedEpisode = await episodes.first().innerText()
  const episodeCount = await episodes.count()
  if (detailTitle !== 'JOJO的奇妙冒险 不灭钻石' || !selectedEpisode.startsWith('01') || episodeCount !== 39) {
    throw new Error('Detail, episode or episode count differs from the authorized target')
  }
  await episodes.first().click()
  await page.locator('.format-provider').waitFor({ timeout: 60_000 })
  const initialRoute = {
    quality: await page.locator('.format-provider').innerText(),
    notice: await page.getByTestId('preview-notice').innerText().catch(() => ''),
    source: await page.evaluate(() => ({
      line: [...document.querySelectorAll('[data-testid="player-source-tab"]')].find((node) => node.classList.contains('active'))?.textContent?.trim(),
      episode: document.querySelector('[data-testid="player-episode-button"].active')?.textContent?.trim()
    }))
  }
  console.log(`ALIYUN_INITIAL_ROUTE ${JSON.stringify(initialRoute)}`)
  const offer = page.getByTestId('transfer-offer')
  await offer.waitFor({ timeout: 60_000 })
  const source = {
    shareID: await offer.getAttribute('data-share-id'),
    fileID: await offer.getAttribute('data-file-id'),
    driveID: await offer.getAttribute('data-drive-id'),
    fileName: await offer.getAttribute('data-file-name'),
    size: Number(await offer.getAttribute('data-file-size'))
  }
  if (source.fileName !== '01.mp4' || !Number.isSafeInteger(source.size) || source.size <= 0) {
    throw new Error('Source identity is not the authorized 01.mp4 file')
  }
  console.log(`ALIYUN_SOURCE_VERIFIED ${JSON.stringify({ detailTitle, selectedEpisode, episodeCount, ...source })}`)

  // Let the anonymous preview's initial play() settle before requesting the
  // automatic temporary-copy route; otherwise Chromium reports an expected
  // interruption as error.
  await page.waitForFunction(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    return Boolean(video && !video.paused && video.readyState >= 2 && video.currentTime > 1)
  }, undefined, { timeout: 60_000, polling: 250 })

  // Exclude anonymous-preview traffic from temporary-copy playback evidence.
  mediaSegments.length = 0
  playlists.length = 0
  originalByteTotals.length = 0
  mediaBytesAfter120 = 0
  originalPlayback = false
  // Keep the original byte stream loading naturally beyond the two-minute
  // boundary instead of allowing a fast local connection to buffer it all.
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 20, downloadThroughput: 750_000, uploadThroughput: 250_000
  })
  captureOriginalResponses = true
  await page.getByRole('button', { name: '完整播放需临时转存本集' }).click()
  console.log('ALIYUN_AUTOMATIC_TEMPORARY_COPY_REQUESTED')
  const temporary = page.getByTestId('temporary-playback')
  await page.waitForFunction(() => document.querySelector('[data-testid="player-view"]')?.getAttribute('data-resolving') === 'true')
  await Promise.race([
    temporary.waitFor({ timeout: 90_000 }),
    page.locator('.player-status-overlay.error').waitFor({ timeout: 90_000 })
  ])
  if (await temporary.count() === 0) {
    throw new Error(`Playback setup failed: ${await page.getByTestId('player-status').innerText()}`)
  }
  await temporary.waitFor({ timeout: 5_000 })
  if (await page.getByTestId('transfer-confirmation').count() !== 0) {
    throw new Error('Temporary playback unexpectedly required confirmation')
  }
  temporarySessionID = await temporary.getAttribute('data-session-id')
  temporaryFileID = await temporary.getAttribute('data-temp-file-id')
  const temporarySize = Number(await temporary.getAttribute('data-file-size'))
  const temporaryParent = await temporary.getAttribute('data-parent-id')
  if (!temporarySessionID || !temporaryFileID || temporaryFileID === source.fileID || temporarySize !== source.size || temporaryParent !== 'root') {
    throw new Error('Temporary-copy identity or directory verification failed')
  }
  console.log(`ALIYUN_TEMPORARY_COPY_VERIFIED ${JSON.stringify({ fileID: temporaryFileID, fileName: source.fileName, size: temporarySize, parentID: temporaryParent })}`)

  await page.waitForFunction(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    return Boolean(video && !video.paused && video.readyState >= 2 && video.currentTime > 1)
  }, undefined, { timeout: 60_000, polling: 250 })
  const quality = await page.locator('.format-provider').innerText()
  originalPlayback = quality.includes('原画')
  await page.evaluate(() => {
    const video = document.querySelector('video[data-engine="html5"]')
    if (!video) return
    const target = window
    target.__aliyunPlaybackEvents = []
    const record = (type, stack = null) => {
      target.__aliyunPlaybackEvents.push({
        type, currentTime: video.currentTime, paused: video.paused,
        hidden: document.hidden, focused: document.hasFocus(), stack
      })
    }
    for (const type of ['play', 'playing', 'pause', 'waiting', 'error']) {
      video.addEventListener(type, () => record(type))
    }
    const originalPause = video.pause
    video.pause = function (...args) {
      record('pause-call', new Error('pause instrumentation').stack)
      return originalPause.apply(this, args)
    }
  })
  console.log(`ALIYUN_TEMPORARY_PLAYBACK_STARTED ${JSON.stringify({ quality, originalPlayback, seeked: false })}`)

  const deadline = Date.now() + 180_000
  let evidence
  while (Date.now() < deadline) {
    evidence = await videoEvidence()
    if (typeof evidence.currentTime === 'number') lastVideoTime = evidence.currentTime
    if (evidence.paused && evidence.currentTime > 1 && evidence.currentTime <= 121) break
    if (
      evidence.currentTime > 121 &&
      evidence.readyState >= 2 &&
      !evidence.paused &&
      evidence.videoWidth > 0 &&
      evidence.videoHeight > 0 &&
      (originalPlayback
        ? mediaBytesAfter120 > 0 && originalByteTotals.includes(source.size)
        : mediaSegments.some((segment) => segment.videoTime > 120))
    ) break
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  const laterSegments = mediaSegments.filter((segment) => segment.videoTime > 120)
  const latestPlaylist = playlists.at(-1)
  const playbackEvents = await page.evaluate(() => window.__aliyunPlaybackEvents ?? [])
  const passed = Boolean(
    evidence?.currentTime > 121 && evidence.readyState >= 2 && !evidence.paused &&
    evidence.videoWidth > 0 && evidence.videoHeight > 0 &&
    (originalPlayback
      ? mediaBytesAfter120 > 0 && originalByteTotals.includes(source.size)
      : laterSegments.length > 0)
  )
  console.log(`${passed ? 'ALIYUN_OVER_TWO_MINUTES_PASSED' : 'ALIYUN_OVER_TWO_MINUTES_FAILED'} ${JSON.stringify({
    ...evidence,
    mediaSegmentCount: mediaSegments.length,
    laterSegmentCount: laterSegments.length,
    laterSegments: laterSegments.slice(0, 8),
    latestPlaylist,
    playbackEvents,
    originalPlayback,
    originalByteTotals,
    mediaBytesAfter120,
    is4K: Boolean(evidence && evidence.videoWidth >= 3840 && evidence.videoHeight >= 2160),
    realLogin: true,
    seeked: false,
    exactEpisode: '01'
  })}`)
  if (!passed) process.exitCode = 1
  await cleanupTemporaryCopy(passed ? 'playback-verified' : 'playback-failed')
} catch (error) {
  console.error(`ALIYUN_TEMPORARY_PLAYBACK_ERROR ${safeError(error)}`)
  process.exitCode = 1
} finally {
  if (!cleanupCompleted && temporarySessionID) {
    try {
      await cleanupTemporaryCopy('finally-cleanup')
    } catch (error) {
      console.error(`ALIYUN_TEMPORARY_CLEANUP_FAILED ${JSON.stringify({ fileID: temporaryFileID, error: safeError(error) })}`)
      process.exitCode = 1
    }
  }
  if (app) await app.close().catch(() => undefined)
}
