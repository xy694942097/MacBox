export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message || ''
    // Electron prefixes invoke errors with "Error invoking remote method ...".
    const cleaned = message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    return cleaned || '未知错误'
  }
  return String(error)
}
