import { describe, expect, it } from 'vitest'
import { parseSpiderProxy } from '../src/core/spiderProxy'
import { applySourceLibraryPreferencesPatch, normalizeSourceLibraryPreferences } from '../src/core/sourceLibrary'
import { proxyConfigFromEnvironment } from '../src/main/proxyConfig'

describe('configuration proxy environment', () => {
  it('leaves the session on system proxy when no environment proxy is set', () => {
    expect(proxyConfigFromEnvironment({})).toBeUndefined()
    expect(proxyConfigFromEnvironment({ HTTP_PROXY: 'not a valid proxy' })).toBeUndefined()
  })

  it('maps HTTP/HTTPS proxy variables and NO_PROXY without changing system settings', () => {
    expect(proxyConfigFromEnvironment({
      HTTP_PROXY: 'http://127.0.0.1:7897',
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      NO_PROXY: 'localhost, 127.0.0.1,.example.com'
    })).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http=127.0.0.1:7897;https=127.0.0.1:7897',
      proxyBypassRules: 'localhost,127.0.0.1,.example.com'
    })
  })

  it('supports a shared SOCKS proxy and lowercase variables', () => {
    expect(proxyConfigFromEnvironment({ all_proxy: 'socks5h://localhost:1080' })).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http=socks5://localhost:1080;https=socks5://localhost:1080'
    })
  })
})

describe('Spider proxy preferences', () => {
  it.each([
    [' 127.0.0.1:7897 ', 'http://127.0.0.1:7897'],
    ['HTTP://LOCALHOST:80/', 'http://localhost:80'],
    ['https://proxy.example:443', 'https://proxy.example:443'],
    ['socks5://[::1]:1080', 'socks5://[::1]:1080']
  ])('accepts one explicit endpoint %s', (input, url) => {
    expect(parseSpiderProxy({ mode: 'manual', url: input })).toEqual({ mode: 'manual', url })
  })

  it.each([
    '', 'http://host', '127.0.0.1:0', 'host:65536', 'file:///tmp:80', 'socks4://host:1080',
    'http://user:pass@host:8080', 'a:80/path', 'host:80?x', 'host:80#x', 'http://host:80;direct://',
    'a:80,b:90', 'http=host:80', 'http://foo\nbar:80', 'http://.bad:80', 'http://[:::]:80'
  ])('rejects invalid addresses and Chromium rule injection (%j)', (url) => {
    expect(parseSpiderProxy({ mode: 'manual', url })).toBeUndefined()
  })

  it('migrates old state and retains only normalized values across unrelated edits', () => {
    const original = normalizeSourceLibraryPreferences({ enabledSpiderSiteIds: ['site'] })
    expect(original.spiderProxy).toEqual({ mode: 'auto' })
    const manual = applySourceLibraryPreferencesPatch(original, { spiderProxy: { mode: 'manual', url: 'proxy:80' } })
    expect(normalizeSourceLibraryPreferences(manual).spiderProxy).toEqual({ mode: 'manual', url: 'http://proxy:80' })
    expect(applySourceLibraryPreferencesPatch(manual, { sidebarCollapsed: true }).spiderProxy).toEqual(manual.spiderProxy)
    expect(manual.enabledSpiderSiteIds).toEqual(['site'])
    expect(normalizeSourceLibraryPreferences({ spiderProxy: { mode: 'manual', url: 'user:pass@host:80' } })
      .spiderProxy).toEqual({ mode: 'auto' })
    expect(parseSpiderProxy({ mode: 'pac' })).toBeUndefined()
    expect(parseSpiderProxy({ mode: 'direct', url: 'ignored' })).toEqual({ mode: 'direct' })
  })
})
