/**
 * Abstract secure credential storage for cloud-drive login sessions.
 * Core services never decide where secrets live; the Electron main process
 * supplies an OS-encrypted store (safeStorage), while tests use an in-memory
 * implementation. Values stored here are secrets and must never be logged,
 * returned to the renderer, or written to ordinary state files.
 */

export type CredentialKey = 'quark.session'

export const CREDENTIAL_KEYS: Record<'quarkSession', CredentialKey> = {
  quarkSession: 'quark.session'
}

export interface CredentialStore {
  load(key: CredentialKey): Promise<string | undefined>
  save(key: CredentialKey, value: string): Promise<void>
  remove(key: CredentialKey): Promise<void>
}

export class InMemoryCredentialStore implements CredentialStore {
  private readonly values = new Map<CredentialKey, string>()

  async load(key: CredentialKey): Promise<string | undefined> {
    return this.values.get(key)
  }

  async save(key: CredentialKey, value: string): Promise<void> {
    this.values.set(key, value)
  }

  async remove(key: CredentialKey): Promise<void> {
    this.values.delete(key)
  }
}
