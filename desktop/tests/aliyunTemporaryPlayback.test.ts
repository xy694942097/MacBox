import { describe, expect, it } from 'vitest'
import { AliyunTransferConfirmationRequiredError } from '../src/core/aliyunClient'
import {
  AliyunClient,
  CloudDriveShareFile,
  CloudDriveTemporaryTransferConfirmation,
  HttpClient,
  HttpRequestInit,
  HttpResponse
} from '../src/core'

function json(value: unknown, status = 200): HttpResponse {
  return { status, body: new TextEncoder().encode(JSON.stringify(value)) }
}

class MockHttp implements HttpClient {
  readonly requests: HttpRequestInit[] = []
  copyDeleted = false
  failFirstOpen = false
  refreshed = false
  shareOriginalFails = false

  async send(request: HttpRequestInit): Promise<HttpResponse> {
    this.requests.push(request)
    const path = new URL(request.url).pathname
    const body = request.body ? JSON.parse(String(request.body)) as Record<string, unknown> : {}
    if (path === '/v2/file/get_share_link_download_url') {
      if (this.shareOriginalFails) return json({}, 410)
      return json({ download_url: 'https://cdn.example.com/shared-original.mp4?signature=fixture' })
    }
    if (path === '/v2/share_link/get_share_token') return json({ share_token: 'share-secret' })
    if (path === '/adrive/v3/file/list') {
      return json({ items: [{
        file_id: 'source-file', drive_id: 'source-drive', name: '01.mp4', type: 'file', size: 123456, parent_file_id: 'source-parent'
      }] })
    }
    if (path === '/adrive/v2/batch') {
      const requests = body.requests as Array<{ url: string; body: Record<string, unknown> }>
      expect(requests).toHaveLength(1)
      if (requests[0].url === '/file/copy') {
        expect(requests[0].body).toMatchObject({
          drive_id: 'source-drive',
          file_id: 'source-file',
          share_id: 'share-id',
          to_drive_id: 'own-drive',
          to_parent_file_id: 'root'
        })
        return json({ responses: [{ status: 202, body: { file_id: 'new-temp-file', drive_id: 'own-drive' } }] })
      }
      expect(requests[0].url).toBe('/file/delete')
      expect(requests[0].body).toEqual({ drive_id: 'own-drive', file_id: 'new-temp-file' })
      this.copyDeleted = true
      return json({ responses: [{ status: 202 }] })
    }
    if (path === '/v2/file/get') {
      return json(this.copyDeleted
        ? { file_id: 'new-temp-file', drive_id: 'own-drive', parent_file_id: 'root', trashed: true }
        : { file_id: 'new-temp-file', name: '01.mp4', size: 123456, drive_id: 'own-drive', parent_file_id: 'root', trashed: false })
    }
    if (path === '/oauth/users/authorize') {
      expect(new URL(request.url).searchParams.get('client_id')).toBe('b8c990e60b18446eb07f5dca30398e8a')
      expect(new URL(request.url).searchParams.get('redirect_uri')).toBe('https://alistgo.com/tool/aliyundrive/callback')
      expect(body).toEqual({ authorize: 1, scope: 'user:base,file:all:read,file:all:write' })
      return json({ redirectUri: 'https://alistgo.com/tool/aliyundrive/callback?code=open-authorization-code' })
    }
    if (path === '/alist/ali_open/code') {
      expect(body).toEqual({
        code: 'open-authorization-code', grant_type: 'authorization_code', client_id: '', client_secret: ''
      })
      return json({ token_type: 'Bearer', access_token: 'open-access-token', refresh_token: 'open-refresh-token' })
    }
    if (path === '/alist/ali_open/token') {
      expect(request.method).toBe('GET')
      expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual({
        refresh_ui: 'open-refresh-token', server_use: 'true', driver_txt: 'alicloud_qr'
      })
      this.refreshed = true
      return json({ token_type: 'Bearer', access_token: 'open-access-token', refresh_token: 'open-refresh-token' })
    }
    if (path === '/adrive/v1.0/openFile/getDownloadUrl') {
      if (this.failFirstOpen && !this.refreshed) return json({ code: 'InvalidToken', message: 'expired' }, 400)
      expect(body).toEqual({ drive_id: 'own-drive', file_id: 'new-temp-file', expire_sec: 900 })
      expect(request.headers?.Authorization).toBe('Bearer open-access-token')
      return json({ url: 'https://cdn.example.com/original.mp4?signature=fixture' })
    }
    throw new Error(`unexpected path ${path}`)
  }
}

