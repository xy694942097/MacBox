import { describe, expect, it } from 'vitest'
import { displayRemarks } from '../src/shared/videoMeta'

describe('displayRemarks', () => {
  it('drops a bare progress label that has no episode count', () => {
    expect(displayRemarks('更新至')).toBeUndefined()
    expect(displayRemarks('更新')).toBeUndefined()
    expect(displayRemarks(' 更新至 ')).toBeUndefined()
    expect(displayRemarks(undefined)).toBeUndefined()
    expect(displayRemarks('')).toBeUndefined()
  })

  it('keeps a progress label that carries information', () => {
    expect(displayRemarks('更新至14集')).toBe('更新至14集')
    expect(displayRemarks('更新至09集')).toBe('更新至09集')
    expect(displayRemarks('全30集')).toBe('全30集')
    expect(displayRemarks('正片')).toBe('正片')
    expect(displayRemarks('更新至20261223')).toBe('更新至20261223')
  })
})
