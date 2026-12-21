#!/usr/bin/env node
/** Open the real Aliyun login UI in an isolated, non-installed test app. */
import { _electron as electron } from 'playwright-core'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const profile = process.env.MACBOX_ALIYUN_TEST_PROFILE || await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-aliyun-login-'))
await fs.mkdir(profile, { recursive: true, mode: 0o700 })
const app = await electron.launch({
  args: ['.', `--user-data-dir=${profile}`],
  cwd: root,
  env: { ...process.env, NODE_ENV: 'production' }
})
try {
  const window = await app.firstWindow()
  await window.getByTestId('open-cloud-login').click()
  await window.getByTestId('cloud-aliyun-start').click()
  await window.getByTestId('cloud-aliyun-qr-panel').waitFor({ state: 'visible', timeout: 90_000 })
  const state = await window.getByTestId('cloud-aliyun-qr-panel').getAttribute('data-state')
  if (state === 'starting') {
    await window.waitForFunction(() => document.querySelector('[data-testid="cloud-aliyun-qr-panel"]')?.getAttribute('data-state') !== 'starting', undefined, { timeout: 90_000 })
  }
  const finalState = await window.getByTestId('cloud-aliyun-qr-panel').getAttribute('data-state')
  if (finalState !== 'waiting') {
    const error = await window.getByTestId('cloud-qr-error').textContent().catch(() => null)
    throw new Error(error || `Aliyun QR did not become ready (state=${finalState ?? 'unknown'})`)
  }
  await window.bringToFront()
  console.log(`ALIYUN_QR_READY profile=${profile} pid=${app.process().pid ?? 'unknown'}`)
  void (async () => {
    try {
      await window.waitForFunction(() => {
        const state = document.querySelector('[data-testid="cloud-aliyun-qr-panel"]')?.getAttribute('data-state')
        return state === 'scanned' || state === 'authorized' || state === 'expired' || state === 'error'
      }, undefined, { timeout: 600_000 })
      let resultState = await window.getByTestId('cloud-aliyun-qr-panel').getAttribute('data-state')
      console.log(`ALIYUN_QR_STATE ${resultState}`)
      if (resultState === 'scanned') {
        await window.waitForFunction(() => {
          const state = document.querySelector('[data-testid="cloud-aliyun-qr-panel"]')?.getAttribute('data-state')
          return state === 'authorized' || state === 'expired' || state === 'error'
        }, undefined, { timeout: 600_000 })
        resultState = await window.getByTestId('cloud-aliyun-qr-panel').getAttribute('data-state')
        console.log(`ALIYUN_QR_FINAL ${resultState}`)
      }
      if (resultState === 'error') {
        const text = await window.getByTestId('cloud-qr-error').textContent().catch(() => null)
        console.log(`ALIYUN_QR_ERROR ${text ?? 'unknown redacted UI error'}`)
      }
      if (resultState === 'authorized') {
        const badge = await window.getByTestId('cloud-aliyun-badge').textContent()
        console.log(`ALIYUN_AUTH_BADGE ${badge}`)
      }
    } catch (error) {
      console.log(`ALIYUN_QR_OBSERVER ${error instanceof Error ? error.message : String(error)}`)
    }
  })()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  await app.close().catch(() => undefined)
  process.exitCode = 1
  process.exit()
}
await new Promise(() => {})
