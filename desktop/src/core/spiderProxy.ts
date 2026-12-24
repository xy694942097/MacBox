/** Only the user can choose a single trusted proxy. Rule scripts never see it. */
export type SpiderProxy =
  | { mode: 'auto' | 'direct' }
  | { mode: 'manual'; url: string }

/** Accept one host:port, never Chromium rule lists, credentials or PAC URLs. */
export function parseSpiderProxy(value: unknown): SpiderProxy | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { mode, url } = value as Record<string, unknown>
  if (mode === 'auto' || mode === 'direct') return { mode }
  if (mode !== 'manual' || typeof url !== 'string' || url.length > 320) return undefined
  const match = /^(?:(https?|socks5):\/\/)?([a-z0-9.-]+|\[[a-f0-9:.]+\]):(\d{1,5})\/?$/i.exec(url.trim())
  if (!match) return undefined
  const protocol = match[1]?.toLowerCase() ?? 'http'
  const port = Number(match[3])
  if (!port || port > 65535) return undefined
  try {
    // Use the special-scheme parser for IPv6 and IPv4 even for SOCKS.
    const host = new URL(`http://${match[2]}`).hostname
    if (!host.startsWith('[') && (host.length > 253 || host.split('.').some(
      (label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
    ))) return undefined
    return { mode, url: `${protocol}://${host}:${port}` }
  } catch {
    return undefined
  }
}
