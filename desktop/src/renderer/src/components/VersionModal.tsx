import { useEffect, type JSX } from 'react'
import { Icon } from './Icon'
import { RELEASE_NOTES, type ReleaseNotes } from '../../../shared/releaseNotes'

interface VersionModalProps {
  /** The version of the running app. */
  version: string
  onClose: () => void
}

export function releaseDateLabel(entry: ReleaseNotes): string {
  return entry.releasedAt ? `发布于 ${entry.releasedAt}` : '尚未发布'
}

/** Lists every version with its changes; the newest one is first. */
export function VersionModal({ version, onClose }: VersionModalProps): JSX.Element {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal version-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="version-title"
        onClick={(event) => event.stopPropagation()}
        data-testid="version-modal"
      >
        <div className="modal-head">
          <h2 id="version-title">版本与更新说明</h2>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="关闭"
            title="关闭（Esc）"
            data-testid="version-close"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="modal-subtitle-row">
          <span>当前版本 {version}</span>
        </div>
        <ol className="version-list">
          {RELEASE_NOTES.map((entry) => (
            <li
              key={entry.version}
              className="version-entry"
              data-testid={`version-entry-${entry.version}`}
              data-current={entry.version === version ? 'true' : undefined}
            >
              <div className="version-entry-head">
                <strong>{entry.version}</strong>
                <span>{releaseDateLabel(entry)}</span>
                {entry.version === version && <span className="badge info">当前版本</span>}
              </div>
              <ul>
                {entry.changes.map((change) => (
                  <li key={change}>{change}</li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}
