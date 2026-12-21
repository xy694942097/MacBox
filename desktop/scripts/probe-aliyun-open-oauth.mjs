#!/usr/bin/env node
/** Read-only source-compatible Open authorization endpoint comparison; no token/code/URL output. */
import { _electron as electron } from 'playwright-core'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const profile = process.env.MACBOX_ALIYUN_TEST_PROFILE
if (!profile) throw new Error('MACBOX_ALIYUN_TEST_PROFILE is required')
const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: root, timeout: 30_000 })
try {
  await app.firstWindow()
  const results = await app.evaluate(async ({ safeStorage }, input) => {
    const fs = process.getBuiltinModule('node:fs/promises')
    const credential = JSON.parse(safeStorage.decryptString(await fs.readFile(`${input.profile}/credentials/aliyun.session.bin`)))
    const query = new URLSearchParams({
      client_id: 'b8c990e60b18446eb07f5dca30398e8a',
      redirect_uri: 'https://alistgo.com/tool/aliyundrive/callback',
      scope: 'user:base,file:all:read,file:all:write',
      response_type: 'code',
      state: 'Ojo=',
      relogin: 'true'
    }).toString()
    const variants = [
      ['current-users', 'https://open.aliyundrive.com/oauth/users/authorize?', 'POST'],
      ['current-openapi-users', 'https://openapi.alipan.com/oauth/users/authorize?', 'POST'],
      ['current-web-get', 'https://open.aliyundrive.com/oauth/authorize?', 'GET'],
      ['current-web-post', 'https://open.aliyundrive.com/oauth/authorize?', 'POST']
    ]
    const output = []
    for (const [variant, base, method] of variants) {
      try {
        const response = await fetch(base + query, {
          method, redirect: 'manual', signal: AbortSignal.timeout(25_000),
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            Authorization: `Bearer ${credential.accessToken}`, Referer: 'https://www.aliyundrive.com/',
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'
          },
          ...(method === 'POST' ? { body: JSON.stringify({ authorize: 1, scope: 'user:base,file:all:read,file:all:write' }) } : {})
        })
        const text = await response.text()
        let object = {}
        try { object = JSON.parse(text) } catch { /* Report shape only. */ }
        let redirectedCode = ''
        if (typeof object.redirectUri === 'string') {
          try { redirectedCode = new URL(object.redirectUri).searchParams.get('code') ?? '' } catch { /* Shape only. */ }
        }
        output.push({
          variant, status: response.status, bodyBytes: text.length,
          contentType: response.headers.get('content-type') ?? null,
          fields: Object.keys(object).sort(),
          code: typeof object.code === 'string' && response.status >= 400 ? object.code : null,
          message: typeof object.message === 'string' ? object.message.slice(0, 240) : null,
          error: typeof object.error === 'string' ? object.error : null,
          errorDescription: typeof object.error_description === 'string' ? object.error_description.slice(0, 240) : null,
          errorText: response.status >= 400 ? text
            .replace(/<[^>]*>/g, ' ')
            .replace(/(bearer\s+|access_token["'=:\s]+|refresh_token["'=:\s]+)[^\s<]+/gi, '$1[redacted]')
            .replace(/\s+/g, ' ').trim().slice(0, 431) : null,
          hasAuthorizationCode: response.status >= 200 && response.status < 300 && (
            (typeof object.code === 'string' && object.code.length > 0) || redirectedCode.length > 0
          )
        })
      } catch (error) {
        output.push({ variant, status: null, error: error?.cause?.code ?? error?.name ?? 'network-error' })
      }
    }
    return output
  }, { profile })
  console.log(`ALIYUN_OPEN_OAUTH_COMPARE ${JSON.stringify(results)}`)
} catch (error) {
  console.error(`ALIYUN_OPEN_OAUTH_PROBE_ERROR ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
}
