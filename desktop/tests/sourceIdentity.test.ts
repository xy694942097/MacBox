import { describe, expect, it } from 'vitest'
import type { TVBoxSite } from '../src/core/tvbox'
import { siteEntryIds } from '../src/main/sourceIdentity'

function site(key: string, name: string, api = `https://${key}.example.test/api`): TVBoxSite {
  return {
    key,
    name,
    api,
    searchable: true,
    quickSearch: false,
    filterable: false,
    compatibility: { kind: 'appleCMSJSON', baseURL: api }
  }
}

describe('stable source identity', () => {
  it('keeps IDs unchanged when entries are reordered or renamed', () => {
    const first = site('first', '原始名称')
    const second = site('second', '第二源')
    const [firstId, secondId] = siteEntryIds({ id: 'config', sites: [first, second] })

    expect(siteEntryIds({ id: 'config', sites: [second, first] })).toEqual([secondId, firstId])
    expect(siteEntryIds({ id: 'config', sites: [{ ...first, name: '新名称' }] })).toEqual([firstId])
  })

  it('gives exact duplicate entries distinct IDs without using their absolute position', () => {
    const duplicate = site('same', '同名源')
    const [firstId, secondId] = siteEntryIds({ id: 'config', sites: [duplicate, duplicate] })

    expect(firstId).not.toBe(secondId)
    expect(secondId).toBe(`${firstId}::2`)
  })

  it('does not reuse an ID for a different API', () => {
    const original = site('same', '源', 'https://old.example.test/api')
    const changed = site('same', '源', 'https://new.example.test/api')

    expect(siteEntryIds({ id: 'config', sites: [original] })).not.toEqual(
      siteEntryIds({ id: 'config', sites: [changed] })
    )
  })
})
