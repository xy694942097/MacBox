import { describe, expect, it, vi } from 'vitest'
import type { CMSPage } from '../src/core/cmsModels'
import {
  CMSCategoryFilterFallback,
  upstreamIgnoresCategoryFilter
} from '../src/main/categoryFilterFallback'

function pageWithCategories(
  categoryIds: Array<string | undefined>,
  options: { page?: number; pageCount?: number; idOffset?: number } = {}
): CMSPage {
  return {
    items: categoryIds.map((categoryId, index) => ({
      id: String(index + 1 + (options.idOffset ?? 0)),
      name: `影片 ${index + 1 + (options.idOffset ?? 0)}`,
      categoryId
    })),
    page: options.page ?? 1,
    pageCount: options.pageCount ?? 12
  }
}

function ignoredFilteredPage(categoryId = '7'): CMSPage {
  const latest = pageWithCategories(['1', '2', '1', '3', '2', '1'])
  return {
    ...latest,
    items: latest.items.map((item) => ({ ...item, categoryId }))
  }
}

const unfiltered = pageWithCategories(['1', '2', '1', '3', '2', '1'])
const filtered = ignoredFilteredPage()

describe('upstreamIgnoresCategoryFilter', () => {
  it('detects an identical latest page whose category metadata was overwritten', () => {
    expect(upstreamIgnoresCategoryFilter(filtered, unfiltered, '7')).toBe(true)
    expect(filtered.items.map((item) => item.id)).toEqual(unfiltered.items.map((item) => item.id))
  })

  it('does not flag a source with genuinely different category results', () => {
    const genuine = pageWithCategories(['7', '7', '7', '7', '7', '7'], { idOffset: 100 })
    expect(upstreamIgnoresCategoryFilter(genuine, unfiltered, '7')).toBe(false)
  })

  it('does not infer missing support from single-category or small pages', () => {
    const singleCategory = pageWithCategories(['7', '7', '7', '7', '7', '7'])
    expect(upstreamIgnoresCategoryFilter(singleCategory, singleCategory, '7')).toBe(false)

    const smallUnfiltered = pageWithCategories(['1', '2', '1', '2'])
    const smallFiltered = {
      ...smallUnfiltered,
      items: smallUnfiltered.items.map((item) => ({ ...item, categoryId: '7' }))
    }
    expect(upstreamIgnoresCategoryFilter(smallFiltered, smallUnfiltered, '7')).toBe(false)
  })

  it('requires matching page counts and fully overwritten category metadata', () => {
    expect(upstreamIgnoresCategoryFilter(filtered, { ...unfiltered, pageCount: 13 }, '7')).toBe(false)
    const partlyOverwritten = {
      ...filtered,
      items: filtered.items.map((item, index) => index === 0 ? { ...item, categoryId: '1' } : item)
    }
    expect(upstreamIgnoresCategoryFilter(partlyOverwritten, unfiltered, '7')).toBe(false)
  })
})

describe('CMSCategoryFilterFallback', () => {
  it('does not probe when a site is initially opened without a category', async () => {
    const fallback = new CMSCategoryFilterFallback()
    const load = vi.fn(async () => unfiltered)

    const result = await fallback.load('source-a', undefined, 1, load)

    expect(result).toBe(unfiltered)
    expect(result.categoryFilterUnsupported).toBeUndefined()
    expect(load).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledWith(undefined, 1)
  })

  it('returns the real unfiltered list and redirects later category requests', async () => {
    const fallback = new CMSCategoryFilterFallback()
    const latestPageTwo = pageWithCategories(['2', '1', '3', '2', '1', '3'], {
      page: 2,
      idOffset: 6
    })
    const load = vi.fn(async (categoryId: string | undefined, page: number) => {
      if (categoryId === '7' && page === 1) return filtered
      if (categoryId === undefined && page === 1) return unfiltered
      if (categoryId === undefined && page === 2) return latestPageTwo
      throw new Error(`Unexpected request: ${categoryId}/${page}`)
    })

    const result = await fallback.load('source-a', '7', 1, load)

    expect(result).toEqual({ ...unfiltered, categoryFilterUnsupported: true })
    expect(result.items.map((item) => item.categoryId)).toEqual(['1', '2', '1', '3', '2', '1'])

    const secondPage = await fallback.load('source-a', '7', 2, load)
    expect(secondPage).toEqual({ ...latestPageTwo, categoryFilterUnsupported: true })
    expect(load.mock.calls).toEqual([['7', 1], [undefined, 1], [undefined, 2]])
  })

  it('keeps genuine category results and performs only one comparison per source', async () => {
    const fallback = new CMSCategoryFilterFallback()
    const genuine = pageWithCategories(['7', '7', '7', '7', '7', '7'], { idOffset: 100 })
    const load = vi.fn(async (categoryId: string | undefined) => {
      if (categoryId === undefined) return unfiltered
      return genuine
    })

    expect(await fallback.load('source-a', '7', 1, load)).toBe(genuine)
    expect(await fallback.load('source-a', '8', 1, load)).toBe(genuine)
    expect(load.mock.calls).toEqual([['7', 1], [undefined, 1], ['8', 1]])
  })

  it('shares one in-flight unfiltered comparison between concurrent category requests', async () => {
    const fallback = new CMSCategoryFilterFallback()
    let resolveUnfiltered!: (page: CMSPage) => void
    const pendingUnfiltered = new Promise<CMSPage>((resolve) => {
      resolveUnfiltered = resolve
    })
    const load = vi.fn(async (categoryId: string | undefined) => {
      if (categoryId === undefined) return pendingUnfiltered
      return ignoredFilteredPage(categoryId)
    })

    const first = fallback.load('source-a', '7', 1, load)
    const second = fallback.load('source-a', '8', 1, load)
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(3))
    expect(load.mock.calls.filter(([categoryId]) => categoryId === undefined)).toHaveLength(1)

    resolveUnfiltered(unfiltered)
    const results = await Promise.all([first, second])
    expect(results.every((result) => result.categoryFilterUnsupported === true)).toBe(true)
    expect(results.every((result) => result.items[0].categoryId === '1')).toBe(true)
  })

  it('preserves a usable filtered result when the comparison request fails', async () => {
    const fallback = new CMSCategoryFilterFallback()
    const load = vi.fn(async (categoryId: string | undefined) => {
      if (categoryId === undefined) throw new Error('network unavailable')
      return filtered
    })

    await expect(fallback.load('source-a', '7', 1, load)).resolves.toBe(filtered)
  })
})
