/**
 * Encrypted-at-rest credential store used by the Electron main process.
 * Pure file/encryption injection keeps it testable; production wires Electron
 * `safeStorage` (Keychain-backed on macOS) in `ipc.ts`. Plaintext is never
 * written to disk, and the store refuses to operate when system encryption is
 * unavailable instead of silently falling back.
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { CREDENTIAL_KEYS, CredentialKey, CredentialStore } from '../core'

export interface CredentialEncryption {
  isAvailable(): boolean
  encrypt(plainText: string): Uint8Array
  decrypt(encrypted: Uint8Array): string
}

export class CredentialStorageUnavailableError extends Error {
  constructor() {
    super('系统安全存储不可用，无法保存或读取云盘登录凭证；请确认系统钥匙串/安全存储可用后重试')
    this.name = 'CredentialStorageUnavailableError'
  }
}

export class CredentialDecryptionError extends Error {
  constructor() {
    super('系统安全存储中的云盘凭证无法解密，请重新登录')
    this.name = 'CredentialDecryptionError'
  }
}

function isCredentialKey(value: string): value is CredentialKey {
  return Object.values(CREDENTIAL_KEYS).includes(value as CredentialKey)
}

function isMissingFileError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}

export class EncryptedFileCredentialStore implements CredentialStore {
  private readonly baseDir: string
  private readonly encryption: CredentialEncryption

  constructor(baseDir: string, encryption: CredentialEncryption) {
    this.baseDir = baseDir
    this.encryption = encryption
  }

  private fileFor(key: CredentialKey): string {
    if (!isCredentialKey(key)) {
      throw new Error('不支持的凭证键')
    }
    return path.join(this.baseDir, `${key}.bin`)
  }

  private requireEncryption(): void {
    if (!this.encryption.isAvailable()) {
      throw new CredentialStorageUnavailableError()
    }
  }

  async load(key: CredentialKey): Promise<string | undefined> {
    this.requireEncryption()
    const file = this.fileFor(key)
    let encrypted: Buffer
    try {
      encrypted = await fs.readFile(file)
    } catch (error) {
      if (isMissingFileError(error)) return undefined
      throw error
    }
    try {
      const plain = this.encryption.decrypt(new Uint8Array(encrypted))
      if (typeof plain !== 'string' || plain === '') {
        throw new Error('empty credential')
      }
      return plain
    } catch {
      throw new CredentialDecryptionError()
    }
  }

  async save(key: CredentialKey, value: string): Promise<void> {
    this.requireEncryption()
    if (typeof value !== 'string' || value === '') {
      throw new Error('凭证内容无效')
    }
    const file = this.fileFor(key)
    const encrypted = this.encryption.encrypt(value)
    await fs.mkdir(this.baseDir, { recursive: true, mode: 0o700 })
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`
    try {
      await fs.writeFile(temp, encrypted, { mode: 0o600 })
      await fs.chmod(temp, 0o600)
      await fs.rename(temp, file)
      await fs.chmod(file, 0o600)
    } catch (error) {
      await fs.unlink(temp).catch(() => undefined)
      throw error
    }
  }

  async remove(key: CredentialKey): Promise<void> {
    const file = this.fileFor(key)
    try {
      await fs.unlink(file)
    } catch (error) {
      if (isMissingFileError(error)) return
      throw error
    }
  }
}
