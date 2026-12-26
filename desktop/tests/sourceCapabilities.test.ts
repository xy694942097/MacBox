import { describe, expect, it } from 'vitest'
import type { SiteCompatibility } from '../src/core/tvbox'
import {
  deriveSourceCapabilities,
  deriveSourceRuntimeSupport,
  sourceOperationAvailable,
  type SourceCapabilityInput
} from '../src/core/sourceCapabilities'

function site(kind: SiteCompatibility['kind'], searchable = true): SourceCapabilityInput {
  let compatibility: SiteCompatibility
  switch (kind) {
    case 'appleCMSJSON':
    case 'huyaLive':
    case 'woggCloud':
      compatibility = { kind, baseURL: 'https://example.test' }
      break
    case 'jsSpider':
    case 'androidSpider':
    case 'pythonSpider':
      compatibility = { kind }
      break
    case 'unsupported':
      compatibility = {
        kind,
        reason: { kind: 'unknownType', code: 'unknownType', message: 'Unsupported' }
      }
      break
  }
  return { searchable, compatibility }
}

describe('per-site source capabilities', () => {
  it('describes native CMS operations and honors its search declaration', () => {
    const capabilities = deriveSourceCapabilities(site('appleCMSJSON'))
    expect(capabilities.operations).toEqual({
      categories: 'supported',
      browse: 'supported',
      search: 'supported',
      detail: 'supported',
      playback: 'supported'
    })
    expect(deriveSourceCapabilities(site('appleCMSJSON', false)).operations.search).toBe('unsupported')
  })

  it('keeps every native Huya operation available despite its legacy declaration', () => {
    const capabilities = deriveSourceCapabilities(site('huyaLive', false))
    expect(capabilities.operations).toEqual({
      categories: 'supported',
      browse: 'supported',
      search: 'supported',
      detail: 'supported',
      playback: 'supported'
    })
  })

  it('marks Wogg homepage/category browsing, search, detail and playback available', () => {
    expect(deriveSourceCapabilities(site('woggCloud')).operations).toEqual({
      categories: 'supported',
      browse: 'supported',
      search: 'supported',
      detail: 'supported',
      playback: 'supported'
    })
  })

  it.each(['jsSpider', 'androidSpider', 'pythonSpider'] as const)(
    'requires per-site authorization before treating %s runtime operations as available',
    (kind) => {
      const capabilities = deriveSourceCapabilities(site(kind))
      expect(capabilities.operations).toEqual({
        categories: 'runtime-dependent',
        browse: 'runtime-dependent',
        search: 'runtime-dependent',
        detail: 'runtime-dependent',
        playback: 'runtime-dependent'
      })
      expect(sourceOperationAvailable(capabilities.operations.browse, false)).toBe(false)
      expect(sourceOperationAvailable(capabilities.operations.browse, true)).toBe(true)
      expect(deriveSourceCapabilities(site(kind, false)).operations.search).toBe('unsupported')
    }
  )

  it('fails closed for an unclassified runtime kind', () => {
    const compatibility = { kind: 'futureSpider' } as unknown as SiteCompatibility
    expect(deriveSourceCapabilities({ searchable: true, compatibility }).operations).toEqual({
      categories: 'runtime-dependent',
      browse: 'runtime-dependent',
      search: 'runtime-dependent',
      detail: 'runtime-dependent',
      playback: 'runtime-dependent'
    })
  })

  it('marks every operation unsupported for an unrecognized source', () => {
    expect(deriveSourceCapabilities(site('unsupported')).operations).toEqual({
      categories: 'unsupported',
      browse: 'unsupported',
      search: 'unsupported',
      detail: 'unsupported',
      playback: 'unsupported'
    })
  })

  it('does not treat an unavailable operation as supported even after authorization', () => {
    expect(sourceOperationAvailable('unsupported', true)).toBe(false)
    expect(sourceOperationAvailable('supported', false)).toBe(true)
  })

  it('limits Python Spider to macOS without changing JS or Android runtime support', () => {
    expect(deriveSourceRuntimeSupport(site('pythonSpider'), 'win32')).toEqual({
      supported: false,
      reason: 'Python Spider 当前仅支持 macOS'
    })
    expect(deriveSourceCapabilities(site('pythonSpider'), 'win32').operations).toEqual({
      categories: 'unsupported',
      browse: 'unsupported',
      search: 'unsupported',
      detail: 'unsupported',
      playback: 'unsupported'
    })
    expect(deriveSourceRuntimeSupport(site('pythonSpider'), 'linux')).toEqual({
      supported: false,
      reason: 'Python Spider 当前仅支持 macOS'
    })
    expect(deriveSourceRuntimeSupport(site('pythonSpider'), 'darwin')).toEqual({ supported: true })
    expect(deriveSourceRuntimeSupport(site('jsSpider'), 'win32')).toEqual({ supported: true })
    expect(deriveSourceRuntimeSupport(site('androidSpider'), 'win32')).toEqual({ supported: true })
  })
})
