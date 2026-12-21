/**
 * Loose JSON helpers matching MacBoxCore's `JSONValue` semantics.
 * Pure TypeScript: no Electron, DOM or Node-specific imports.
 */

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue }

export type JsonObject = { [key: string]: JsonValue }

export function isNull(value: JsonValue | undefined): boolean {
  return value === null || value === undefined
}

export function asObject(value: JsonValue | undefined): JsonObject | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as JsonObject
  }
  return undefined
}

export function asArray(value: JsonValue | undefined): JsonValue[] | undefined {
  return Array.isArray(value) ? value : undefined
}

export function numberValue(value: JsonValue | undefined): number | undefined {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

export function intValue(value: JsonValue | undefined): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : undefined
  }
  if (typeof value === 'string') {
    const text = value.trim()
    if (/^[+-]?\d+$/.test(text)) {
      const parsed = Number.parseInt(text, 10)
      return Number.isFinite(parsed) ? parsed : undefined
    }
    const parsed = Number(text)
    return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined
  }
  return undefined
}

export function boolValue(value: JsonValue | undefined): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    switch (value.trim().toLowerCase()) {
      case '1':
      case 'true':
      case 'yes':
      case 'on':
      case '是':
        return true
      case '0':
      case 'false':
      case 'no':
      case 'off':
      case '否':
      case '':
        return false
      default:
        return undefined
    }
  }
  return undefined
}

/** Tolerates numeric/boolean values where providers sometimes put strings. */
export function looseString(value: JsonValue | undefined): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined
    if (Number.isInteger(value)) return String(value)
    return String(value)
  }
  if (typeof value === 'boolean') return value ? '1' : '0'
  return undefined
}

export function nonEmptyString(value: JsonValue | undefined): string | undefined {
  const raw = looseString(value)
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed === '' ? undefined : trimmed
}

export function getString(object: JsonObject, key: string): string | undefined {
  return looseString(object[key])
}

export function getNonEmptyString(object: JsonObject, key: string): string | undefined {
  return nonEmptyString(object[key])
}

export function getInt(object: JsonObject, key: string): number | undefined {
  return intValue(object[key])
}

export function getBool(object: JsonObject, key: string): boolean | undefined {
  return boolValue(object[key])
}

export function getArray(object: JsonObject, key: string): JsonValue[] | undefined {
  return asArray(object[key])
}

export function getObject(object: JsonObject, key: string): JsonObject | undefined {
  return asObject(object[key])
}

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes)
}

export function decodeTextBytes(bytes: Uint8Array): string | undefined {
  if (bytes.length === 0) return undefined
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2))
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2))
    }
  }
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  try {
    return utf8.decode(bytes)
  } catch {
    // Fall through to UTF-16 like the Swift prototype did.
  }
  const sample = bytes.length > 64 ? bytes.subarray(0, 64) : bytes
  let zeroOdd = 0
  let zeroEven = 0
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) {
      if (i % 2 === 0) zeroEven += 1
      else zeroOdd += 1
    }
  }
  if (zeroOdd + zeroEven > 0) {
    try {
      return new TextDecoder(zeroOdd >= zeroEven ? 'utf-16le' : 'utf-16be').decode(bytes)
    } catch {
      return undefined
    }
  }
  try {
    return new TextDecoder('utf-16le').decode(bytes)
  } catch {
    return undefined
  }
}
