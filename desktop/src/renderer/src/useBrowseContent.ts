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
  const [selectedCategoryId, setSelectedCategoryId] = useState('')
  const [unsupportedCategorySiteIds, setUnsupportedCategorySiteIds] = useState<Set<string>>(() => new Set())
  const [searchInput, setSearchInput] = useState('')
  const [searchKeyword, setSearchKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [listPage, setListPage] = useState<
    CMSPage<CMSVideoSummary | ScopedSearchVideo> | ScopedSearchResult | null
  >(null)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | undefined>()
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

  useEffect(() => {
    setCategories([])
    setSelectedCategoryId('')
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
    if (!siteId || !canBrowse) {
      setCategories([])
      return
    }
    let cancelled = false
    api
      .cmsCategories(siteId)
      .then((items) => {
        if (!cancelled) setCategories(items)
      })
      .catch(() => {
        if (!cancelled) setCategories([])
      })
    return () => {
      cancelled = true
    }
  }, [siteId, canBrowse, siteBaseURL, reloadKey])

  useEffect(() => {
    const isSearch = searchKeyword !== ''
    if (!siteId || (!isSearch && !canBrowse) || (isSearch && effectiveSourceIds.length === 0)) {
      setListPage(null)
      setListLoading(false)
      setListError(
        isSearch && siteId
          ? searchSourceCount > 0
            ? '请至少选择一个搜索源。'
            : '当前仓没有支持搜索的源。'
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
          setListPage(result)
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
  }, [siteId, siteKind, canBrowse, siteBaseURL, searchKeyword, selectedCategoryId, page, reloadKey, effectiveSourceKey])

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
    changePage: setPage
  }
}
