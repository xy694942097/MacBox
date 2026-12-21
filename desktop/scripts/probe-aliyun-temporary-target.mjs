#!/usr/bin/env node
/** Read-only exact-target and credential-shape check; never prints secrets or URLs. */
import { _electron as electron } from 'playwright-core'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const profile = process.env.MACBOX_ALIYUN_TEST_PROFILE
if (!profile) throw new Error('MACBOX_ALIYUN_TEST_PROFILE is required')
const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: root, timeout: 30_000 })
try {
  const page = await app.firstWindow()
  const bootstrap = await page.evaluate(() => window.macbox.bootstrap())
  const site = bootstrap.sites.find((item) => item.compatibility.kind === 'woggCloud')
  const detail = await page.evaluate((siteId) => window.macbox.cmsDetail({ siteId, videoId: '83874' }), site.id)
  if (detail.summary.name !== 'JOJO的奇妙冒险 不灭钻石') throw new Error('Unexpected detail')
  const source = detail.playSources.find((item) => item.episodes.some((episode) => episode.rawURL.startsWith('wogg://aliyun/')))
  const episode = source?.episodes.find((item) => /(^|\D)01(\D|$)/.test(item.title)) ?? source?.episodes[0]
  const parsed = new URL(episode.rawURL)
  const [shareID, fileID] = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const driveID = parsed.searchParams.get('drive') ?? ''
  const passcode = parsed.searchParams.get('pwd') ?? ''
  const result = await app.evaluate(async ({ safeStorage }, input) => {
    const fs = process.getBuiltinModule('node:fs/promises')
    const credential = JSON.parse(safeStorage.decryptString(await fs.readFile(`${input.profile}/credentials/aliyun.session.bin`)))
    const headers = {
      Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json',
      Origin: 'https://www.alipan.com', Referer: 'https://www.alipan.com/',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
      'X-Canary': 'client=web,app=share,version=v2.3.1'
    }
    const tokenResponse = await fetch('https://api.alipan.com/v2/share_link/get_share_token', {
      method: 'POST', headers, body: JSON.stringify({ share_id: input.shareID, ...(input.passcode ? { share_pwd: input.passcode } : {}) })
    })
    const token = await tokenResponse.json()
    if (!token.share_token) throw new Error(`Share token HTTP ${tokenResponse.status}`)
    const queue = ['root']
    const visited = new Set()
    while (queue.length && visited.size < 80) {
      const parent = queue.shift()
      if (visited.has(parent)) continue
      visited.add(parent)
      const response = await fetch('https://api.alipan.com/adrive/v3/file/list', {
        method: 'POST', headers: { ...headers, 'x-share-token': token.share_token },
        body: JSON.stringify({ share_id: input.shareID, parent_file_id: parent, limit: 200, order_by: 'name', order_direction: 'ASC' })
      })
      const listing = await response.json()
      for (const item of listing.items ?? []) {
        if (item.file_id === input.fileID) return {
          credentialShape: {
            hasAccessToken: typeof credential.accessToken === 'string' && credential.accessToken.length > 0,
            hasRefreshToken: typeof credential.refreshToken === 'string' && credential.refreshToken.length > 0,
            hasDefaultDriveID: typeof credential.defaultDriveID === 'string' && credential.defaultDriveID.length > 0
          },
          source: { shareID: input.shareID, fileID: item.file_id, driveID: item.drive_id, fileName: item.name, size: item.size, parentID: item.parent_file_id }
        }
        if (item.type === 'folder') queue.push(item.file_id)
      }
    }
    throw new Error('Exact source file not found')
  }, { profile, shareID, fileID, driveID, passcode })
  console.log(`ALIYUN_TARGET_READ_ONLY_CHECK ${JSON.stringify(result)}`)
} catch (error) {
  console.error(`ALIYUN_TARGET_CHECK_ERROR ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
}
