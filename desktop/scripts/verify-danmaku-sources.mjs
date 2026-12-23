#!/usr/bin/env node
/**
 * Danmaku source order, verified in an isolated app instance against the real
 * Bilibili public API and a stand-in dandanplay-compatible server on 127.0.0.1.
 * It never touches the user's state directory or the installed application.
 */
import { _electron as electron } from 'playwright-core'
import { createServer } from 'node:http'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-danmaku-sources-state-'))
const TOKEN = 'stand-in-access-token'

// A stand-in for a third-party danmaku server. It knows one title that
// Bilibili does not have as a licensed season.
let commentsAvailable = true
const seen = []
const standIn = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  seen.push(url.pathname)
  const json = (body, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }
  if (url.pathname === `/${TOKEN}/api/v2/search/anime`) {
    const keyword = url.searchParams.get('keyword') ?? ''
    const known = keyword.includes('斗罗大陆')
    return json({ errorCode: 0, success: true, errorMessage: '', animes: known ? [
      { animeId: 1, animeTitle: '斗罗大陆', type: 'tvseries', episodes: [{ episodeId: 101, episodeTitle: '第1集' }] }
    ] : [] })
  }
  if (url.pathname === `/${TOKEN}/api/v2/comment/101`) {
    if (!commentsAvailable) return json({ errorCode: 502, success: false, count: 0, comments: [] }, 502)
    response.writeHead(200, { 'content-type': 'application/xml' })
    return response.end('<i><d p="1,1,25,16777215,0,0,x,1">来自第三方接口的弹幕</d></i>')
  }
  json({ errorCode: 404, success: false }, 404)
})
await new Promise((resolve) => standIn.listen(0, '127.0.0.1', resolve))
const port = standIn.address().port

