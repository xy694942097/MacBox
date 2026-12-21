#!/usr/bin/env node
/** Read-only Aliyun share-original API comparison; never prints tokens or URLs. */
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
  const woggSite = bootstrap.sites.find((site) => site.compatibility.kind === 'woggCloud')
  if (!woggSite) throw new Error('Wogg site not configured')
  const detail = await page.evaluate((siteId) => window.macbox.cmsDetail({ siteId, videoId: '83874' }), woggSite.id)
  const source = detail.playSources.find((item) => item.episodes.some((episode) => episode.rawURL.startsWith('wogg://aliyun/')))
  const episode = source?.episodes.find((item) => /(^|\D)01(\D|$)/.test(item.title)) ?? source?.episodes[0]
  if (!episode) throw new Error('Aliyun episode not found')
  const parsed = new URL(episode.rawURL)
  const [shareID, fileID] = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const driveID = parsed.searchParams.get('drive') ?? ''
  const passcode = parsed.searchParams.get('pwd') ?? ''
  const results = await app.evaluate(async ({ safeStorage }, input) => {
    const fs = process.getBuiltinModule('node:fs/promises')
    const encrypted = await fs.readFile(`${input.profile}/credentials/aliyun.session.bin`)
    const credential = JSON.parse(safeStorage.decryptString(encrypted))
    const browserHeaders = {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      Origin: 'https://www.alipan.com',
      Referer: 'https://www.alipan.com/',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
      'X-Canary': 'client=web,app=share,version=v2.3.1'
    }
    const tokenResponse = await fetch('https://api.alipan.com/v2/share_link/get_share_token', {
      method: 'POST', headers: browserHeaders, body: JSON.stringify({ share_id: input.shareID, ...(input.passcode ? { share_pwd: input.passcode } : {}) })
    })
    const tokenBody = await tokenResponse.json()
    if (!tokenBody.share_token) return [{ variant: 'share-token', status: tokenResponse.status, code: tokenBody.code ?? null, hasURL: false }]
    const baseBody = { share_id: input.shareID, file_id: input.fileID, expire_sec: 600 }
    const { Origin: _omitOrigin, ...androidBaseHeaders } = browserHeaders
    const variants = [
      { name: 'web-with-drive', body: { ...baseBody, drive_id: input.driveID }, headers: browserHeaders },
      { name: 'web-without-drive', body: baseBody, headers: browserHeaders },
      { name: 'android-without-drive', body: baseBody, headers: {
        ...androidBaseHeaders,
        Referer: 'https://www.aliyundrive.com/',
        'X-Canary': 'client=Android,app=adrive,version=v4.3.1'
      } }
    ]
    const output = []
    for (const variant of variants) {
      try {
        const response = await fetch('https://api.alipan.com/v2/file/get_share_link_download_url', {
          method: 'POST',
          headers: { ...variant.headers, Authorization: `Bearer ${credential.accessToken}`, 'x-share-token': tokenBody.share_token },
          body: JSON.stringify(variant.body),
          signal: AbortSignal.timeout(25_000)
        })
        const text = await response.text()
        let object = {}
        try { object = JSON.parse(text) } catch {}
        output.push({ variant: variant.name, status: response.status, code: object.code ?? null, hasURL: typeof object.download_url === 'string' && object.download_url.length > 0, nonJSONBytes: object.code || object.download_url ? 0 : text.length })
      } catch (error) {
        output.push({ variant: variant.name, status: null, code: error?.cause?.code ?? error?.name ?? 'network-error', hasURL: false })
      }
    }
    return output
  }, { profile, shareID, fileID, driveID, passcode })
  console.log(`ALIYUN_ORIGINAL_API_COMPARE ${JSON.stringify(results)}`)
} catch (error) {
  console.error(`ALIYUN_ORIGINAL_PROBE_ERROR ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
}
