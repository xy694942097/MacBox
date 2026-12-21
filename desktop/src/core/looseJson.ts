/**
 * Unknown-safe JSON accessors for provider responses. Kept separate from
 * jsonValue.ts (which models the TVBox config tree) so protocol parsing can
 * stay strictly typed without `any`.
 */

export type UnknownRecord = Record<string, unknown>

export function recordOf(value: unknown): UnknownRecord | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as UnknownRecord
  }
  return undefined
}

export function arrayOf(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
}

export function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function looseStringOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return value ? '1' : '0'
  return undefined
}

export function nonEmptyStringOf(value: unknown): string | undefined {
  const raw = looseStringOf(value)
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed === '' ? undefined : trimmed
}

export function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

export function intOf(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : undefined
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined
  }
  return undefined
}

export function boolOf(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  return undefined
}
