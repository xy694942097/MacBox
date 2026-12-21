import QRCode from 'qrcode'

/**
 * Render a short-lived official login URL into a local PNG data URL.
 * The input and generated image are never logged or persisted.
 */
export async function renderLoginQrDataUrl(loginURL: string): Promise<string> {
  const text = typeof loginURL === 'string' ? loginURL.trim() : ''
  if (text === '') {
    throw new Error('二维码内容为空，无法生成登录二维码')
  }
  return QRCode.toDataURL(text, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 240,
    color: { dark: '#111111', light: '#ffffff' }
  })
}
