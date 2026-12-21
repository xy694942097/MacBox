import { describe, expect, it } from 'vitest'
import { HuyaClient, huyaCategories } from '../src/core/huya'
import { createFetchHttpClient } from '../src/core/http'

const live = process.env.MACBOX_LIVE_HUYA === '1'

describe.skipIf(!live)('Huya native browsing live smoke', () => {
  it('fetches real categories, a paginated room list, and a room detail without evaluating remote JS', async () => {
    const client = new HuyaClient(
      createFetchHttpClient({ fetchImpl: (url, init) => fetch(url, { ...init, redirect: 'error', credentials: 'omit' }) })
    )
    expect(huyaCategories.length).toBe(6)

    const page = await client.fetchVideos('1', 1)
    expect(page.items.length).toBeGreaterThan(0)
    expect(page.pageCount).toBeGreaterThanOrEqual(1)
    const room = page.items[0]
    expect(room.id).toMatch(/^[1-9]\d{0,14}$/)

    const detail = await client.fetchDetail(room.id)
    expect(detail.summary.id).toBe(room.id)
    // The detail deliberately keeps the temporary HLS address out of the payload.
    expect(JSON.stringify(detail)).not.toContain('hls.huya.com')

    // Optional in-app playback is best-effort: known downstream CDN can return 403.
    // A failure here is a documented limitation, not a browsing regression.
    let playbackNote = 'playback-not-attempted'
    if (detail.playSources.length > 0) {
      try {
        const url = await client.resolvePlayback(detail.playSources[0].episodes[0].rawURL)
        playbackNote = url.startsWith('https://') ? 'playback-hls-returned' : 'playback-invalid-url'
      } catch (error) {
        playbackNote = error instanceof Error ? `playback-error: ${error.message}` : 'playback-error'
      }
    }
    console.log(
      JSON.stringify({
        category: '1',
        rooms: page.items.length,
        roomId: room.id,
        playback: playbackNote
      })
    )
  }, 30_000)
})
