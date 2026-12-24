import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'
import ts from 'typescript'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const ffmpegPath = require('ffmpeg-static')
const ffprobePath = require('@ffprobe-installer/ffprobe').path
assert(ffmpegPath && existsSync(ffmpegPath), 'bundled FFmpeg is missing')
assert(ffprobePath && existsSync(ffprobePath), 'bundled FFprobe is missing')

const artifactsDir = path.join(root, 'artifacts')
await fs.mkdir(artifactsDir, { recursive: true })
const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-mkv-remux-'))
const bundleDir = path.join(root, 'out', 'remux-verification')
const fixturePath = path.join(tmpDir, 'fixture.mkv')
const transportPath = path.join(tmpDir, 'transport.js')
const preloadPath = path.join(tmpDir, 'preload.cjs')
const evidencePath = path.join(artifactsDir, 'mkv-remux-verification.json')
const evidence = { generatedAt: new Date().toISOString(), steps: {} }
let app
let page
const consoleErrors = []

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-16_384) })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`verification media tool exited with ${code}: ${stderr}`))
    })
  })
}

async function waitFor(fn, message, timeout = 30_000) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    last = await fn()
    if (last) return last
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`${message}; last=${JSON.stringify(last)}`)
}

try {
  const ass = `[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,24,&H00FFFFFF,&H00000000,0,0,1,1,0,2,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:01:30.00,Default,,0,0,0,,MKV verification subtitle\n`
  await fs.writeFile(path.join(tmpDir, 'fixture.ass'), ass)
  await run(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=90',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=90',
    '-i', path.join(tmpDir, 'fixture.ass'),
    '-map', '0:v', '-map', '1:a', '-map', '2:s',
    '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-b:v', '1800k', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', '128k', '-af', 'pan=stereo|c0=c0|c1=c0', '-c:s', 'ass',
    '-metadata:s:a:0', 'language=jpn', '-metadata:s:s:0', 'language=chi', fixturePath
  ])
  const fixtureSize = (await fs.stat(fixturePath)).size
  evidence.steps.fixture = { container: 'matroska', video: 'h264/high/yuv420p', audio: 'aac/stereo', subtitle: 'ass', duration: 90, size: fixtureSize }

  await build({
    root,
    configFile: false,
    logLevel: 'error',
    build: {
      outDir: bundleDir,
      emptyOutDir: true,
      target: 'node22',
      minify: false,
      ssr: path.join(root, 'src/main/mediaRemux.ts'),
      rollupOptions: {
        external: ['quickjs-emscripten'],
        output: { entryFileNames: 'mediaRemux.mjs' }
      }
    }
  })
  const transpiled = ts.transpileModule(
    await fs.readFile(path.join(root, 'src/renderer/src/playback/RemuxedMp4Transport.ts'), 'utf8'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }
  ).outputText
    .replace('export class RemuxedMp4Transport', 'class RemuxedMp4Transport')
    .replace(/export \{[^}]*\};?/g, '')
  await fs.writeFile(transportPath, transpiled)
  await fs.writeFile(preloadPath, `const { contextBridge, ipcRenderer } = require('electron')\ncontextBridge.exposeInMainWorld('remuxVerification', {\n  stats: () => ipcRenderer.invoke('verify:remux-stats'),\n  revoke: () => ipcRenderer.invoke('verify:remux-revoke'),\n  probeAfterRevoke: () => ipcRenderer.invoke('verify:remux-probe-after-revoke')\n})\n`)

  app = await electron.launch({
    args: [path.join(root, 'scripts/verify-mkv-remux-electron-main.cjs')],
    env: {
      ...process.env,
      REMUX_FIXTURE_PATH: fixturePath,
      REMUX_MODULE_URL: pathToFileURL(path.join(bundleDir, 'mediaRemux.mjs')).href,
      REMUX_TRANSPORT_PATH: transportPath,
      REMUX_PRELOAD_PATH: preloadPath,
      REMUX_FFMPEG_PATH: ffmpegPath,
      REMUX_FFPROBE_PATH: ffprobePath
    },
    timeout: 30_000
  })
  page = await app.firstWindow({ timeout: 30_000 })
  page.on('pageerror', (error) => consoleErrors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })

  await page.waitForFunction(() => window.remuxPlayback?.ready === true, null, { timeout: 45_000 })
  const info = await page.evaluate(() => window.remuxPlayback.info)
  assert.equal(info.video.codecName, 'h264')
  assert.equal(info.video.profile, 'High')
  assert.equal(info.video.pixFmt, 'yuv420p')
  assert.equal(info.audio.codecName, 'aac')
  assert.equal(info.audio.channels, 2)
  assert.equal(info.subtitles[0].codecName, 'ass')
  assert(info.duration >= 89 && info.duration <= 91)
  evidence.steps.probe = info

  await page.waitForFunction(() => {
    const state = window.remuxPlayback
    return state?.frames >= 24 && state.currentTime >= 2 && state.readyState >= 3 && !state.paused
  }, null, { timeout: 30_000 })
  const initial = await page.evaluate(() => window.remuxPlayback)
  assert(initial.bytes > 0, 'transport did not report received media bytes')
  assert.equal(initial.videoWidth, 640)
  assert.equal(initial.videoHeight, 360)
  assert(initial.bufferedEnd < 35, `MSE ignored forward buffer: buffered through ${initial.bufferedEnd}`)
  evidence.steps.initialPlayback = initial
  await page.screenshot({ path: path.join(artifactsDir, 'mkv-remux-initial.png') })

  const earlyStats = await page.evaluate(() => window.remuxVerification.stats())
  assert(earlyStats.upstreamBytes < fixtureSize * 0.65, `prefetched too much: ${earlyStats.upstreamBytes}/${fixtureSize}`)
  evidence.steps.boundedStreaming = { upstreamBytes: earlyStats.upstreamBytes, fixtureSize, requests: earlyStats.upstreamRequests }

  await page.evaluate(() => window.remuxSeek(45))
  await page.waitForFunction(() => {
    const state = window.remuxPlayback
    return state?.seekGeneration === 1 && state.seekFrames >= 36 && state.currentTime >= 46 && state.currentTime < 65 && !state.paused
  }, null, { timeout: 45_000 })
  const sought = await page.evaluate(() => window.remuxPlayback)
  assert(sought.bytes > initial.bytes, 'no new media bytes reported after seek')
  assert(Math.abs(sought.duration - 90.021) < 0.2, `seek shortened the timeline: ${sought.duration}`)
  evidence.steps.seekPlayback = sought
  await page.screenshot({ path: path.join(artifactsDir, 'mkv-remux-seek.png') })

  const finalStats = await page.evaluate(async () => {
    await window.remuxVerification.revoke()
    return window.remuxVerification.stats()
  })
  await waitFor(async () => {
    const stats = await page.evaluate(() => window.remuxVerification.stats())
    return stats.processes === 0 && stats.activeUpstream === 0 ? stats : undefined
  }, 'remux processes/upstream requests did not stop')
  const revokedStatus = await page.evaluate(() => window.remuxVerification.probeAfterRevoke())
  assert.equal(revokedStatus, 403)
  evidence.steps.cleanup = { ...(await page.evaluate(() => window.remuxVerification.stats())), revokedStatus }
  assert.deepEqual(consoleErrors, [], `renderer errors: ${consoleErrors.join('\n')}`)
  evidence.result = 'passed'
  await fs.writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)
  console.log(`[mkv-remux] PASSED: ${JSON.stringify(evidence.steps)}`)
  console.log(`[mkv-remux] evidence: ${evidencePath}`)
} catch (error) {
  evidence.result = 'failed'
  evidence.failure = error instanceof Error ? error.message : String(error)
  if (page) {
    evidence.rendererState = await page.evaluate(() => window.remuxPlayback).catch(() => undefined)
    evidence.serviceStats = await page.evaluate(() => window.remuxVerification?.stats()).catch(() => undefined)
  }
  evidence.consoleErrors = consoleErrors
  await fs.writeFile(path.join(artifactsDir, 'mkv-remux-verification-failure.json'), `${JSON.stringify(evidence, null, 2)}\n`).catch(() => undefined)
  console.error('[mkv-remux] FAILED:', evidence.failure)
  process.exitCode = 1
} finally {
  if (app) await app.close().catch(() => undefined)
  await fs.rm(bundleDir, { recursive: true, force: true })
  await fs.rm(tmpDir, { recursive: true, force: true })
  assert(!existsSync(tmpDir), 'temporary MKV fixture directory was not removed')
}
