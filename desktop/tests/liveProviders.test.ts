import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AliyunClient,
  CloudDriveShareProvider,
  CloudDrivePlaybackInfo,
  CloudDriveShareFile,
  CloudDriveShareListing,
  QuarkClient,
  UCClient,
  redactSensitiveText
} from '../src/core'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')
const runLive = process.env.MACBOX_LIVE_PHASE2 === '1'

function extractSwiftDefault(relativePath: string, pattern: RegExp): string {
  const text = fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')
  const match = pattern.exec(text)
  if (!match?.[1]) {
    throw new Error(`Unable to locate public share fixture in ${relativePath}`)
  }
  return match[1]
}

async function readLimited(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer())
    return buffer.subarray(0, maxBytes)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      const slice = value.subarray(0, maxBytes - total)
      chunks.push(slice)
      total += slice.byteLength
      if (slice.byteLength < value.byteLength) break
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))
}

async function fetchLimited(
  url: string,
  options: { range?: string; timeoutMs?: number } = {}
): Promise<{ response: Response; body: Buffer }> {
  const headers: Record<string, string> = {}
  if (options.range) headers.Range = options.range
  const response = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000)
  })
  const body = await readLimited(response, options.range ? 2048 : 512 * 1024)
  return { response, body }
}

function rangeProbe(url: string, response: Response, body: Buffer): Record<string, unknown> {
  return {
    host: new URL(url).host,
    status: response.status,
    contentType: response.headers.get('content-type'),
    contentRange: response.headers.get('content-range'),
    contentLength: response.headers.get('content-length'),
    bytesRead: body.byteLength
  }
}

