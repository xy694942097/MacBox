import type { CatalogPage } from '../core/catalog'

const MIN_CATEGORY_PROBE_ITEMS = 5

type LoadVideos = (categoryId: string | undefined, page: number) => Promise<CatalogPage>

interface CategoryFilterProbe {
  unfiltered: CatalogPage
  ignored: boolean
}

/**
 * Detects upstreams that return the global latest list for every `t` value and
 * merely overwrite each item's category metadata with the requested category.
 * Small or single-category pages are deliberately inconclusive, never flagged.
 */
export function upstreamIgnoresCategoryFilter(
  filtered: CatalogPage,
  unfiltered: CatalogPage,
  categoryId: string
): boolean {
  const requested = categoryId.trim()
  if (requested === '' || filtered.page !== 1 || unfiltered.page !== 1) return false
  if (filtered.pageCount !== unfiltered.pageCount) return false
  if (filtered.items.length < MIN_CATEGORY_PROBE_ITEMS || filtered.items.length !== unfiltered.items.length) {
    return false
  }
  if (!filtered.items.every((item, index) => item.id === unfiltered.items[index].id)) return false
  if (!filtered.items.every((item) => item.categoryId?.trim() === requested)) return false
  const trueCategoryIds = new Set(
    unfiltered.items.map((item) => item.categoryId?.trim()).filter((id): id is string => Boolean(id))
  )
  return trueCategoryIds.size > 1
}

/**
 * Runtime-only capability state for AppleCMS sources. Detection happens on the
 * first filtered page 1, not while opening a site; cached and in-flight
 * unfiltered first pages are shared by all probes for the same source.
 */
export class CMSCategoryFilterFallback {
  private readonly unsupportedSources = new Set<string>()
  private readonly checkedSources = new Set<string>()
  private readonly probes = new Map<string, Promise<CategoryFilterProbe>>()
  private readonly unfilteredFirstPages = new Map<string, Promise<CatalogPage>>()

  async load(sourceKey: string, categoryId: string | undefined, page: number, load: LoadVideos): Promise<CatalogPage> {
    if (!categoryId) {
      const result = page === 1 ? await this.loadUnfilteredFirstPage(sourceKey, load) : await load(undefined, page)
      return this.withFallbackFlag(sourceKey, result)
    }
    if (this.unsupportedSources.has(sourceKey)) {
      return this.withFallbackFlag(sourceKey, await load(undefined, page))
    }

    const filtered = await load(categoryId, page)
    if (page !== 1 || this.checkedSources.has(sourceKey)) return filtered

    let probe = this.probes.get(sourceKey)
    if (!probe) {
      probe = this.probe(sourceKey, filtered, categoryId, load)
      this.probes.set(sourceKey, probe)
    }
    let outcome: CategoryFilterProbe
    try {
      outcome = await probe
    } catch {
      // A probe failure must not discard an otherwise usable filtered result.
      return filtered
    } finally {
      if (this.probes.get(sourceKey) === probe) this.probes.delete(sourceKey)
    }

    if (outcome.ignored) {
      this.unsupportedSources.add(sourceKey)
      return this.withFallbackFlag(sourceKey, outcome.unfiltered)
    }
    this.checkedSources.add(sourceKey)
    return filtered
  }

  private async probe(
    sourceKey: string,
    filtered: CatalogPage,
    categoryId: string,
    load: LoadVideos
  ): Promise<CategoryFilterProbe> {
    const unfiltered = await this.loadUnfilteredFirstPage(sourceKey, load)
    return { unfiltered, ignored: upstreamIgnoresCategoryFilter(filtered, unfiltered, categoryId) }
  }

  private loadUnfilteredFirstPage(sourceKey: string, load: LoadVideos): Promise<CatalogPage> {
    const existing = this.unfilteredFirstPages.get(sourceKey)
    if (existing) return existing
    const request = load(undefined, 1)
    this.unfilteredFirstPages.set(sourceKey, request)
    void request.finally(() => {
      if (this.unfilteredFirstPages.get(sourceKey) === request) this.unfilteredFirstPages.delete(sourceKey)
    }).catch(() => undefined)
    return request
  }

  private withFallbackFlag(sourceKey: string, page: CatalogPage): CatalogPage {
    return this.unsupportedSources.has(sourceKey) ? { ...page, categoryFilterUnsupported: true } : page
  }
}
