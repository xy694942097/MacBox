import type { JSX } from 'react'

export type IconName =
  | 'brand'
  | 'search'
  | 'close'
  | 'play'
  | 'pause'
  | 'skip-back'
  | 'skip-forward'
  | 'retry'
  | 'volume'
  | 'volume-mute'
  | 'maximize'
  | 'minimize'
  | 'chevron-left'
  | 'appearance'
  | 'collapse'
  | 'expand'
  | 'settings'
  | 'eye-off'
  | 'eye'
  | 'arrow-up'
  | 'arrow-down'
  | 'chevron-right'
  | 'chevron-down'
  | 'help'
  | 'info'
  | 'cloud'
  | 'filter'

const ICONS: Record<IconName, JSX.Element> = {
  brand: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="4" />
      <path d="M10 8.8v6.4l5.2-3.2z" fill="currentColor" stroke="none" />
    </>
  ),
  cloud: <path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6 9.3 4.5 4.5 0 0 0 7 18.5z" />,
  filter: <path d="M4 6h16M7.5 12h9M10.5 18h3" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  play: <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />,
  pause: (
    <>
      <rect x="6.5" y="5" width="3.6" height="14" rx="1.1" fill="currentColor" stroke="none" />
      <rect x="13.9" y="5" width="3.6" height="14" rx="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  'skip-back': (
    <path d="M11.5 18V6l-8 6zM20.5 18V6l-8 6z" fill="currentColor" stroke="none" />
  ),
  'skip-forward': (
    <path d="M3.5 18V6l8 6zM12.5 18V6l8 6z" fill="currentColor" stroke="none" />
  ),
  retry: (
    <>
      <path d="M4 12a8 8 0 1 0 2.4-5.7" />
      <path d="M4 4.5v4h4" />
    </>
  ),
  volume: (
    <>
      <path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" />
      <path d="M15.2 9a4.2 4.2 0 0 1 0 6M17.8 6.4a7.8 7.8 0 0 1 0 11.2" />
    </>
  ),
  'volume-mute': (
    <>
      <path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" />
      <path d="m16 9.5 4.5 5M20.5 9.5l-4.5 5" />
    </>
  ),
  maximize: <path d="M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15" />,
  minimize: <path d="M9 4.5V9H4.5M19.5 9H15V4.5M15 19.5V15h4.5M4.5 15H9v4.5" />,
  'chevron-left': <path d="M15 6l-6 6 6 6" />,
  appearance: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none" />
    </>
  ),
  collapse: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16M15.5 9 12.5 12l3 3" />
    </>
  ),
  expand: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16M12.5 9l3 3-3 3" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9M4 12h16" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
      <circle cx="8" cy="12" r="2" />
    </>
  ),
  'eye-off': (
    <>
      <path d="M3 3l18 18M10.6 5.2A10.9 10.9 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.3 2.4-2.6 3.7M6.4 6.6C4.4 7.9 2.9 9.9 2 12c1 2.5 5 7 10 7 1.6 0 3-.4 4.3-1" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  'arrow-up': <path d="M12 19V5M6 11l6-6 6 6" />,
  'arrow-down': <path d="M12 5v14M6 13l6 6 6-6" />,
  'chevron-right': <path d="M9 6l6 6-6 6" />,
  'chevron-down': <path d="M6 9l6 6 6-6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <circle cx="12" cy="8" r=".7" fill="currentColor" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 4 2c-.9.7-1.5 1.2-1.5 2.2" />
      <circle cx="12" cy="17" r=".7" fill="currentColor" />
    </>
  )
}

export function Icon({ name, size = 14 }: { name: IconName; size?: number }): JSX.Element {
  return (
    <svg
      className="ui-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  )
}
