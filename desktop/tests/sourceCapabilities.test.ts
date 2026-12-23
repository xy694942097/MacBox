import { describe, expect, it } from 'vitest'
import type { SiteCompatibility } from '../src/core/tvbox'
import {
  deriveSourceCapabilities,
  sourceOperationAvailable,
  type SourceCapabilityInput,
  type SourceOperationSupport
} from '../src/core/sourceCapabilities'

function site(
  kind: SiteCompatibility['kind'],
  searchable = true,
  quickSearch = false,
  filterable = false
): SourceCapabilityInput {
  let compatibility: SiteCompatibility
  switch (kind) {
    case 'appleCMSJSON':
    case 'huyaLive':
    case 'woggCloud':
      compatibility = { kind, baseURL: 'https://example.test' }
      break
    case 'jsSpider':
    case 'androidSpider':
      compatibility = { kind }
      break
    case 'unsupported':
      compatibility = {
        kind,
        reason: { kind: 'unknownType', code: 'unknownType', message: 'Unsupported' }
      }
      break
  }
  return { searchable, quickSearch, filterable, compatibility }
}

function supports(value: SourceOperationSupport, authorized = false): boolean {
  return sourceOperationAvailable(value, authorized)
}

describe('per-site source capabilities', () => {
  it('describes native CMS operations and honors its search declaration', () => {
    const enabled = deriveSourceCapabilities(site('appleCMSJSON', true, true, true))
    expect(enabled.operations).toEqual({
      categories: 'supported',
      browse: 'supported',
      search: 'supported',
      detail: 'supported',
      playback: 'supported'
    })
    expect(enabled.declared).toEqual({ searchable: true, quickSearch: true, filterable: true })
    expect(enabled.requiresSpiderAuthorization).toBe(false)
    expect(deriveSourceCapabilities(site('appleCMSJSON', false)).operations.search).toBe('unsupported')
  })

  it('keeps native Huya search available despite its legacy declaration', () => {
    const capabilities = deriveSourceCapabilities(site('huyaLive', false))
    expect(capabilities.declared.searchable).toBe(false)
    expect(capabilities.operations.search).toBe('supported')
  })

  it('marks Wogg search/detail/playback available but rejects category browsing', () => {
    expect(deriveSourceCapabilities(site('woggCloud')).operations).toEqual({
      categories: 'unsupported',
      browse: 'unsupported',
      search: 'supported',
      detail: 'supported',
      playback: 'supported'
    })
  })

  it.each(['jsSpider', 'androidSpider'] as const)(
    'requires per-site authorization before treating %s runtime operations as available',
    (kind) => {
      const capabilities = deriveSourceCapabilities(site(kind))
      expect(capabilities.requiresSpiderAuthorization).toBe(true)
      expect(capabilities.operations).toEqual({
        categories: 'runtime-dependent',
        browse: 'runtime-dependent',
        search: 'runtime-dependent',
        detail: 'runtime-dependent',
        playback: 'runtime-dependent'
      })
      expect(supports(capabilities.operations.browse)).toBe(false)
      expect(supports(capabilities.operations.browse, true)).toBe(true)
      expect(deriveSourceCapabilities(site(kind, false)).operations.search).toBe('unsupported')
    }
  )

  it('marks every operation unsupported for an unrecognized source', () => {
    const capabilities = deriveSourceCapabilities(site('unsupported'))
    expect(Object.values(capabilities.operations)).toEqual(Array(5).fill('unsupported'))
    expect(capabilities.requiresSpiderAuthorization).toBe(false)
  })

  it('does not treat an unavailable operation as supported even after authorization', () => {
    expect(supports('unsupported', true)).toBe(false)
    expect(supports('supported')).toBe(true)
  })
})
