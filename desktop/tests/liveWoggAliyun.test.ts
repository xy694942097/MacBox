import { describe, expect, it } from 'vitest'
import { WoggClient } from '../src/core'

const runLive = process.env.MACBOX_LIVE_WOGG_ALIYUN === '1'

async function readLimited(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.from(await response.arrayBuffer()).subarray(0, maxBytes)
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

describe.runIf(runLive)('requested Wogg Aliyun public-share flow', () => {
  it('searches, lists episodes, resolves and reads only a small media prefix', async () => {
    const client = new WoggClient()
    const result = await client.search('不灭钻石')
    const target = result.items.find((item) => item.name.includes('不灭钻石'))
    expect(target, 'requested title should exist in real Wogg search').toBeDefined()
    if (!target) return

    const raw = await client.fetchRawDetail(target.id)
    expect(
      raw.cloudLinks.some((link) => link.provider === '阿里云盘' && link.shareID),
      'requested detail should expose an Aliyun public share'
    ).toBe(true)

    const detail = await client.fetchDetail(target.id)
    const source = detail.playSources.find((item) => item.name.startsWith('阿里云盘'))
    expect(source?.episodes.length, 'Aliyun listing should produce playable episodes').toBeGreaterThan(0)
    if (!source) return
    const episode = source.episodes[0]
    const playback = await client.resolveEpisodePlayback(episode.rawURL)
    const mediaResponse = await fetch(playback.url, {
      headers: { Range: 'bytes=0-131071' },
      signal: AbortSignal.timeout(30_000)
    })
    const mediaBody = await readLimited(mediaResponse, 128 * 1024)
    expect(mediaResponse.status).toBeLessThan(400)

    const evidence: Record<string, unknown> = {
      searchedTitle: target.name,
      detailTitle: detail.summary.name,
      provider: playback.provider,
      sourceName: source.name,
      episodeCount: source.episodes.length,
      selectedEpisode: episode.title,
      playback: {
        host: new URL(playback.url).host,
        format: playback.format,
        qualityLabel: playback.qualityLabel,
        duration: playback.duration,
        width: playback.width,
        height: playback.height
      },
      firstResponse: {
        status: mediaResponse.status,
        contentType: mediaResponse.headers.get('content-type'),
        bytesRead: mediaBody.byteLength,
        isHLS: mediaBody.toString('utf8').trimStart().startsWith('#EXTM3U')
      }
    }

    if (mediaBody.toString('utf8').trimStart().startsWith('#EXTM3U')) {
      const playlist = mediaBody.toString('utf8')
      const uri = playlist.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith('#'))
      expect(uri, 'HLS playlist should declare media').toBeDefined()
      if (uri) {
        const nextURL = new URL(uri, playback.url)
        const segmentResponse = await fetch(nextURL, {
          headers: { Range: 'bytes=0-1023' },
          signal: AbortSignal.timeout(30_000)
        })
        const segment = await readLimited(segmentResponse, 1024)
        expect(segmentResponse.status).toBeLessThan(400)
        evidence.firstMedia = {
          host: nextURL.host,
          status: segmentResponse.status,
          contentType: segmentResponse.headers.get('content-type'),
          bytesRead: segment.byteLength
        }
      }
    }
    console.log(`[wogg-aliyun-live] ${JSON.stringify(evidence)}`)
  }, 180_000)
})
