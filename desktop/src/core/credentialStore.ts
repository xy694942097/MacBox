/**
 * Abstract secure credential storage for cloud login sessions.
 * Core services never decide where secrets live; the Electron main process
 * supplies an OS-encrypted store (safeStorage), while tests use memory.
 */
export type CredentialKey = 'quark.session' | 'aliyun.session'

export const CREDENTIAL_KEYS: Record<'quarkSession' | 'aliyunSession', CredentialKey> = {
  quarkSession: 'quark.session',
  aliyunSession: 'aliyun.session'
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
