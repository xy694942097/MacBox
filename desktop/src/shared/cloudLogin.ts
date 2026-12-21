import type { CloudProviderAuthView } from './ipc'

export function formatCountdown(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function formatSavedAt(iso: string | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function cloudAuthBadgeText(view: CloudProviderAuthView): string {
  if (!view.configured) return '未配置（受阻）'
  return view.loggedIn ? '已登录' : '未登录'
}

/**
 * Accept only HTTPS image addresses or inline base64 image data for QR images.
 * Anything else is rejected before render.
 */
export function isSafeQrImageUrl(value: string | undefined): value is string {
  if (!value) return false
  const trimmed = value.trim()
  if (trimmed === '') return false
  if (trimmed.toLowerCase().startsWith('https://')) return true
  return /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)
}
