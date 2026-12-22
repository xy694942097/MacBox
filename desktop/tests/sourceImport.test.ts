import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))

import { StateStore } from '../src/main/store'

function imageWrappedConfig(text: string): Uint8Array {
  const prefix = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
  const payload = new TextEncoder().encode(`alFoySJl**${Buffer.from(text, 'utf8').toString('base64')}`)
  return new Uint8Array([...prefix, ...payload])
}

describe('TVBox remote source import', () => {
  let stateDir: string
  const previousStateDir = process.env.MACBOX_STATE_DIR
  const previousDefaults = process.env.MACBOX_DISABLE_AUTO_DEFAULTS

  beforeEach(async () => {
    stateDir = await mkdtemp(path.join(os.tmpdir(), 'macbox-item110-'))
    process.env.MACBOX_STATE_DIR = stateDir
    process.env.MACBOX_DISABLE_AUTO_DEFAULTS = '1'
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    if (previousStateDir === undefined) delete process.env.MACBOX_STATE_DIR
    else process.env.MACBOX_STATE_DIR = previousStateDir
    if (previousDefaults === undefined) delete process.env.MACBOX_DISABLE_AUTO_DEFAULTS
    else process.env.MACBOX_DISABLE_AUTO_DEFAULTS = previousDefaults
    await rm(stateDir, { recursive: true, force: true })
  })

  it('adds the historical 饭太硬 format and exposes a selectable sidebar site', async () => {
    const raw = await readFile(
      new URL('./fixtures/real-fantaiying-49.json', import.meta.url),
      'utf8'
    )
    const requested: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      requested.push(String(input))
      return new Response(imageWrappedConfig(raw), {
        status: 200,
        // Deliberately wrong/misleading MIME: bytes, not suffix or MIME, decide compatibility.
        headers: { 'Content-Type': 'image/x-ms-bmp' }
      })
    }))

    const store = new StateStore()
    await store.init()
    await store.addRemoteConfig('http://www.饭太硬.cc/tv')
    const bootstrap = store.bootstrapPayload()
    expect(requested).toEqual(['http://www.xn--sss604efuw.cc/tv'])
    expect(bootstrap.configs).toHaveLength(1)
    expect(bootstrap.configs[0].url).toBe('http://www.xn--sss604efuw.cc/tv')
    expect(bootstrap.sites).toHaveLength(49)
    const wogg = bootstrap.sites.find((site) => site.key === '玩偶')
    expect(wogg?.compatibility.kind).toBe('woggCloud')
    expect(bootstrap.selectedSiteId).toBeTruthy()
    const initial = bootstrap.sites.find((site) => site.id === bootstrap.selectedSiteId)
    expect(initial?.compatibility.kind).not.toBe('unsupported')

    // Availability sorting can select another OK source by default; Wogg remains selectable.
    await store.selectSite(wogg!.id)
    expect(store.bootstrapPayload().selectedSiteId).toBe(wogg!.id)
  })
})
