import type { ProxyConfig } from 'electron'
import type { SpiderProxy } from '../core/spiderProxy'

export type ProxyEnvironment = Record<string, string | undefined>

function firstValue(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return undefined
}

function proxyRule(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  let url: URL
  try {
    url = new URL(raw.includes('://') ? raw : `http://${raw}`)
  } catch {
    return undefined
  }
  if (!url.hostname) return undefined
  switch (url.protocol) {
    case 'http:':
      return url.host
    case 'https:':
      return `https://${url.host}`
    case 'socks5:':
    case 'socks5h:':
      return `socks5://${url.host}`
    case 'socks4:':
    case 'socks4a:':
      return `socks4://${url.host}`
    default:
      return undefined
  }
}

/**
 * Converts conventional process proxy variables to Chromium session rules.
 * No system settings are changed. With no variables, the caller leaves the
 * session in its default system-proxy mode.
 */
export function proxyConfigFromEnvironment(env: ProxyEnvironment): ProxyConfig | undefined {
  const httpProxy = firstValue(env.http_proxy, env.HTTP_PROXY, env.all_proxy, env.ALL_PROXY)
  const httpsProxy = firstValue(env.https_proxy, env.HTTPS_PROXY, env.all_proxy, env.ALL_PROXY)
  const rules: string[] = []
  const httpRule = proxyRule(httpProxy)
  const httpsRule = proxyRule(httpsProxy)
  if (httpRule) rules.push(`http=${httpRule}`)
  if (httpsRule) rules.push(`https=${httpsRule}`)
  if (rules.length === 0) return undefined

  const config: ProxyConfig = { mode: 'fixed_servers', proxyRules: rules.join(';') }
  const noProxy = firstValue(env.no_proxy, env.NO_PROXY)
  if (noProxy) {
    const bypass = noProxy.split(',').map((item) => item.trim()).filter(Boolean).join(',')
    if (bypass) config.proxyBypassRules = bypass
  }
  return config
}

/** Shared only by Spider transports. Never patch process.env or the default session. */
export let spiderProxy: SpiderProxy = { mode: 'auto' }

export function setSpiderProxy(next: SpiderProxy): void {
  spiderProxy = next
}

export function spiderProxyConfig(): ProxyConfig | undefined {
  switch (spiderProxy.mode) {
    case 'manual': return { mode: 'fixed_servers', proxyRules: spiderProxy.url }
    case 'direct': return { mode: 'direct' }
    case 'auto': return proxyConfigFromEnvironment(process.env)
  }
}
