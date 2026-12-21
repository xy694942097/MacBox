import { describe, expect, it } from 'vitest'
import {
  IMMERSIVE_CONTROLS_HIDE_MS,
  resolvePlayerChrome,
  shouldAutoHideControls
} from '../src/core/playerChrome'

describe('player immersive chrome', () => {
  it('keeps controls visible in normal window playback', () => {
    expect(
      shouldAutoHideControls({
        elementFullscreen: false,
        playbackState: 'playing',
        controlsFocused: false
      })
    ).toBe(false)
  })

  it('auto-hides only during active fullscreen playback', () => {
    expect(
      shouldAutoHideControls({
        elementFullscreen: true,
        playbackState: 'playing',
        controlsFocused: false
      })
    ).toBe(true)
    for (const state of ['idle', 'loading', 'ready', 'paused', 'buffering', 'ended', 'error'] as const) {
      expect(
        shouldAutoHideControls({
          elementFullscreen: true,
          playbackState: state,
          controlsFocused: false
        }),
        state
      ).toBe(false)
    }
  })

  it('does not hide while controls are focused or pointer is held', () => {
    expect(
      shouldAutoHideControls({
        elementFullscreen: true,
        playbackState: 'playing',
        controlsFocused: true
      })
    ).toBe(false)
    expect(
      shouldAutoHideControls({
        elementFullscreen: true,
        playbackState: 'playing',
        controlsFocused: false,
        pointerActive: true
      })
    ).toBe(false)
  })

  it('uses a 2-3 second inactivity delay', () => {
    expect(IMMERSIVE_CONTROLS_HIDE_MS).toBeGreaterThanOrEqual(2000)
    expect(IMMERSIVE_CONTROLS_HIDE_MS).toBeLessThanOrEqual(3000)
  })

  it('resolves immersive/hidden/cursor flags', () => {
    expect(resolvePlayerChrome(false, false)).toEqual({
      immersive: false,
      controlsHidden: false,
      cursorHidden: false
    })
    expect(resolvePlayerChrome(true, true)).toEqual({
      immersive: true,
      controlsHidden: false,
      cursorHidden: false
    })
    expect(resolvePlayerChrome(true, false)).toEqual({
      immersive: true,
      controlsHidden: true,
      cursorHidden: true
    })
  })
})
