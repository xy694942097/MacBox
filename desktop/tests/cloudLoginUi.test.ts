import { describe, expect, it } from 'vitest'
import { cloudAuthBadgeText, formatCountdown, formatSavedAt } from '../src/shared/cloudLogin'
import { renderLoginQrDataUrl } from '../src/shared/qrCode'

describe('Quark login UI helpers', () => {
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

  it('labels logged-out and logged-in Quark states', () => {
    const base = {
      provider: 'quark' as const,
      displayName: '夸克网盘',
      loggedIn: false,
      configured: true as const
    }
    expect(cloudAuthBadgeText(base)).toBe('未登录')
    expect(cloudAuthBadgeText({ ...base, loggedIn: true })).toBe('已登录')
  })

  it('renders a fixture login URL locally without leaking the input', async () => {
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
