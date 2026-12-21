/**
 * Error/message redaction helpers shared by Wogg and cloud-drive protocols.
 * Login cookies, share tokens, signed playback URLs and passcodes must never
 * appear in thrown errors, UI text or logs.
 */

const SECRET_QUERY_PATTERN =
  /([?&](?:token|stoken|fid_token|share_fid_token|share_token|pwd|passcode|code|sign|signature|auth|key|expires|x-share-token)=)([^&#\s"']+)/gi

export function redactSensitiveText(input: string, secrets: Array<string | undefined | null> = []): string {
  let text = input
  const uniqueSecrets = new Set<string>()
  for (const value of secrets) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed.length >= 3) uniqueSecrets.add(trimmed)
    if (value.length >= 3) uniqueSecrets.add(value)
  }
  for (const secret of uniqueSecrets) {
    text = text.split(secret).join('[已隐藏]')
  }
  text = text.replace(
    /((?:set-)?cookie|x-share-token|authorization)\s*[:=]\s*[^\r\n]+/gi,
    '$1: [已隐藏]'
  )
  text = text.replace(SECRET_QUERY_PATTERN, '$1[已隐藏]')
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, (raw) => {
    try {
      const url = new URL(raw)
      if (url.search || url.pathname.length > 64) {
        return `${url.origin}/[链接已隐藏]`
      }
      return raw
    } catch {
      return '[链接已隐藏]'
    }
  })
  return text
}

export function truncateMessage(input: string, maxLength = 400): string {
  const trimmed = input.trim()
  if (trimmed.length <= maxLength) return trimmed
  return `${trimmed.slice(0, maxLength)}…`
}
