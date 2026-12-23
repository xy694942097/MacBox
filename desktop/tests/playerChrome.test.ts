import { describe, expect, it } from 'vitest'
import {
  IMMERSIVE_CONTROLS_HIDE_MS,
  resolvePlayerChrome,
  shouldAutoHideControls,
  seekRatioAt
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

describe('seekRatioAt', () => {
  it('maps the pointer onto the seek bar and clamps outside pointers', () => {
    expect(seekRatioAt(100, 400, 100)).toBe(0)
    expect(seekRatioAt(100, 400, 300)).toBe(0.5)
    expect(seekRatioAt(100, 400, 500)).toBe(1)
    expect(seekRatioAt(100, 400, 40)).toBe(0)
    expect(seekRatioAt(100, 400, 640)).toBe(1)
    expect(seekRatioAt(100, 0, 300)).toBe(0)
  })
})
