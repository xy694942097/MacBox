import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CredentialDecryptionError,
  CredentialEncryption,
  CredentialStorageUnavailableError,
  EncryptedFileCredentialStore
} from '../src/main/secureCredentialStore'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-credential-store-'))
  tempDirs.push(dir)
  return dir
}

function fakeEncryption(available = true): CredentialEncryption {
  return {
    isAvailable: () => available,
    encrypt: (plainText) => Buffer.from(`enc:${Buffer.from(plainText).toString('base64')}`),
    decrypt: (encrypted) => {
      const text = Buffer.from(encrypted).toString('utf8')
      if (!text.startsWith('enc:')) throw new Error('invalid ciphertext')
      return Buffer.from(text.slice(4), 'base64').toString('utf8')
    }
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('EncryptedFileCredentialStore', () => {
  it('round-trips encrypted Quark credentials with 0600 permissions and no plaintext', async () => {
    const dir = await makeTempDir()
    const store = new EncryptedFileCredentialStore(dir, fakeEncryption())
    const secretValue = JSON.stringify({ cookie: 'fixture-session-value', savedAt: 1 })
    await store.save('quark.session', secretValue)
    expect(await store.load('quark.session')).toBe(secretValue)

    const file = path.join(dir, 'quark.session.bin')
    // Windows does not expose POSIX permission bits via fs.stat().mode;
    // macOS/Linux keep the strict 0600 assertion unchanged.
    if (process.platform !== 'win32') {
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    }
    const raw = await fs.readFile(file, 'utf8')
    expect(raw.startsWith('enc:')).toBe(true)
    expect(raw).not.toContain('fixture-session-value')
    expect(raw).not.toContain('cookie')

    await store.remove('quark.session')
    expect(await store.load('quark.session')).toBeUndefined()
  })

  it('refuses to read or write when system encryption is unavailable', async () => {
    const dir = await makeTempDir()
    const store = new EncryptedFileCredentialStore(dir, fakeEncryption(false))
    await expect(store.save('quark.session', '{"session":"fixture"}')).rejects.toBeInstanceOf(
      CredentialStorageUnavailableError
    )
    await expect(store.load('quark.session')).rejects.toBeInstanceOf(
      CredentialStorageUnavailableError
    )
    expect(await fs.readdir(dir)).toEqual([])
  })

  it('rejects corrupted or undecryptable credential files', async () => {
    const dir = await makeTempDir()
    const store = new EncryptedFileCredentialStore(dir, fakeEncryption())
    await store.save('quark.session', '{"session":"fixture"}')
    await fs.writeFile(path.join(dir, 'quark.session.bin'), 'tampered', { mode: 0o600 })
    await expect(store.load('quark.session')).rejects.toBeInstanceOf(CredentialDecryptionError)
  })
})
