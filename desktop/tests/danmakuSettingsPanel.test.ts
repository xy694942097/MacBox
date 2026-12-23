import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { defaultPlaybackPreferences } from '../src/core/playbackHistory'
import { DanmakuSettingsPanel } from '../src/renderer/src/components/DanmakuSettingsPanel'

function render(overrides: Partial<ReturnType<typeof defaultPlaybackPreferences>> = {}): string {
  return renderToStaticMarkup(
    createElement(DanmakuSettingsPanel, {
      preferences: { ...defaultPlaybackPreferences(), ...overrides },
      onUpdate: () => undefined
    })
  )
}

/** Values of the pressed buttons of one segmented control. */
function activeChoices(html: string, testid: string): string[] {
  return [...html.matchAll(/<button([^>]*)>/g)]
    .map((match) => match[1])
    .filter((attributes) => attributes.includes(`data-testid="${testid}"`) && attributes.includes('aria-pressed="true"'))
    .map((attributes) => /data-value="([^"]+)"/.exec(attributes)![1])
}

describe('DanmakuSettingsPanel', () => {
  it('reflects the stored area and position as the pressed choices', () => {
    const html = render({ danmakuDisplayArea: 0.1, danmakuPosition: 'bottom' })
    expect(activeChoices(html, 'danmaku-settings-area')).toEqual(['0.1'])
    expect(activeChoices(html, 'danmaku-settings-position')).toEqual(['bottom'])
    expect(html).toContain('10%')
    expect(html).toContain('20%')
    expect(html).toContain('50%')
    expect(html).toContain('上半屏')
    expect(html).toContain('下半屏')
  })

  it('shows the slider values in the units people read', () => {
    const html = render({ danmakuOpacity: 0.4, danmakuFontScale: 1.3, danmakuSpeed: 1.5 })
    expect(html).toContain('40%')
    expect(html).toContain('130%')
    expect(html).toContain('1.5x')
  })

  it('marks hidden danmaku types as not pressed', () => {
    expect(activeChoices(render(), 'danmaku-settings-mode')).toEqual(['scroll', 'top', 'bottom'])
    expect(activeChoices(render({ danmakuBlockedModes: ['scroll', 'bottom'] }), 'danmaku-settings-mode')).toEqual(['top'])
    expect(render()).toContain('弹幕类型')
  })

  it('mirrors the danmaku switch state', () => {
    expect(render()).toContain('aria-checked="true"')
    expect(render({ danmakuEnabled: false })).toContain('aria-checked="false"')
  })
})
