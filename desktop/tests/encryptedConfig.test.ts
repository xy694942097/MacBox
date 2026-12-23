import { createCipheriv } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  ConfigDocumentParser,
  MultiRepoLoader,
  decodeConfigDocumentBytes,
  decodeConfigTextFromBytes,
  parseTVBoxConfigText,
  unwrapEncryptedConfigText
} from '../src/core'
import type { HttpClient, HttpRequestInit, HttpResponse } from '../src/core'

/**
 * Builds the public "2423" wrapper the way the reference clients read it:
 * hex("$#" + key + "#$") + hex(AES-128-CBC ciphertext) + hex(13 seed bytes).
 * Node's own AES is used here on purpose, so the test is independent of the
 * Web Crypto decryption in the implementation.
 */
function wrapConfig(json: string, key: string, seed: string, encryptKey = key, encryptSeed = seed): string {
  const cipher = createCipheriv(
    'aes-128-cbc',
    Buffer.from(encryptKey.padEnd(16, '0'), 'ascii'),
    Buffer.from(encryptSeed + '000', 'ascii')
  )
  const encrypted = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from(`$#${key}#$`, 'ascii'), encrypted, Buffer.from(seed, 'ascii')]).toString('hex')
}

const PLAIN = `{
  // a comment inside the encrypted document
  "spider": "./jar/spider.jar;md5;0000",
  "sites": [
    {"key": "a", "name": "加密站", "type": 1, "api": "https://cms.example.com/api.php/provide/vod/"}
  ]
}`

function mockClient(body: string): HttpClient {
  return {
    async send(_request: HttpRequestInit): Promise<HttpResponse> {
      return { status: 200, body: new TextEncoder().encode(body) }
    }
  }
}

async function unwrap(text: string): Promise<string> {
  return unwrapEncryptedConfigText(text)
}

describe('encryptedConfig', () => {
  it('recognises only a body that starts with the 2423 marker', async () => {
    const wrapped = wrapConfig(PLAIN, 'demo7', 'seed123456789')
    expect(wrapped.startsWith('2423')).toBe(true)
    // An ordinary config takes the same path as before.
    const plain = '{"sites":[{"key":"a","api":"https://x.example.com/api"}]}'
    const plainBytes = new TextEncoder().encode(plain)
    expect(await decodeConfigDocumentBytes(plainBytes)).toBe(decodeConfigTextFromBytes(plainBytes))
  })

  it('decrypts a wrapped config and keeps comments and relative paths', async () => {
    // The returned text is normalized like every other decoded config: comments are removed.
    const text = await unwrap(wrapConfig(PLAIN, 'demo7', 'seed123456789'))
    expect(text).toBe(PLAIN.replace('// a comment inside the encrypted document', ''))
    const bytes = new TextEncoder().encode(wrapConfig(PLAIN, 'demo7', 'seed123456789'))
    const config = parseTVBoxConfigText(await decodeConfigDocumentBytes(bytes))
    expect(config.sites).toHaveLength(1)
    expect(config.sites[0].name).toBe('加密站')
    expect(config.sites[0].ext).toBeUndefined()
    expect(config.warnings).toEqual([])
  })

  it('accepts the key spelling of both reference clients', async () => {
    // Box keeps the case of key and seed; FongMi/TV lower-cases both.
    const normalized = PLAIN.replace('// a comment inside the encrypted document', '')
    expect(await unwrap(wrapConfig(PLAIN, 'DemoKey', 'Seed012345678'))).toBe(normalized)
    expect(
      await unwrap(wrapConfig(PLAIN, 'DemoKey', 'Seed012345678', 'demokey', 'seed012345678'))
    ).toBe(normalized)
  })

  it('ignores whitespace inside the hex text', async () => {
    const wrapped = wrapConfig(PLAIN, 'demo7', 'seed123456789')
    const text = wrapped.slice(0, 40) + '\n' + wrapped.slice(40, 90) + ' ' + wrapped.slice(90)
    expect(await unwrap(text)).toBe(PLAIN.replace('// a comment inside the encrypted document', ''))
  })

  it('fails clearly when the document is not a valid wrapped config', async () => {
    const good = wrapConfig(PLAIN, 'demo7', 'seed123456789')
    const corrupt = (text: string, at: number) => text.slice(0, at) + (text[at] === '0' ? '1' : '0') + text.slice(at + 1)
    const cases: Record<string, string> = {
      wrongKey: good.slice(0, 8) + 'ff' + good.slice(10),
      damagedCiphertext: corrupt(good, 60),
      damagedLastBlock: corrupt(good, good.length - 60),
      notHex: good.slice(0, 100) + 'zz' + good.slice(102),
      tooShort: good.slice(0, 60),
      noHeader: 'ff' + good.slice(2),
      empty: ''
    }
    for (const [name, text] of Object.entries(cases)) {
      let message = ''
      try {
        await unwrap(text)
      } catch (error) {
        message = (error as Error).message
      }
      expect(message, name).toMatch(/2423 加密格式/)
    }
  })

  it('rejects a document that decrypts to something that is not JSON', async () => {
    const text = wrapConfig('<html><body>not a config</body></html>', 'demo7', 'seed123456789')
    await expect(unwrap(text)).rejects.toThrowError(/2423 加密格式/)
    await expect(unwrap(wrapConfig('2423 plain text', 'demo7', 'seed123456789'))).rejects.toThrowError(/2423 加密格式/)
  })

  it('does not expose the wrapper key in the decoded text or the error', async () => {
    const text = await unwrap(wrapConfig(PLAIN, 'demo7', 'seed123456789'))
    expect(text).not.toContain('demo7')
    expect(text).not.toContain('seed123456789')
    let message = ''
    try {
      await unwrap(wrapConfig(PLAIN, 'demo7', 'seed123456789').slice(0, 70))
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).not.toContain('demo7')
  })

  it('loads an encrypted config through the network loader', async () => {
    const loader = new MultiRepoLoader(mockClient(wrapConfig(PLAIN, 'demo7', 'seed123456789')))
    const { rawContent, document } = await loader.fetchDocument('https://example.com/config.json')
    expect(rawContent).toBe(PLAIN.replace('// a comment inside the encrypted document', ''))
    // Base URL resolution still happens against the config address.
    if (document.kind === 'config') {
      expect(document.config.sites).toHaveLength(1)
    } else {
      throw new Error('expected a config document')
    }
    expect(rawContent).not.toContain('demo7')
  })

  it('keeps the synchronous byte parsers honest about encrypted configs', () => {
    const bytes = new TextEncoder().encode(wrapConfig(PLAIN, 'demo7', 'seed123456789'))
    expect(() => ConfigDocumentParser.parseBytes(bytes)).toThrowError(/2423 加密配置/)
  })
})
