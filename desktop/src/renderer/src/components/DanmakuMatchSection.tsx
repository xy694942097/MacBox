import type { JSX } from 'react'
import type { DanmakuResult } from '../../../core/danmaku'

export type DanmakuMatchStatus = 'idle' | 'loading' | 'ready' | 'error'

interface DanmakuMatchSectionProps {
  status: DanmakuMatchStatus
  /** Message of the last failed match attempt. */
  error?: string
  result: DanmakuResult | null
  enabled: boolean
  keywordDraft: string
  onKeywordDraftChange: (value: string) => void
  /** Match again; an empty keyword returns to the automatic title match. */
  onMatch: (keyword: string) => void
}

export function danmakuMatchStatusText(
  status: DanmakuMatchStatus,
  result: DanmakuResult | null,
  enabled: boolean
): string {
  if (!enabled) return '已关闭'
  switch (status) {
    case 'loading':
      return '正在匹配…'
    case 'ready':
      return `${result?.comments.length ?? 0} 条`
    case 'error':
      return '匹配失败'
    default:
      return '待匹配'
  }
}

/**
 * Which Bilibili episode the comments come from, and how to match a
 * different one. It lives inside the danmaku settings popover because it is
 * only needed when the automatic match misses.
 */
/**
 * Points to the third-party servers setting when Bilibili alone could not
 * help and the user has not added any other source yet.
 */
export function withDanmakuSourceHint(message: string, hasServers: boolean): string {
  if (hasServers || !/未找到|限流|HTTP/.test(message)) return message
  return `${message}。可在 设置 → 播放 → 第三方弹幕接口 添加更多来源`
}

export function DanmakuMatchSection({
  status,
  error,
  result,
  enabled,
  keywordDraft,
  onKeywordDraftChange,
  onMatch
}: DanmakuMatchSectionProps): JSX.Element {
  return (
    <div className="danmaku-match" data-testid="danmaku-match-panel">
      <div className="danmaku-panel-row">
        <span className="danmaku-panel-label">匹配</span>
        <span className={`danmaku-status ${status}`} data-testid="danmaku-status">
          {danmakuMatchStatusText(status, result, enabled)}
        </span>
      </div>

      {result && enabled && (
        <p className="danmaku-match-copy" data-testid="danmaku-match-copy" title={result.matchedEpisodeTitle}>
          <strong>{result.sourceName}</strong>
          <span>
            {result.matchedTitle} · {result.matchedEpisodeTitle}
          </span>
        </p>
      )}

      {status === 'error' && (
        <p className="danmaku-error" role="status">
          {error}
        </p>
      )}

      <form
        className="danmaku-keyword-form"
        onSubmit={(event) => {
          event.preventDefault()
          onMatch(keywordDraft.trim())
        }}
      >
        <input
          value={keywordDraft}
          onChange={(event) => onKeywordDraftChange(event.target.value)}
          maxLength={100}
          placeholder="自动匹配不准？输入片名"
          aria-label="弹幕匹配关键词"
          data-testid="danmaku-keyword"
        />
        <button type="submit" className="btn small" disabled={!enabled}>
          匹配
        </button>
        {status === 'error' && (
          <button
            type="button"
            className="btn small ghost"
            onClick={() => onMatch(keywordDraft.trim())}
            data-testid="danmaku-retry"
          >
            重试
          </button>
        )}
      </form>
    </div>
  )
}
