import { describe, expect, it } from 'vitest'
import { HuyaClient, huyaCategories } from '../src/core/huya'
import { createFetchHttpClient } from '../src/core/http'

const live = process.env.MACBOX_LIVE_HUYA === '1'

describe.skipIf(!live)('Huya native browsing live smoke', () => {
  it('fetches real categories, a paginated room list, and a room detail without evaluating remote JS', async () => {
    const client = new HuyaClient(
      createFetchHttpClient({ fetchImpl: (url, init) => fetch(url, { ...init, redirect: 'error', credentials: 'omit' }) })
    )
    expect(huyaCategories.length).toBe(11)

    const page = await client.fetchVideos('1', 1)
    expect(page.items.length).toBeGreaterThan(0)
    expect(page.pageCount).toBeGreaterThanOrEqual(1)
    const room = page.items[0]
    expect(room.id).toMatch(/^[1-9]\d{0,14}$/)

    const detail = await client.fetchDetail(room.id)
    expect(detail.summary.id).toBe(room.id)
    // The detail deliberately keeps the temporary HLS/FLV addresses out of the payload.
    expect(JSON.stringify(detail)).not.toContain('hls.huya.com')
    expect(JSON.stringify(detail)).not.toContain('flv.huya.com')

    // Optional in-app playback is best-effort: known downstream CDN can return 403.
    // A failure here is a documented limitation, not a browsing regression.
    let playbackNote = 'playback-not-attempted'
    if (detail.playSources.length > 0) {
      try {
        const resolved = await client.resolvePlayback(detail.playSources[0].episodes[0].rawURL)
        playbackNote = resolved.url.startsWith('https://')
          ? `playback-${resolved.format.kind}-returned`
          : 'playback-invalid-url'
      } catch (error) {
        playbackNote = error instanceof Error ? `playback-error: ${error.message}` : 'playback-error'
      }
    }

    let searchNote = 'search-not-attempted'
    try {
      const search = await client.search('姿态', 1)
      searchNote = `search-rooms-${search.items.length}`
    } catch (error) {
      searchNote = error instanceof Error ? `search-error: ${error.message}` : 'search-error'
    }
    console.log(
      JSON.stringify({
        category: '1',
        rooms: page.items.length,
        roomId: room.id,
        playback: playbackNote,
        search: searchNote
      })
    )
  }, 30_000)
})
