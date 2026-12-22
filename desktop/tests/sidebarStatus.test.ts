import { describe, expect, it } from 'vitest'
import type { SiteCompatibility } from '../src/core/tvbox'
import type { SiteView } from '../src/shared/ipc'
import { isSiteStatusOk } from '../src/core/sourceLibrary'

function site(compatibility: SiteCompatibility, spiderEnabled?: boolean): SiteView {
  return {
    id: 'site',
    configId: 'config',
    configName: 'Config',
    key: 'site',
    name: 'Site',
    api: '',
    searchable: true,
    quickSearch: true,
    filterable: true,
    compatibility,
    ...(spiderEnabled === undefined ? {} : { spiderEnabled })
  }
}

describe('sidebar status classification', () => {
  it('marks only CMS, Huya Live and explicitly enabled JS Spider sources as OK', () => {
    expect(isSiteStatusOk(site({ kind: 'appleCMSJSON', baseURL: 'https://cms.example.com' }))).toBe(true)
    expect(isSiteStatusOk(site({ kind: 'huyaLive', baseURL: 'https://huya.example.com' }))).toBe(true)
    expect(isSiteStatusOk(site({ kind: 'jsSpider' }, true))).toBe(true)

    expect(isSiteStatusOk(site({ kind: 'woggCloud', baseURL: 'https://cloud.example.com' }))).toBe(false)
    expect(isSiteStatusOk(site({ kind: 'jsSpider' }, false))).toBe(false)
    expect(isSiteStatusOk(site({ kind: 'jsSpider' }))).toBe(false)
    expect(isSiteStatusOk(site({
      kind: 'unsupported',
      reason: { kind: 'unknownType', code: 'unknownType', message: 'Unsupported' }
    }))).toBe(false)
  })
})