async function probePlayback(info: CloudDrivePlaybackInfo): Promise<Record<string, unknown>> {
  const format = info.format.toLowerCase()
  const pathname = new URL(info.url).pathname.toLowerCase()
  const isPlaylist = format.includes('m3u8') || pathname.endsWith('.m3u8')
  if (!isPlaylist) {
    const { response, body } = await fetchLimited(info.url, { range: 'bytes=0-1023' })
    return { kind: 'media-range', ...rangeProbe(info.url, response, body) }
  }
  let playlistURL = info.url
  let playlistResponse: Response | undefined
  let playlistText = ''
  let depth = 0
  for (;;) {
    const { response, body } = await fetchLimited(playlistURL)
    playlistResponse = response
    playlistText = body.toString('utf8')
    if (!response.ok) {
      return {
        kind: 'hls-playlist',
        host: new URL(playlistURL).host,
        status: response.status,
        contentType: response.headers.get('content-type'),
        bytesRead: body.byteLength
      }
    }
    const uris = playlistText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'))
    if (uris.length === 0) {
      return {
        kind: 'hls-playlist',
        host: new URL(playlistURL).host,
        status: response.status,
        isHLS: playlistText.trimStart().startsWith('#EXTM3U'),
        segments: 0
      }
    }
    const nextURL = new URL(uris[0], playlistURL).toString()
    const nextPath = new URL(nextURL).pathname.toLowerCase()
    if (nextPath.endsWith('.m3u8') && depth < 2) {
      depth += 1
      playlistURL = nextURL
      continue
    }
    const segment = await fetchLimited(nextURL, { range: 'bytes=0-1023' })
    return {
      kind: 'hls-playlist+segment',
      host: new URL(playlistURL).host,
      status: playlistResponse.status,
      contentType: playlistResponse.headers.get('content-type'),
      isHLS: playlistText.trimStart().startsWith('#EXTM3U'),
      variantDepth: depth,
      segmentsDeclared: (playlistText.match(/#EXTINF/g) ?? []).length,
      firstSegment: rangeProbe(nextURL, segment.response, segment.body)
    }
  }
}

function pickVideo(files: CloudDriveShareFile[]): CloudDriveShareFile {
  const preferred = files.find((file) => /\.(mp4|m4v|mov)$/i.test(file.fileName))
  return preferred ?? files[0]
}

function safeError(error: unknown): Record<string, unknown> {
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    return {
      name: typeof record.name === 'string' ? record.name : 'Error',
      message: redactSensitiveText(typeof record.message === 'string' ? record.message : String(error)),
      code: typeof record.code === 'string' ? record.code : undefined,
      provider: typeof record.provider === 'string' ? record.provider : undefined
    }
  }
  return { name: 'Error', message: redactSensitiveText(String(error)) }
}

async function validateProvider(
  provider: CloudDriveShareProvider,
  shareID: string,
  passcode: string
): Promise<Record<string, unknown>> {
  const startedAt = new Date().toISOString()
  try {
    const listing: CloudDriveShareListing = await provider.loadShareListing(shareID, passcode)
    const file = pickVideo(listing.files)
    const playback = await provider.playbackInfo(file, shareID, passcode, {})
    const probe = await probePlayback(playback)
    return {
      provider: provider.providerKind,
      ok: true,
      startedAt,
      listing: {
        title: listing.title,
        fileCount: listing.files.length,
        skippedDirectoryCount: listing.skippedDirectoryCount,
        selectedFile: file.fileName,
        selectedSize: file.size,
        selectedPath: file.relativePath
      },
      playback: {
        host: new URL(playback.url).host,
        format: playback.format,
        qualityLabel: playback.qualityLabel,
        width: playback.width,
        height: playback.height,
        duration: playback.duration,
        codec: playback.codec
      },
      probe
    }
  } catch (error) {
    return { provider: provider.providerKind, ok: false, startedAt, error: safeError(error) }
  }
}

describe.runIf(runLive)('phase 2 live provider validation (single core chain each)', () => {
  it(
    'validates Quark, Aliyun and UC public share listing + preview + first bytes',
    async () => {
      const quarkShare =
        process.env.MACBOX_LIVE_QUARK_SHARE_ID ??
        extractSwiftDefault(
          'Packages/MacBoxCore/Tests/MacBoxCoreTests/WoggQuarkTests.swift',
          /shareID == "([A-Za-z0-9]+)"/
        )
      const aliyunShare =
        process.env.MACBOX_LIVE_ALIYUN_SHARE_ID ??
        extractSwiftDefault(
          'Packages/MacBoxCore/Tests/MacBoxCoreTests/AliyunTests.swift',
          /MACBOX_LIVE_ALIYUN_SHARE_ID"\]\s*\?\?\s*"([A-Za-z0-9]+)"/
        )
      const ucShare =
        process.env.MACBOX_LIVE_UC_SHARE_ID ??
        extractSwiftDefault(
          'Packages/MacBoxCore/Tests/MacBoxCoreTests/UCTests.swift',
          /MACBOX_LIVE_UC_SHARE_ID"\]\s*\?\?\s*"([A-Za-z0-9]+)"/
        )

      const results: Record<string, unknown>[] = []
      results.push(await validateProvider(new QuarkClient(), quarkShare, ''))
      results.push(await validateProvider(new AliyunClient(), aliyunShare, ''))
      results.push(await validateProvider(new UCClient(), ucShare, ''))

      const artifactDir = path.join(__dirname, '..', 'artifacts')
      fs.mkdirSync(artifactDir, { recursive: true })
      const evidence = {
        timestamp: new Date().toISOString(),
        note: 'Wogg public HTML was probed separately and returned Cloudflare 403; no bypass attempted. No login/cookie/save/delete used.',
        results
      }
      fs.writeFileSync(
        path.join(artifactDir, 'phase2-live-evidence.json'),
        `${JSON.stringify(evidence, null, 2)}\n`
      )
      console.log(JSON.stringify(evidence, null, 2))
      for (const result of results) {
        expect(result.ok, JSON.stringify(result)).toBe(true)
      }
    },
    180_000
  )
})
