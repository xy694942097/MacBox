#!/usr/bin/env node
/** Read-only reconciliation for the one authorized name+size; prints no other files. */
import { _electron as electron } from 'playwright-core'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const profile = process.env.MACBOX_ALIYUN_TEST_PROFILE
if (!profile) throw new Error('MACBOX_ALIYUN_TEST_PROFILE is required')
const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: root, timeout: 30_000 })
try {
  await app.firstWindow()
  const result = await app.evaluate(async ({ safeStorage }, input) => {
    const fs = process.getBuiltinModule('node:fs/promises')
    const credential = JSON.parse(safeStorage.decryptString(await fs.readFile(`${input.profile}/credentials/aliyun.session.bin`)))
    const headers = {
      Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json',
      Authorization: `Bearer ${credential.accessToken}`, Origin: 'https://www.alipan.com', Referer: 'https://www.alipan.com/',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
      'X-Canary': 'client=web,app=share,version=v2.3.1'
    }
    const read = async (url, body) => {
      const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) })
      const object = await response.json().catch(() => ({}))
      return { status: response.status, code: object.code ?? null, items: object.items ?? [] }
    }
    const filter = (items) => items.filter((item) => input.fileID
      ? item.file_id === input.fileID
      : item.name === input.fileName && item.size === input.size).map((item) => ({
      fileID: item.file_id, fileName: item.name, size: item.size, parentID: item.parent_file_id,
      createdAt: item.created_at, updatedAt: item.updated_at, trashed: item.trashed === true
    }))
    const root = await read('https://api.alipan.com/adrive/v3/file/list', {
      drive_id: credential.defaultDriveID, parent_file_id: 'root', limit: 200, all: false, order_by: 'updated_at', order_direction: 'DESC'
    })
    const trash = await read('https://api.alipan.com/adrive/v2/recyclebin/list', {
      drive_id: credential.defaultDriveID, limit: 200, order_by: 'updated_at', order_direction: 'DESC'
    })
    const exact = input.fileID ? await (async () => {
      const response = await fetch('https://api.alipan.com/v2/file/get', {
        method: 'POST', headers, signal: AbortSignal.timeout(25_000),
        body: JSON.stringify({ drive_id: credential.defaultDriveID, file_id: input.fileID })
      })
      const item = await response.json().catch(() => ({}))
      return {
        status: response.status, code: item.code ?? null, fileID: item.file_id ?? input.fileID,
        fileName: item.name ?? null, size: item.size ?? null, parentID: item.parent_file_id ?? null,
        trashed: item.trashed === true
      }
    })() : null
    return {
      root: { status: root.status, code: root.code, matches: filter(root.items) },
      trash: { status: trash.status, code: trash.code, matches: filter(trash.items) },
      exact
    }
  }, { profile, fileName: '01.mp4', size: 559741579, fileID: process.env.MACBOX_ALIYUN_TEMP_FILE_ID ?? '' })
  console.log(`ALIYUN_TEMPORARY_COPY_RECONCILIATION ${JSON.stringify(result)}`)
} catch (error) {
  console.error(`ALIYUN_TEMPORARY_RECONCILIATION_ERROR ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
}
