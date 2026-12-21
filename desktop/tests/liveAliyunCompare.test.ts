import { describe, expect, it } from 'vitest'
import { AliyunClient, WoggClient } from '../src/core'

const runLive = process.env.MACBOX_LIVE_ALIYUN_COMPARE === '1'
const requestHeaders = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/plain, */*',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
  Origin: 'https://www.alipan.com',
  Referer: 'https://www.alipan.com/',
  'X-Canary': 'client=web,app=share,version=v2.3.1'
}

interface PlaylistEvidence {
  status: number
  host: string
  segments: number
  duration: number
  endlist: boolean
  mediaSequence: string | null
  child?: PlaylistEvidence
}

async function post(
  path: string,
  body: Record<string, unknown>,
  shareToken: string,
  extraHeaders: Record<string, string> = {}
): Promise<{ status: number; json: Record<string, any>; nonJSONBytes?: number }> {
  const response = await fetch(`https://api.alipan.com${path}`, {
    method: 'POST',
    headers: { ...requestHeaders, ...extraHeaders, 'x-share-token': shareToken },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000)
  })
  const text = await response.text()
  try {
    return { status: response.status, json: JSON.parse(text) as Record<string, any> }
  } catch {
    return { status: response.status, json: {}, nonJSONBytes: text.length }
  }
}

async function playlistEvidence(rawURL: string, depth = 0): Promise<PlaylistEvidence> {
  const response = await fetch(rawURL, { signal: AbortSignal.timeout(30_000) })
  const text = await response.text()
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const durations = lines
    .filter((line) => line.startsWith('#EXTINF:'))
    .map((line) => Number(line.slice(8).split(',')[0]))
  const evidence: PlaylistEvidence = {
    status: response.status,
    host: new URL(rawURL).host,
    segments: durations.length,
    duration: durations.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0),
    endlist: text.includes('#EXT-X-ENDLIST'),
    mediaSequence: lines.find((line) => line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) ?? null
  }
  if (durations.length === 0 && depth < 1) {
    const uri = lines.find((line) => !line.startsWith('#'))
    if (uri) evidence.child = await playlistEvidence(new URL(uri, rawURL).toString(), depth + 1)
  }
  return evidence
}

function taskSummary(task: any): Record<string, unknown> {
  return {
    template: task.template_id,
    status: task.status,
    width: task.template_width,
    height: task.template_height,
    hasURL: Boolean(task.url || task.preview_url)
  }
}

describe.runIf(runLive)('same-resource Aliyun public API comparison (Item 105)', () => {
  it('records quick/live HLS duration and public original-share availability without secrets', async () => {
    const wogg = new WoggClient()
    const search = await wogg.search('不灭钻石')
    const target = search.items.find((item) => item.name.includes('不灭钻石'))
    expect(target).toBeDefined()
    if (!target) return
    const raw = await wogg.fetchRawDetail(target.id)
    const link = raw.cloudLinks.find((item) => item.provider === '阿里云盘' && item.shareID)
    expect(link?.shareID).toBeDefined()
    if (!link?.shareID) return
    const aliyun = new AliyunClient()
    const token = await aliyun.getShareToken(link.shareID, link.passcode ?? '')
    const files = await aliyun.listShareFilesRecursive(link.shareID, token.shareToken)
    const videos = files.filter((file) => /\.(mkv|mp4|mov|m4v)$/i.test(file.name))
    const file = videos.find((item) => /(^|\D)01(\D|$)/.test(item.name)) ?? videos[0]
    expect(file).toBeDefined()
    if (!file) return

    const body = {
      share_id: link.shareID,
      drive_id: file.driveID,
      file_id: file.fileID,
      template_id: '',
      get_preview_url: true,
      get_subtitle_info: true
    }
    const evidence: Record<string, unknown> = { title: target.name, episodeName: file.name }
    for (const category of ['quick_video', 'live_transcoding']) {
      const result = await post(
        '/adrive/v2/file/get_video_preview_play_info_by_share',
        { ...body, category },
        token.shareToken
      )
      expect(result.status).toBe(200)
      const info = result.json.video_preview_play_info ?? {}
      const quick = info.quick_video_list ?? []
      const live = info.live_transcoding_task_list ?? []
      const tasks = category === 'quick_video' && quick.length ? quick : live
      const task = tasks.find((item: any) => item.template_id === 'FHD' && (item.url || item.preview_url)) ??
        tasks.find((item: any) => item.url || item.preview_url)
      expect(task).toBeDefined()
      const playlist = await playlistEvidence(
        String(task.url ?? task.preview_url).replace(/\{/g, '%7B').replace(/\}/g, '%7D')
      )
      evidence[category] = {
        httpStatus: result.status,
        code: result.json.code ?? null,
        metaDuration: info.meta?.duration ?? null,
        quick: quick.map(taskSummary),
        live: live.map(taskSummary),
        playlist
      }
    }

    const original = await post('/v2/file/get_share_link_download_url', {
      share_id: link.shareID,
      drive_id: file.driveID,
      file_id: file.fileID,
      expire_sec: 600
    }, token.shareToken, {
      Referer: 'https://www.aliyundrive.com/',
      'X-Canary': 'client=Android,app=adrive,version=v4.3.1'
    })
    evidence.original = {
      httpStatus: original.status,
      code: original.json.code ?? null,
      nonJSONBytes: original.nonJSONBytes ?? null,
      hasURL: typeof original.json.download_url === 'string' && original.json.download_url.length > 0
    }
    console.log(`[aliyun-public-compare] ${JSON.stringify(evidence)}`)
  }, 180_000)
})
