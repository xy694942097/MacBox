export function requireString(value: unknown, name: string, maxLength = 2048): string {
  if (typeof value !== 'string') throw new Error(`参数 ${name} 无效`)
  const trimmed = value.trim()
  if (trimmed === '') throw new Error(`参数 ${name} 不能为空`)
  if (trimmed.length > maxLength) throw new Error(`参数 ${name} 过长`)
  return trimmed
}

export function requirePage(value: unknown): number {
  const page = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(page)) return 1
  return Math.min(100000, Math.max(1, Math.trunc(page)))
}

export function optionalString(value: unknown, maxLength = 200): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error('参数无效')
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (trimmed.length > maxLength) throw new Error('参数过长')
  return trimmed
}

export function requireFiniteNumber(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`参数 ${name} 无效`)
  }
  return value
}

export function requireIndex(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10000) {
    throw new Error(`参数 ${name} 无效`)
  }
  return value
}
