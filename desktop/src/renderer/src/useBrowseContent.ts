import { useEffect, useRef, useState } from 'react'
import type { CMSCategory, CMSPage, CMSVideoSummary } from '../../core/cmsModels'
import type { ScopedSearchResult, ScopedSearchVideo } from '../../core/scopedSearch'
import { sourceOperationAvailable } from '../../core/sourceCapabilities'
import type { SiteView } from '../../shared/ipc'
import { toErrorMessage } from './utils'

const api = window.macbox

interface BrowseContentOptions {
  selectedSite: SiteView | undefined
  effectiveSourceIds: string[]
  effectiveSourceKey: string
  searchSourceCount: number
  reloadKey: number
  onShowBrowse: () => void
  onSearchCommitted: (keyword: string) => void
}

/** Owns the category/search/list state used by BrowseView. */
export function useBrowseContent({
  selectedSite,
  effectiveSourceIds,
  effectiveSourceKey,
  searchSourceCount,
  reloadKey,
  onShowBrowse,
  onSearchCommitted
}: BrowseContentOptions) {
  const [categories, setCategories] = useState<CMSCategory[]>([])
  const [categoriesError, setCategoriesError] = useState<string | undefined>()
  const [categoriesAttempt, setCategoriesAttempt] = useState(0)
  const [selectedCategoryId, setSelectedCategoryId] = useState('')
  // True once main answered the home request with a real category because the
  // source has no home list. The category row then hides "全部".
  const [homeListUnavailable, setHomeListUnavailable] = useState(false)
  // Learned at runtime for Spider sources, whose home list depends on the rule.
  const [homeListLoaded, setHomeListLoaded] = useState(false)
  const [unsupportedCategorySiteIds, setUnsupportedCategorySiteIds] = useState<Set<string>>(() => new Set())
  const [searchInput, setSearchInput] = useState('')
  const [searchKeyword, setSearchKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [listPage, setListPage] = useState<
    CMSPage<CMSVideoSummary | ScopedSearchVideo> | ScopedSearchResult | null
  >(null)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | undefined>()
  const [listAttempt, setListAttempt] = useState(0)
  const listSeqRef = useRef(0)

  const siteId = selectedSite?.id
  const siteKind = selectedSite?.compatibility.kind
  const siteBaseURL =
    selectedSite?.compatibility.kind === 'appleCMSJSON' ? selectedSite.compatibility.baseURL : ''
  const canBrowse =
    selectedSite !== undefined &&
    sourceOperationAvailable(
      selectedSite.capabilities.operations.browse,
      selectedSite.spiderEnabled === true
    )
  const categoriesSupported = selectedSite !== undefined && selectedSite.capabilities.operations.categories !== 'unsupported'
  const canSearchCurrentSite =
    selectedSite !== undefined &&
    effectiveSourceIds.includes(selectedSite.id) &&
    sourceOperationAvailable(
      selectedSite.capabilities.operations.search,
      selectedSite.spiderEnabled === true
    )
  // "最新内容" is offered only where it really exists: native adapters always
  // have an unfiltered list, Spider sources only after their home list loaded.
  const latestSupported =
    (selectedSite !== undefined && selectedSite.capabilities.operations.browse === 'supported') || homeListLoaded

  useEffect(() => {
    setCategories([])
    setCategoriesError(undefined)
    setSelectedCategoryId('')
    setHomeListUnavailable(false)
    setHomeListLoaded(false)
    setSearchInput('')
    setSearchKeyword('')
    setPage(1)
    setListPage(null)
    setListError(undefined)
  }, [siteId])

  // Debounced search (550 ms); form submission and history selection commit immediately.
  useEffect(() => {
    const trimmed = searchInput.trim()
    if (trimmed === searchKeyword) return
    const timer = setTimeout(() => {
      setSearchKeyword(trimmed)
      setPage(1)
      onShowBrowse()
      onSearchCommitted(trimmed)
    }, 550)
    return () => clearTimeout(timer)
  }, [searchInput, searchKeyword, onShowBrowse, onSearchCommitted])

  useEffect(() => {
    if (!siteId || !canBrowse || !categoriesSupported) {
      setCategories([])
      setCategoriesError(undefined)
      return
    }
    let cancelled = false
    setCategoriesError(undefined)
    api
      .cmsCategories(siteId)
      .then((items) => {
        if (!cancelled) setCategories(items)
      })
      .catch((error) => {
        // A failed request is not "this source has no categories": keep the
        // reason so BrowseView can offer a retry.
        if (!cancelled) {
          setCategories([])
          setCategoriesError(toErrorMessage(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [siteId, canBrowse, categoriesSupported, siteBaseURL, reloadKey, categoriesAttempt])

  useEffect(() => {
    const isSearch = searchKeyword !== ''
    if (!siteId || (!isSearch && !canBrowse) || (isSearch && effectiveSourceIds.length === 0)) {
      setListPage(null)
      setListLoading(false)
      setListError(
        isSearch && siteId
          ? searchSourceCount > 0
            ? '请至少选择一个搜索源。'
            : '当前配置没有支持搜索的源。'
          : undefined
      )
      return
    }
    let cancelled = false
    const seq = ++listSeqRef.current
    setListLoading(true)
    setListError(undefined)
    const run = async () => {
      try {
        if (isSearch) {
          const result: ScopedSearchResult = await api.cmsSearchScoped({
            sourceIds: effectiveSourceIds,
            keyword: searchKeyword,
            page
          })
          if (cancelled || seq !== listSeqRef.current) return
          setListPage(result)
          const failureCount = result.failures.length
          if (failureCount === result.searchedRepositoryCount && failureCount > 0) {
            setListError(`全部 ${failureCount} 个源搜索失败，请稍后重试或调整搜索范围。`)
          }
        } else {
          const result = await api.cmsVideos({ siteId, categoryId: selectedCategoryId || undefined, page })
          if (cancelled || seq !== listSeqRef.current) return
          if (result.fallbackCategory) {
            // Main answered with a real category because this source has no home
            // list. Open that category, so the title, paging and category row
            // all describe the content that is actually shown.
            setHomeListUnavailable(true)
            setSelectedCategoryId(result.fallbackCategory.id)
            setPage(1)
            return
          }
          setListPage(result)
          if (!selectedCategoryId) setHomeListLoaded(result.items.length > 0)
          if (result.categoryFilterUnsupported) {
            setUnsupportedCategorySiteIds((current) => {
              if (current.has(siteId)) return current
              const next = new Set(current)
              next.add(siteId)
              return next
            })
            setSelectedCategoryId('')
            setPage(1)
          }
        }
      } catch (error) {
        if (cancelled || seq !== listSeqRef.current) return
        setListError(toErrorMessage(error))
        setListPage(null)
      } finally {
        if (!cancelled && seq === listSeqRef.current) setListLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
      if (isSearch) void api.cancelScopedSearch().catch(() => undefined)
    }
  }, [siteId, siteKind, canBrowse, siteBaseURL, searchKeyword, selectedCategoryId, page, reloadKey, effectiveSourceKey, listAttempt])

  useEffect(() => {
    setSelectedCategoryId('')
    setPage(1)
  }, [searchKeyword])

  const commitSearch = (keyword = searchInput.trim()) => {
    setSearchKeyword(keyword)
    setPage(1)
    onShowBrowse()
    onSearchCommitted(keyword)
  }

  const selectKeyword = (keyword: string) => {
    setSearchInput(keyword)
    commitSearch(keyword)
  }

  const selectCategory = (categoryId: string) => {
    setSelectedCategoryId(categoryId)
    setSearchInput('')
    setSearchKeyword('')
    setPage(1)
    onShowBrowse()
  }

  return {
    categories,
    categoriesError,
    categoriesSupported,
    homeListUnavailable,
    latestSupported,
    canSearchCurrentSite,
    selectedCategoryId,
    categoryFilterUnsupported: siteId !== undefined && unsupportedCategorySiteIds.has(siteId),
    searchInput,
    searchKeyword,
    listPage,
    listLoading,
    listError,
    setSearchInput,
    selectKeyword,
    commitSearch,
    selectCategory,
    changePage: setPage,
    retryCategories: () => setCategoriesAttempt((attempt) => attempt + 1),
    retryList: () => setListAttempt((attempt) => attempt + 1)
  }
}
