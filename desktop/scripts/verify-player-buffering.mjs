// Local, deterministic Electron check. Run after npm run build. No external media or user state.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ffmpeg from 'ffmpeg-static'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'macbox-buffer-'))
console.log('Evidence', work)
execFileSync(ffmpeg, [
  '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24',
  '-t', '32', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-sc_threshold', '0',
  '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', 'media.m3u8'
], { cwd: work })

execFileSync(ffmpeg, [
  '-loglevel', 'error', '-i', 'media.m3u8', '-c', 'copy', '-movflags', '+faststart', 'direct.mp4'
], { cwd: work })

execFileSync(ffmpeg, [
  '-loglevel', 'error', '-i', 'direct.mp4', '-c', 'copy', 'stream.flv'
], { cwd: work })

// Hold the manifest, first segment and a later segment independently.
const gates = new Map(['/media.m3u8', '/media0.ts', '/media2.ts', '/direct.mp4'].map(key => [key, Promise.withResolvers()]))
const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, base)
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Cache-Control', 'no-store')
  const json = value => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(value))
  }
  if (pathname === '/config.json') {
    return json({ name: '本地验证', sites: [
      { key: 'local_video', name: '本地视频', type: 1, api: base + '/api.php/provide/vod/', searchable: 1 }
    ] })
  }
  if (pathname.startsWith('/api.php/')) {
    return json({ code: 1, page: 1, pagecount: 1, total: 1, limit: 20, class: [{type_id: 1, type_name: '测试'}],
      list: [{ vod_id: '1', type_id: 1, vod_name: '缓冲测试', vod_play_from: 'HLS', vod_play_url: '测试$' + base + '/media.m3u8#直连$' + base + '/direct.mp4#直播$' + base + '/stream.flv' }] })
  }
  if (pathname === '/stream.flv') {
    const file = path.join(work, 'stream.flv')
    const bytes = fs.readFileSync(file)
    res.writeHead(200, { 'Content-Type': 'video/x-flv', 'Content-Length': bytes.length })
    let offset = 0
    const timer = setInterval(() => {
      res.write(bytes.subarray(offset, offset + 65536))
      offset += 65536
      if (offset >= bytes.length) res.end()
    }, 100)
    res.on('close', () => clearInterval(timer))
    return
  }
  if (pathname === '/direct.mp4') {
    await gates.get(pathname).promise
    const file = path.join(work, 'direct.mp4')
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fs.statSync(file).size })
    return fs.createReadStream(file).pipe(res)
  }
  if (!/^\/media(?:\.m3u8|\d+\.ts)$/.test(pathname)) return res.writeHead(404).end()
  await gates.get(pathname)?.promise
  const bytes = fs.readFileSync(path.join(work, pathname.slice(1)))
  res.writeHead(200, { 'Content-Type': pathname.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl' })
  res.end(bytes)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port
let app, page
try {
  const executablePath = process.env.MACBOX_EXECUTABLE
  app = await electron.launch({
    ...(executablePath ? { executablePath, args: [] } : { args: [root] }),
    env: { ...process.env, MACBOX_STATE_DIR: work, MACBOX_DISABLE_AUTO_DEFAULTS: '1' }
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const get = id => page.getByTestId(id)
  const state = value => page.locator('[data-testid="player-status"][data-state="' + value + '"]').waitFor({ state: 'attached' })
  const paused = async () => {
    await state('paused')
    assert.equal(await get('play-pause').getAttribute('aria-label'), '播放')
    assert.equal(await get('player-status').getAttribute('data-busy'), 'false')
    assert(await page.locator('video').evaluate(video => video.paused))
  }
  await get('open-config').click()
  await get('config-url-input').fill(base + '/config.json')
  await get('config-add-remote').click()
  await page.waitForFunction(async () => (await window.macbox.bootstrap()).configs.some(c => c.name === '本地验证'))
  await get('settings-close').click()
  await get('site-local_video').click()
  await get('video-card').first().click()
  await get('episode-button').first().click()
  await state('loading')
  await get('play-pause').click()
  await paused()
  gates.get('/media.m3u8').resolve()
  await page.waitForFunction(() => document.querySelector('video').src.startsWith('blob:'))
  await paused()
  console.log('Paused during initial load')
  await page.keyboard.press('Space')
  await state('buffering')
  await page.keyboard.press('k')
  await paused()
  gates.get('/media0.ts').resolve()
  await page.waitForFunction(() => document.querySelector('video').buffered.length > 0)
  await paused()
  console.log('Interrupted pending play without error')
  await get('play-pause').click()
  await state('playing')
  await state('buffering')
  assert.equal(await get('play-pause').getAttribute('aria-label'), '暂停')
  await page.screenshot({ path: path.join(work, 'stall.png'), scale: 'css' })
  await get('play-pause').click()
  await paused()
  const position = await page.locator('video').evaluate(video => video.currentTime)
  gates.get('/media2.ts').resolve()
  await page.waitForFunction(() => document.querySelector('video').readyState >= 3)
  await page.waitForTimeout(1200)
  await paused()
  assert.equal(await page.locator('video').evaluate(video => video.currentTime), position)
  await get('player-info-toggle').click()
  const history = get('speed-history')
  await history.scrollIntoViewIfNeeded()
  const values = await history.locator('.speed-chart span').evaluateAll(nodes => nodes.map(n => n.title))
  console.log('Samples', values)
  assert(values.some(value => /[1-9][\d.]* [KM]?B\/s/.test(value)))
  assert(values.some(value => value.endsWith('· 0 KB/s')))
  await history.screenshot({ path: path.join(work, 'history.png'), scale: 'css' })
  await page.keyboard.press('Space')
  await state('playing')
  await page.waitForFunction(time => document.querySelector('video').currentTime > time + 0.5, position)
  console.log('Paused through starvation and refill, resumed manually')
  await get('next-episode').click()
  await state('loading')
  assert.equal(await history.locator('.speed-chart').count(), 0)
  await get('engine-host').click()
  await paused()
  gates.get('/direct.mp4').resolve()
  await page.waitForFunction(() => document.querySelector('video').readyState >= 1)
  await paused()
  await get('play-pause').click()
  await state('playing')
  console.log('Switched to native MP4, cleared history, paused via video click and resumed')
  await get('next-episode').click()
  await page.locator('.format-badge').filter({ hasText: 'FLV' }).waitFor()
  await state('playing')
  await page.waitForFunction(() => /[1-9][\d.]* [KM]?B\/s/.test(document.querySelector('[data-testid="player-speed"]').innerText))
  console.log('PASS: HTTP-FLV', await get('player-speed').innerText())
} catch (error) {
  if (page) {
    console.log(await page.getByTestId('player-status').getAttribute('data-state', { timeout: 500 }).catch(() => 'no player'))
    await page.screenshot({ path: path.join(work, 'failure.png'), scale: 'css' }).catch(() => {})
  }
  throw error
} finally {
  for (const gate of gates.values()) gate.resolve()
  await app?.close()
  server.closeAllConnections()
  server.close()
}
