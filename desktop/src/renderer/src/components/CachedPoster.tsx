import { useEffect, useState, type JSX } from 'react'
import type { CMSVideoSummary } from '../../../core/cmsModels'

interface CachedPosterProps {
  siteId: string
  summary: CMSVideoSummary
  className: string
  fallbackClassName: string
  lazy?: boolean
  direct?: boolean
}

/**
 * Loads posters through the main-process bounded cache first, falling back to
 * the existing direct URL behaviour if the cached fetch is unavailable.
 */
export function CachedPoster({
  siteId,
  summary,
  className,
  fallbackClassName,
  direct = false,
  lazy = false
}: CachedPosterProps): JSX.Element {
  const [failed, setFailed] = useState(false)
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    setSrc(null)
    const posterURL = summary.posterURL
    if (!posterURL) return
    if (direct) {
      setSrc(posterURL)
      return
    }
    window.macbox
      .cmsPoster({ siteId, url: posterURL })
      .then((result) => {
        if (!cancelled) setSrc(result.dataURL)
      })
      .catch(() => {
        // Unsupported sources (for example Wogg) or fetch failures keep the
        // original direct image path instead of breaking the card.
        if (!cancelled) setSrc(posterURL)
      })
    return () => {
      cancelled = true
    }
  }, [direct, siteId, summary.posterURL])

  if (!summary.posterURL || failed) {
    return <div className={fallbackClassName}>{summary.name.slice(0, 1)}</div>
  }
  if (!src) {
    return (
      <div className={fallbackClassName} aria-label={summary.name}>
        {summary.name.slice(0, 1)}
      </div>
    )
  }
  return (
    <img
      className={className}
      src={src}
      alt={summary.name}
      loading={lazy ? 'lazy' : undefined}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  )
}