const app = await electron.launch({
  args: [root],
  env: { ...process.env, MACBOX_STATE_DIR: stateDir, MACBOX_DISABLE_AUTO_DEFAULTS: '1', ELECTRON_ENABLE_LOGGING: '1' },
  timeout: 30_000
})
const report = {}
let exitCode = 0
try {
  const page = await app.firstWindow({ timeout: 30_000 })
  const consoleErrors = []
  page.on('pageerror', (error) => consoleErrors.push(error.message))
  await page.waitForSelector('[data-testid="app-shell"]', { timeout: 20_000 })

  // 1. Bilibili alone: a title it does not have as a licensed season fails
  //    with Bilibili's own message, and no third-party server is contacted.
  await page.evaluate(() => window.macbox.updatePlaybackPreferences({ danmakuServers: [] }))
  const plain = (text) => text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  const bilibiliOnly = plain(await page.evaluate(() => window.macbox.danmakuLoad({ title: '斗罗大陆', episodeNumber: 1 })
    .then(() => 'resolved', (error) => String(error.message))))
  if (bilibiliOnly !== '未找到与“斗罗大陆”匹配的公开弹幕，可修改匹配关键词') throw new Error(`unexpected Bilibili-only message: ${bilibiliOnly}`)
  report.bilibiliOnly = bilibiliOnly
  if (seen.length !== 0) throw new Error('a third-party server was contacted before the user added one')

  // 2. The setting rejects an address that is not an http(s) URL.
  await page.click('[data-testid="open-settings"]')
  await page.click('[data-testid="settings-tab-playback"]')
  const field = page.locator('[data-testid="settings-danmaku-servers"]')
  await field.waitFor()
  report.settingPrivacyNote = (await page.locator('[data-testid="settings-playback"]').innerText()).includes('片名和集数会发送给这些服务器')
  await field.fill('file:///etc/passwd')
  await page.click('[data-testid="settings-danmaku-servers-save"]')
  await page.locator('[data-testid="settings-danmaku-servers-save"]').locator('xpath=..').getByRole('alert').waitFor()
  report.invalidAddressMessage = await page.getByRole('alert').filter({ hasText: 'http/https' }).innerText()
  const stateAfterInvalid = JSON.parse(await fs.readFile(path.join(stateDir, 'desktop-state.json'), 'utf8'))
  if ((stateAfterInvalid.playbackPreferences?.danmakuServers ?? []).length !== 0) throw new Error('an invalid address reached the state file')

  // 3. An invalid list sent straight through IPC is rejected as a whole.
  const ipcRejection = await page.evaluate(() => window.macbox.updatePlaybackPreferences({ danmakuServers: ['https://a.com', 'junk'] })
    .then(() => 'accepted', (error) => String(error.message)))
  if (ipcRejection === 'accepted' || !/弹幕接口地址无效/.test(ipcRejection)) throw new Error(`IPC accepted an invalid server list: ${ipcRejection}`)
  report.invalidListRejected = true

  // 4. Saving a valid address stores it locally, then Bilibili is tried
  //    first and the third-party server supplies what Bilibili lacks.
  await field.fill(`\n http://127.0.0.1:${port}/${TOKEN}/ \n http://127.0.0.1:${port}/${TOKEN} \n`)
  await page.click('[data-testid="settings-danmaku-servers-save"]')
  await page.waitForFunction((expected) => {
    return document.querySelector('[data-testid="settings-danmaku-servers"]').value === expected
  }, `http://127.0.0.1:${port}/${TOKEN}`, { timeout: 10_000 })
  const state = JSON.parse(await fs.readFile(path.join(stateDir, 'desktop-state.json'), 'utf8'))
  report.savedServers = state.playbackPreferences.danmakuServers
  if (report.savedServers.length !== 1) throw new Error('duplicates or surrounding whitespace were not cleaned up')

  const result = await page.evaluate(() => window.macbox.danmakuLoad({ title: '斗罗大陆 1080p', episodeNumber: 1 }))
  if (result.source !== 'dandanplay' || result.comments.length !== 1 || result.comments[0].text !== '来自第三方接口的弹幕') {
    throw new Error(`unexpected third-party result: ${JSON.stringify(result)}`)
  }
  report.thirdParty = { source: result.source, sourceName: result.sourceName, matchedTitle: result.matchedTitle, matchedEpisodeTitle: result.matchedEpisodeTitle }
  if (JSON.stringify(result).includes(TOKEN)) throw new Error('the token leaked into the result')
  if (!seen.includes(`/${TOKEN}/api/v2/search/anime`) || !seen.includes(`/${TOKEN}/api/v2/comment/101`)) throw new Error('the app did not call the expected endpoints')

  // 5. When every source fails, the message names each source without the token.
  commentsAvailable = false
  // A different keyword bypasses the cached result of the previous step.
  const allFailed = await page.evaluate(() => window.macbox.danmakuLoad({ title: '斗罗大陆', keyword: '斗罗大陆 番外', episodeNumber: 1 })
    .then(() => 'resolved', (error) => String(error.message)))
  const message = plain(allFailed)
  if (!message.startsWith('Bilibili：') || !message.includes(`127.0.0.1:${port}：弹幕接口返回 HTTP 502`) || message.includes(TOKEN)) {
    throw new Error(`unexpected all-failed message: ${message}`)
  }
  report.allFailed = message

  // 6. Removing the address stops the third-party requests again.
  await field.fill('')
  await page.click('[data-testid="settings-danmaku-servers-save"]')
  await page.waitForFunction(() => {
    const field = document.querySelector('[data-testid="settings-danmaku-servers"]')
    return field && field.value === '' && !document.querySelector('[role="alert"]')
  }, undefined, { timeout: 10_000 })
  const requestsBefore = seen.length
  await page.evaluate(() => window.macbox.danmakuLoad({ title: '斗罗大陆', episodeNumber: 1 }).catch(() => undefined))
  if (seen.length !== requestsBefore) throw new Error('a removed server was still contacted')
  report.removedServerStopsRequests = true

  report.consoleErrors = consoleErrors
} catch (error) {
  exitCode = 1
  report.failure = error instanceof Error ? error.message : String(error)
} finally {
  await app.close().catch(() => undefined)
  await new Promise((resolve) => standIn.close(resolve))
  await fs.rm(stateDir, { recursive: true, force: true })
}
console.log(JSON.stringify(report, null, 2))
process.exit(exitCode)
