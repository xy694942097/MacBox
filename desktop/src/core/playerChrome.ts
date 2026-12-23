/**
 * Pure player chrome decisions shared by the renderer and unit tests.
 * Kept DOM-free so the Node test/typecheck target can import it safely.
 */

export type PlayerChromePlaybackState =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'ended'
  | 'error'

/**
 * Inactivity delay before the player's fullscreen overlay controls fade out.
 * Kept within the 2-3 second window requested for immersive playback.
 */
export const IMMERSIVE_CONTROLS_HIDE_MS = 2500

/**
 * Where a pointer sits along the seek bar, as a share of its full width.
 * The result stays within 0..1 so a tooltip never leaves the media timeline.
 */
export function seekRatioAt(trackLeft: number, trackWidth: number, clientX: number): number {
  if (!(trackWidth > 0)) return 0
  return Math.min(1, Math.max(0, (clientX - trackLeft) / trackWidth))
}

export interface ImmersiveChromeInput {
  /**
   * True only when the player stage itself owns the Fullscreen API. Native
   * window fullscreen (for example the OS window toggle while browsing) is a
   * different state and must not turn the player into an immersive surface.
   */
  elementFullscreen: boolean
  playbackState: PlayerChromePlaybackState
  /**
   * True when keyboard focus is visibly inside the control bar (for example
   * Tab navigation or using a focused select). Mouse-click focus that is not
   * focus-visible and pointer drags do not pin the controls forever.
   */
  controlsFocused: boolean
  pointerActive?: boolean
}

/**
 * Whether the overlay controls should auto-hide after inactivity.
 * Controls remain available while paused, loading, buffering, ended, errored,
 * focused via keyboard, or while the pointer is held down on a control.
 */
export function shouldAutoHideControls(input: ImmersiveChromeInput): boolean {
  return (
    input.elementFullscreen &&
    input.playbackState === 'playing' &&
    !input.controlsFocused &&
    !input.pointerActive
  )
}

export interface PlayerChromeFlags {
  /** Element-level immersive fullscreen layout is active. */
  immersive: boolean
  /** Overlay controls are faded out; cursor is hidden too. */
  controlsHidden: boolean
  cursorHidden: boolean
}

/**
 * Derive presentation flags from element fullscreen + control visibility.
 * Normal windowed playback never hides the controls or cursor.
 */
export function resolvePlayerChrome(
  elementFullscreen: boolean,
  controlsVisible: boolean
): PlayerChromeFlags {
  const controlsHidden = elementFullscreen && !controlsVisible
  return {
    immersive: elementFullscreen,
    controlsHidden,
    cursorHidden: controlsHidden
  }
}
