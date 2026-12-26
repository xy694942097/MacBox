import { describe, expect, it } from 'vitest'
import type { SiteCompatibility } from '../src/core/tvbox'
import { deriveSourceCapabilities, deriveSourceRuntimeSupport } from '../src/core/sourceCapabilities'
import type { SiteView } from '../src/shared/ipc'
import { isSiteStatusOk, siteBadgeClass, siteStatus } from '../src/core/sourceLibrary'

function site(compatibility: SiteCompatibility, spiderEnabled?: boolean): SiteView {
  const source = {
    searchable: true,
    quickSearch: true,
    filterable: true,
    compatibility
  }
  return {
    id: 'site',
    configId: 'config',
    configName: 'Config',
    key: 'site',
    name: 'Site',
    api: '',
    ...source,
    capabilities: deriveSourceCapabilities(source),
    runtimeSupport: deriveSourceRuntimeSupport(source, 'darwin'),
    ...(spiderEnabled === undefined ? {} : { spiderEnabled })
  }
}

describe('sidebar status classification', () => {
  it('marks stable CMS and Huya Live sources green', () => {
    for (const current of [
      site({ kind: 'appleCMSJSON', baseURL: 'https://cms.example.com' }),
      site({ kind: 'huyaLive', baseURL: 'https://huya.example.com' })
    ]) {
      expect(siteStatus(current)).toBe('ok')
      expect(isSiteStatusOk(current)).toBe(true)
      expect(siteBadgeClass(current)).toBe('badge ok')
    }
  })

  it('marks JS, Android and Python Spider sources yellow whether enabled, disabled or unset', () => {
    for (const enabled of [undefined, false, true]) {
      for (const current of [
        site({ kind: 'jsSpider' }, enabled),
        site({ kind: 'androidSpider' }, enabled),
        site({ kind: 'pythonSpider' }, enabled)
      ]) {
        expect(siteStatus(current)).toBe('testing')
        expect(isSiteStatusOk(current)).toBe(false)
        expect(siteBadgeClass(current)).toBe('badge warn')
      }
    }
  })

  it('marks the experimental Wogg cloud source yellow', () => {
    const current = site({ kind: 'woggCloud', baseURL: 'https://cloud.example.com' })
    expect(siteStatus(current)).toBe('testing')
    expect(isSiteStatusOk(current)).toBe(false)
    expect(siteBadgeClass(current)).toBe('badge warn')
  })

  it('marks unsupported sources gray', () => {
    const current = site({
      kind: 'unsupported',
      reason: { kind: 'unknownType', code: 'unknownType', message: 'Unsupported' }
    })
    expect(siteStatus(current)).toBe('unsupported')
    expect(isSiteStatusOk(current)).toBe(false)
    expect(siteBadgeClass(current)).toBe('badge bad')
  })
})
