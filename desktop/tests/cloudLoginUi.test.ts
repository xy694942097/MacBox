import { describe, expect, it } from 'vitest'
import {
  cloudAuthBadgeText,
  formatCountdown,
  formatSavedAt,
  isSafeQrImageUrl
} from '../src/shared/cloudLogin'
import { renderLoginQrDataUrl } from '../src/shared/qrCode'

describe('cloud login UI helpers', () => {
  it('formats QR countdown timers safely', () => {
    expect(formatCountdown(0)).toBe('00:00')
    expect(formatCountdown(-5)).toBe('00:00')
    expect(formatCountdown(65)).toBe('01:05')
    expect(formatCountdown(300)).toBe('05:00')
    expect(formatCountdown(Number.NaN)).toBe('00:00')
  })

  it('formats saved timestamps and ignores invalid values', () => {
    expect(formatSavedAt(undefined)).toBe('')
    expect(formatSavedAt('not-a-date')).toBe('')
    expect(formatSavedAt('2026-12-21T10:00:00.000Z')).not.toBe('')
  })

  it('labels unconfigured, logged-out and logged-in providers', () => {
    const base = {
      provider: 'quark' as const,
      displayName: '夸克网盘',
      loggedIn: false,
      configured: true
    }
    expect(cloudAuthBadgeText(base)).toBe('未登录')
    expect(cloudAuthBadgeText({ ...base, loggedIn: true })).toBe('已登录')
    expect(
      cloudAuthBadgeText({ ...base, provider: 'aliyun', configured: false })
    ).toBe('未配置（受阻）')
  })

  it('allows only HTTPS or inline base64 image QR URLs', () => {
    expect(isSafeQrImageUrl('https://openapi.alipan.com/qr/example.png')).toBe(true)
    expect(isSafeQrImageUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
    expect(isSafeQrImageUrl('http://example.com/qr.png')).toBe(false)
    expect(isSafeQrImageUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeQrImageUrl('')).toBe(false)
    expect(isSafeQrImageUrl(undefined)).toBe(false)
  })

  it('renders a login URL into a local PNG data URL without leaking the input', async () => {
    const sampleA = 'https://example.test/qr-smoke-a'
    const sampleB = 'https://example.test/qr-smoke-b'
    const imageA = await renderLoginQrDataUrl(sampleA)
    const imageB = await renderLoginQrDataUrl(sampleB)
    expect(imageA.startsWith('data:image/png;base64,')).toBe(true)
    expect(imageA.length).toBeGreaterThan(100)
    expect(imageA).not.toBe(imageB)
    expect(imageA).not.toContain('qr-smoke-a')
    await expect(renderLoginQrDataUrl('')).rejects.toThrow('二维码内容为空')
  })
})
