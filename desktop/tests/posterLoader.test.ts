import { describe, expect, it, vi } from 'vitest'
import type { TVBoxSite } from '../src/core'
import type { CMSCache } from '../src/main/cmsCache'
import { PosterLoader } from '../src/main/posterLoader'
import { SourceLocator, type SourceLocatorStore } from '../src/main/sourceLocator'

function loaderWith(cache: CMSCache, send: ReturnType<typeof vi.fn>) {
  const value = {
    name: 'Fixture',
    compatibility: { kind: 'appleCMSJSON', baseURL: 'https://cms.example.test/api.php' }
  } as unknown as TVBoxSite
  const store: SourceLocatorStore = {
    findSite: vi.fn(() => ({ site: value, config: {}, index: 0 })) as unknown as SourceLocatorStore['findSite'],
    isSpiderEnabled: vi.fn(() => false)
  }
  return new PosterLoader(
    new SourceLocator(store),
    cache,
    { send } as unknown as ConstructorParameters<typeof PosterLoader>[2]
  )
}

describe('PosterLoader', () => {
  it('keeps source allowlist checks and returns only validated image data URLs', async () => {
    const body = Buffer.from([1, 2, 3])
    const setPoster = vi.fn().mockResolvedValue(undefined)
    const send = vi.fn().mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'image/png; charset=binary' },
      body
    })
    const cache = {
      isAllowedPosterURL: vi.fn(() => true),
      getPoster: vi.fn().mockResolvedValue(undefined),
      setPoster
    } as unknown as CMSCache
    const loader = loaderWith(cache, send)

    await expect(loader.load('cms', 'https://img.example.test/poster.png')).resolves.toEqual({
      dataURL: 'data:image/png;base64,AQID'
    })
    expect(cache.isAllowedPosterURL).toHaveBeenCalledWith(
      'https://cms.example.test/api.php',
      'https://img.example.test/poster.png'
    )
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://img.example.test/poster.png',
      accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif'
    }))
    expect(setPoster).toHaveBeenCalledWith(
      'https://cms.example.test/api.php',
      'https://img.example.test/poster.png',
      body,
      'image/png'
    )
  })

  it('rejects URLs outside the source response allowlist before any request', async () => {
    const send = vi.fn()
    const cache = {
      isAllowedPosterURL: vi.fn(() => false),
      getPoster: vi.fn()
    } as unknown as CMSCache
    const loader = loaderWith(cache, send)

    await expect(loader.load('cms', 'https://outside.example.test/poster.png')).rejects.toThrow(
      '海报地址不属于当前源返回的数据'
    )
    expect(send).not.toHaveBeenCalled()
    expect(cache.getPoster).not.toHaveBeenCalled()
  })
})
