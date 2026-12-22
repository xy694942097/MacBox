import { describe, expect, it } from 'vitest'
import {
  CloudDriveShareFile,
  HttpClient,
  HttpNetworkError,
  HttpRequestInit,
  HttpResponse
} from '../src/core'
import { QuarkClient } from '../src/core/quarkClient'

function json(value: unknown, status = 200): HttpResponse {
  return { status, body: new TextEncoder().encode(JSON.stringify(value)) }
}

const source: CloudDriveShareFile = {
  provider: 'quark',
  fileID: 'source-file',
  fileName: 'episode-01.mkv',
  isDirectory: false,
  isVideo: true,
  relativePath: 'Season/episode-01.mkv',
  parentID: 'source-parent'
}

class MockHttp implements HttpClient {
  readonly requests: HttpRequestInit[] = []
  failPlayback = false
  failPCNetwork = false
  wrongDownloadIdentity = false
  deleted = false
  removedRecordIDs: string[] = []

  async send(request: HttpRequestInit): Promise<HttpResponse> {
    this.requests.push(request)
    const url = new URL(request.url)
    const path = url.pathname
    const body = request.body ? JSON.parse(String(request.body)) as Record<string, unknown> : {}
    if (path === '/1/clouddrive/share/sharepage/token') {
      return json({ status: 200, data: { stoken: 'fresh-stoken', title: 'fixture' } })
    }
    if (path === '/1/clouddrive/share/sharepage/detail') {
      expect(url.searchParams.get('stoken')).toBe('fresh-stoken')
      expect(url.searchParams.get('pdir_fid')).toBe('source-parent')
      return json({ status: 200, data: { list: [{
        fid: 'source-file', file_name: 'episode-01.mkv', size: 4_500_000_000, share_fid_token: 'fresh-file-token'
      }] } })
    }
    if (path === '/1/clouddrive/share/sharepage/save') {
      expect(body).toEqual({
        fid_list: ['source-file'],
        fid_token_list: ['fresh-file-token'],
        to_pdir_fid: '0',
        pwd_id: 'share-id',
        stoken: 'fresh-stoken',
        pdir_fid: 'source-parent',
        scene: 'link'
      })
      expect(request.headers?.Cookie).toBe('session-cookie')
      return json({ status: 200, data: { task_id: 'save-task' } })
    }
    if (path === '/1/clouddrive/task') {
      if (url.searchParams.get('task_id') === 'save-task') {
        return json({ status: 200, data: { status: 2, save_as: { save_as_top_fids: ['new-temp-file'] } } })
      }
      expect(url.searchParams.get('task_id')).toBe('delete-task')
      return json({ status: 200, data: { status: 2 } })
    }
    if (path === '/1/clouddrive/file/download') {
      if (url.host === 'drive-pc.quark.cn' && this.failPCNetwork) throw new HttpNetworkError('ECONNREFUSED')
      expect(['drive-pc.quark.cn', 'drive.quark.cn']).toContain(url.host)
      expect(request.headers?.['User-Agent']).toContain('quark-cloud-drive/2.5.20')
      expect(body).toEqual({ fids: ['new-temp-file'] })
      expect(request.headers?.Cookie).toBe('session-cookie')
      if (this.failPlayback) return json({ status: 200, data: [] })
      return json({ status: 200, data: [{ fid: this.wrongDownloadIdentity ? 'different-file' : 'new-temp-file', download_url: 'https://download.quark.cn/original-video' }] })
    }
    if (path === '/1/clouddrive/file/delete') {
      expect(body).toEqual({ action_type: 2, filelist: ['new-temp-file'], exclude_fids: [] })
      this.deleted = true
      return json({ status: 200, data: { task_id: 'delete-task' } })
    }
    if (path === '/1/clouddrive/file/recycle/list') {
      expect(this.deleted).toBe(true)
      return json({ status: 200, data: { list: [
        { record_id: 'other-record', fid: 'unrelated-file', file_name: 'unrelated.mkv' },
        { record_id: 'temp-record', fid: 'new-temp-file', file_name: 'episode-01.mkv' }
      ] } })
    }
    if (path === '/1/clouddrive/file/recycle/remove') {
      expect(body).toEqual({ select_mode: 2, record_list: ['temp-record'] })
      this.removedRecordIDs = body.record_list as string[]
      return json({ status: 200, data: {} })
    }
    throw new Error(`unexpected path ${path}`)
  }
}