const source: CloudDriveShareFile = {
  provider: 'aliyun',
  fileID: 'source-file',
  driveID: 'source-drive',
  fileName: '01.mp4',
  size: 123456,
  isDirectory: false,
  isVideo: true,
  relativePath: 'Season/01.mp4'
}

const confirmation: CloudDriveTemporaryTransferConfirmation = {
  confirmed: true,
  shareID: 'share-id',
  fileID: 'source-file',
  driveID: 'source-drive',
  fileName: '01.mp4',
  size: 123456
}

describe('Aliyun temporary original playback', () => {
  it('rejects a mismatched single-file confirmation before any request', async () => {
    const http = new MockHttp()
    const client = new AliyunClient(http)
    await expect(client.playbackInfo(source, 'share-id', '', {
      accessToken: 'access-secret',
      ownDriveID: 'own-drive',
      temporaryTransfer: { ...confirmation, size: 999 }
    })).rejects.toThrow('不一致')
    expect(http.requests).toHaveLength(0)
  })

  it('copies exactly one file, verifies its identity, plays it and deletes only that copy', async () => {
    const http = new MockHttp()
    const client = new AliyunClient(http)
    const info = await client.playbackInfo({ ...source, size: undefined }, 'share-id', '', {
      accessToken: 'access-secret',
      ownDriveID: 'own-drive',
      temporaryTransfer: confirmation
    })
    expect(info.right).toBe('confirmed-temporary-own-file')
    expect(info.temporaryCopy).toEqual({
      driveID: 'own-drive', fileID: 'new-temp-file', parentID: 'root', fileName: '01.mp4', size: 123456
    })
    expect(info.url).toContain('original.mp4')
    expect(info.format).toBe('mp4')
    expect(info.qualityLabel).toBe('原画 · MP4')
    expect(http.requests.filter((request) => new URL(request.url).pathname === '/adrive/v2/batch')).toHaveLength(1)
    await expect(info.cleanupTemporaryCopy?.()).resolves.toEqual({ fileID: 'new-temp-file', state: 'trashed' })
    const deleteRequest = http.requests.at(-2)
    expect(JSON.parse(String(deleteRequest?.body))).toMatchObject({
      requests: [{ url: '/file/delete', body: { drive_id: 'own-drive', file_id: 'new-temp-file' } }]
    })
  })

  it('requires confirmation and makes zero copy requests when share original is unavailable', async () => {
    const http = new MockHttp()
    http.shareOriginalFails = true
    const client = new AliyunClient(http)
    let required: unknown
    try {
      await client.playbackInfo(source, 'share-id', '', {
        accessToken: 'access-secret',
        ownDriveID: 'own-drive'
      })
    } catch (error) {
      required = error
    }
    expect(required).toBeInstanceOf(AliyunTransferConfirmationRequiredError)
    expect((required as AliyunTransferConfirmationRequiredError).shareID).toBe('share-id')
    expect((required as AliyunTransferConfirmationRequiredError).file).toEqual(source)
    expect(http.requests.some((request) =>
      new URL(request.url).pathname === '/adrive/v2/file/get_video_preview_play_info_by_share'
    )).toBe(false)
    expect(http.requests.filter((request) =>
      new URL(request.url).pathname === '/adrive/v2/batch'
    )).toHaveLength(0)
  })

  it('refreshes the ephemeral Open session once on a 400 response', async () => {
    const http = new MockHttp()
    http.failFirstOpen = true
    const client = new AliyunClient(http)
    const info = await client.playbackInfo(source, 'share-id', '', {
      accessToken: 'access-secret',
      ownDriveID: 'own-drive',
      temporaryTransfer: confirmation
    })
    expect(info.url).toContain('original.mp4')
    expect(http.requests.filter((request) => new URL(request.url).pathname === '/alist/ali_open/token')).toHaveLength(1)
    expect(http.requests.filter((request) => new URL(request.url).pathname === '/adrive/v1.0/openFile/getDownloadUrl')).toHaveLength(2)
    await info.cleanupTemporaryCopy?.()
  })
})
