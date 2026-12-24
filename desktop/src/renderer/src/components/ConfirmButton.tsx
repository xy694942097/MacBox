import { useEffect, useState, type JSX } from 'react'

interface ConfirmButtonProps {
  /** Action name shown first, for example “清空”. */
  label: string
  /** Shown after the first click, for example “确认清空”. */
  confirmLabel: string
  onConfirm: () => void
  disabled?: boolean
  testId?: string
  /** Extra class names, used to match the buttons around it. */
  className?: string
}

/**
 * A destructive action that needs a second click: the first click turns the button into a red
 * confirmation instead of acting, and it goes back to normal after a few seconds.
 */
export function ConfirmButton({ label, confirmLabel, onConfirm, disabled, testId, className = '' }: ConfirmButtonProps): JSX.Element {
  const [confirming, setConfirming] = useState(false)

  // A confirmation left open would make the next click, much later, destructive by surprise.
  useEffect(() => {
    if (!confirming) return () => undefined
    const timer = window.setTimeout(() => setConfirming(false), 4000)
    return () => window.clearTimeout(timer)
  }, [confirming])

  return (
    <button
      type="button"
      className={`${className} danger${confirming ? ' confirm' : ''}`}
      disabled={disabled}
      aria-label={confirming ? confirmLabel : label}
      onClick={() => {
        if (!confirming) {
          setConfirming(true)
          return
        }
        setConfirming(false)
        onConfirm()
      }}
      data-testid={testId}
    >
      {confirming ? confirmLabel : label}
    </button>
  )
}
