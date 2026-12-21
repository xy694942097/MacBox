import { describe, expect, it } from 'vitest'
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
