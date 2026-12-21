import { describe, expect, it } from 'vitest'
import { createFetchHttpClient } from '../src/core/http'

describe('fetch transport integration', () => {
  it('surfaces the Node fetch cause instead of a generic fetch failed message', async () => {
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND example.test'), { code: 'ENOTFOUND' })
    const failure = new TypeError('fetch failed') as TypeError & { cause?: unknown }
    failure.cause = cause
    const client = createFetchHttpClient({
      fetchImpl: (async () => { throw failure }) as typeof fetch
    })
    await expect(client.send({ url: 'https://example.test/api' })).rejects.toThrow(
      '无法解析服务器地址（DNS）'
    )
  })

  it('preserves separate Set-Cookie lines for manual Quark redirects', async () => {
    const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual')
      const headers = new Headers()
      headers.append('set-cookie', 'first=one; Path=/; Domain=.quark.cn')
      headers.append('set-cookie', 'second=two; Path=/; Domain=.quark.cn')
      return new Response('ok', { status: 200, headers })
    }) as typeof fetch
    const client = createFetchHttpClient({ fetchImpl })
    const response = await client.send({ url: 'https://pan.quark.cn/', redirect: 'manual' })
    expect(response.headers?.['set-cookie']?.split('\n')).toEqual([
      'first=one; Path=/; Domain=.quark.cn',
      'second=two; Path=/; Domain=.quark.cn'
    ])
  })
})