describe('Quark temporary full playback', () => {
  it('uses one fresh token for save, opens the exact original file, and cleans only the new file and recycle record', async () => {
    const http = new MockHttp()
    const client = new QuarkClient(http, { sleep: async () => undefined })
    const info = await client.playbackInfo(source, 'share-id', '', { cookie: 'session-cookie', temporaryFullPlayback: true })
    expect(info.url).toBe('https://download.quark.cn/original-video')
    expect(info.resolution).toBe('原画')
    expect(info.format).toBe('mkv')
    expect(info.size).toBe(4_500_000_000)
    expect(info.right).toBe('automatic-temporary-own-file')
    expect(info.temporaryCopy).toEqual({
      driveID: 'quark', fileID: 'new-temp-file', parentID: 'root', fileName: 'episode-01.mkv', size: 4_500_000_000
    })
    await expect(info.cleanupTemporaryCopy?.()).resolves.toEqual({ fileID: 'new-temp-file', state: 'deleted' })
    expect(http.removedRecordIDs).toEqual(['temp-record'])
    expect(JSON.stringify(http.requests)).not.toContain('unrelated-file"]')
  })

  it('cleans the exact saved file when playback URL resolution fails', async () => {
    const http = new MockHttp()
    http.failPlayback = true
    const client = new QuarkClient(http, { sleep: async () => undefined })
    await expect(client.playbackInfo(source, 'share-id', '', { cookie: 'session-cookie', temporaryFullPlayback: true }))
      .rejects.toThrow('原画下载接口未返回当前文件的下载地址')
    expect(http.deleted).toBe(true)
    expect(http.removedRecordIDs).toEqual(['temp-record'])
  })

  it('retries only a PC transport failure on the Web host with the same saved FID', async () => {
    const http = new MockHttp()
    http.failPCNetwork = true
    const client = new QuarkClient(http, { sleep: async () => undefined })
    const info = await client.playbackInfo(source, 'share-id', '', { cookie: 'session-cookie', temporaryFullPlayback: true })
    expect(info.url).toBe('https://download.quark.cn/original-video')
    const downloads = http.requests.filter((request) => new URL(request.url).pathname === '/1/clouddrive/file/download')
    expect(downloads.map((request) => new URL(request.url).host)).toEqual(['drive-pc.quark.cn', 'drive.quark.cn'])
    expect(downloads.map((request) => JSON.parse(String(request.body)))).toEqual([{ fids: ['new-temp-file'] }, { fids: ['new-temp-file'] }])
    expect(info.temporaryCopy?.fileID).toBe('new-temp-file')
  })

  it('rejects a different download identity and still cleans the exact saved file', async () => {
    const http = new MockHttp()
    http.wrongDownloadIdentity = true
    const client = new QuarkClient(http, { sleep: async () => undefined })
    await expect(client.playbackInfo(source, 'share-id', '', { cookie: 'session-cookie', temporaryFullPlayback: true }))
      .rejects.toThrow('原画下载接口未返回当前文件的下载地址')
    expect(http.deleted).toBe(true)
    expect(http.removedRecordIDs).toEqual(['temp-record'])
  })

  it('uses fast initial task follow-ups and then caps polling at 500ms', async () => {
    const delays: number[] = []
    let attempts = 0
    const http: HttpClient = {
      async send() {
        attempts += 1
        return json({ data: attempts === 5
          ? { status: 2, save_as: { save_as_top_fids: ['new-temp-file'] } }
          : { status: 0 } })
      }
    }
    const client = new QuarkClient(http, { sleep: async (milliseconds) => { delays.push(milliseconds) } })
    await expect(client.waitForSaveTask('save-task', 'session-cookie')).resolves.toMatchObject({ finished: true })
    expect(attempts).toBe(5)
    // Virtual time: the fifth poll now happens at 1200ms instead of 2000ms.
    expect(delays).toEqual([100, 200, 400, 500])
  })

  it('never slows a shorter configured polling interval or exceeds the attempt bound', async () => {
    const delays: number[] = []
    const http: HttpClient = { async send() { return json({ data: { status: 0 } }) } }
    const client = new QuarkClient(http, {
      pollIntervalMs: 50,
      maxTaskAttempts: 4,
      sleep: async (milliseconds) => { delays.push(milliseconds) }
    })
    await expect(client.waitForSaveTask('save-task', 'session-cookie')).rejects.toThrow('等待超时')
    expect(delays).toEqual([50, 50, 50])
  })

  it('recognizes top-level saved IDs without a status and rejects failed tasks', async () => {
    const http: HttpClient = {
      async send(request) {
        const url = new URL(request.url)
        if (url.searchParams.get('task_id') === 'compatible-task') {
          return json({ data: { save_as_top_fids: ['compatible-file'] } })
        }
        return json({ data: { status: 3, task_title: 'save failed' } })
      }
    }
    const client = new QuarkClient(http, { sleep: async () => undefined })
    await expect(client.pollSaveTask('compatible-task', 'session-cookie')).resolves.toMatchObject({
      finished: true, savedFIDs: ['compatible-file']
    })
    await expect(client.waitForSaveTask('failed-task', 'session-cookie')).rejects.toThrow('save failed')
  })
})
