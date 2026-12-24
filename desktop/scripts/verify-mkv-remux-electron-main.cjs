const { app, BrowserWindow, ipcMain } = require('electron')
const { createReadStream } = require('node:fs')
const fs = require('node:fs/promises')

const required = (name) => {
  const value = process.env[name]
  if (!value) throw new Error(`missing verification setting: ${name}`)
  return value
}

let fixturePath
let fixtureSize
let service
let session
let window
const stats = { upstreamBytes: 0, upstreamRequests: 0, activeUpstream: 0 }

async function openUpstream({ headers, signal }) {
  const range = typeof headers.Range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(headers.Range) : null
  const start = range?.[1] ? Number(range[1]) : 0
  const end = range?.[1] && range?.[2] ? Math.min(Number(range[2]), fixtureSize - 1) : fixtureSize - 1
  const partial = range !== null
  const stream = createReadStream(fixturePath, { start, end })
  stats.upstreamRequests += 1
  stats.activeUpstream += 1
  stream.on('data', (chunk) => { stats.upstreamBytes += chunk.length })
  stream.once('close', () => { stats.activeUpstream = Math.max(0, stats.activeUpstream - 1) })
  const abort = () => stream.destroy()
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  stream.once('close', () => signal.removeEventListener('abort', abort))
  return Object.assign(stream, {
    statusCode: partial ? 206 : 200,
    headers: {
      'accept-ranges': 'bytes',
      'content-type': 'video/x-matroska',
      'content-length': String(end - start + 1),
      ...(partial ? { 'content-range': `bytes ${start}-${end}/${fixtureSize}` } : {})
    }
  })
}

function snapshot() {
  return {
    ...stats,
    processes: [...service.sessions.values()].reduce((count, state) => count + state.processes.size, 0),
    sessions: service.sessions.size
  }
}

async function main() {
  await app.whenReady()
  console.error('[mkv-remux-harness] app ready')
  fixturePath = required('REMUX_FIXTURE_PATH')
  fixtureSize = (await fs.stat(fixturePath)).size
  const { MediaRemuxService } = await import(required('REMUX_MODULE_URL'))
  console.error('[mkv-remux-harness] service module loaded')
  service = new MediaRemuxService({
    ffmpegPath: required('REMUX_FFMPEG_PATH'),
    ffprobePath: required('REMUX_FFPROBE_PATH'),
    openUpstream
  })
  session = await service.createSession('https://media.example.com/verification.mkv', { Cookie: 'synthetic-only' }, 4242)
  console.error('[mkv-remux-harness] session created')

  ipcMain.handle('verify:remux-stats', (event) => event.sender.id === window?.webContents.id ? snapshot() : undefined)
  ipcMain.handle('verify:remux-revoke', (event) => {
    if (event.sender.id !== window?.webContents.id) return
    service.revoke(session.sessionID)
  })
  ipcMain.handle('verify:remux-probe-after-revoke', async (event) => {
    if (event.sender.id !== window?.webContents.id) return 0
    const response = await fetch(`${session.url}/info.json`)
    await response.text()
    return response.status
  })

  const transport = await fs.readFile(required('REMUX_TRANSPORT_PATH'), 'utf8')
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src http://127.0.0.1:*; media-src blob: http://127.0.0.1:*"><style>html,body{margin:0;background:#111;color:white;font:14px sans-serif}video{width:100vw;height:100vh;object-fit:contain}</style></head><body><video id="video" muted playsinline></video><script type="module">
${transport}
const video = document.getElementById('video')
const state = window.remuxPlayback = { ready: false, frames: 0, seekFrames: 0, seekGeneration: 0, currentTime: 0, readyState: 0, paused: true, videoWidth: 0, videoHeight: 0 }
const refresh = () => Object.assign(state, { currentTime: video.currentTime, duration: video.duration, readyState: video.readyState, paused: video.paused, videoWidth: video.videoWidth, videoHeight: video.videoHeight, bufferedEnd: video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0 })
const onFrame = () => { state.frames += 1; state.seekFrames += 1; refresh(); video.requestVideoFrameCallback(onFrame) }
video.requestVideoFrameCallback(onFrame)
setInterval(refresh, 100)
const transport = new RemuxedMp4Transport(video, ${JSON.stringify(session.url)}, {
  onBytes: (count) => { state.bytes = (state.bytes || 0) + count },
  onError: (message) => { state.error = message; state.ready = false; refresh() }
})
transport.setForwardBufferSeconds(5)
const loadAndPlay = async (seconds) => {
  state.ready = false
  await transport.load(seconds)
  state.ready = true
  refresh()
  await video.play()
}
window.remuxSeek = (seconds) => {
  state.seekGeneration += 1
  state.seekFrames = 0
  return loadAndPlay(seconds)
}
try {
  const response = await fetch(${JSON.stringify(`${session.url}/info.json`)})
  state.info = await response.json()
  await loadAndPlay(0)
} catch (error) {
  state.error = error instanceof Error ? error.message : String(error)
}
</script></body></html>`

  window = new BrowserWindow({
    width: 800,
    height: 500,
    show: false,
    webPreferences: {
      preload: required('REMUX_PRELOAD_PATH'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  // Hidden windows get only one requestVideoFrameCallback per second on Windows.
  // Keep the original frame and buffer thresholds, without taking keyboard focus.
  if (process.platform === 'win32') window.showInactive()
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)

  let quitting = false
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    void service.closeForTests().finally(() => app.exit(0))
  })
}

void main().catch((error) => {
  console.error('[mkv-remux-harness]', error instanceof Error ? error.message : String(error))
  app.exit(1)
})
