import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { defaultPlaybackPreferences } from '../src/core/playbackHistory'
import { DanmakuSettingsPanel } from '../src/renderer/src/components/DanmakuSettingsPanel'
import {
  DanmakuMatchSection,
  danmakuMatchStatusText,
  withDanmakuSourceHint
} from '../src/renderer/src/components/DanmakuMatchSection'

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

describe('DanmakuMatchSection', () => {
  const result = {
    source: 'bilibili' as const,
    sourceName: 'Bilibili 公开弹幕',
    matchedTitle: '凡人修仙传',
    matchedEpisodeTitle: '凡人风起天南1重制版',
    episodeNumber: 1,
    comments: [
      { time: 1, text: 'a', color: '#fff', mode: 'scroll' as const },
      { time: 2, text: 'b', color: '#fff', mode: 'top' as const }
    ]
  }
  const renderMatch = (props: Partial<Parameters<typeof DanmakuMatchSection>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(DanmakuMatchSection, {
        status: 'ready',
        result,
        enabled: true,
        keywordDraft: '',
        onKeywordDraftChange: () => undefined,
        onMatch: () => undefined,
        ...props
      })
    )

  it('describes each match state in words', () => {
    expect(danmakuMatchStatusText('idle', null, true)).toBe('待匹配')
    expect(danmakuMatchStatusText('loading', null, true)).toBe('正在匹配…')
    expect(danmakuMatchStatusText('ready', result, true)).toBe('2 条')
    expect(danmakuMatchStatusText('error', result, true)).toBe('匹配失败')
    expect(danmakuMatchStatusText('ready', result, false)).toBe('已关闭')
  })

  it('offers a retry only after a failed match', () => {
    expect(renderMatch()).not.toContain('data-testid="danmaku-retry"')
    expect(renderMatch({ status: 'error', error: '暂时限流' })).toContain('data-testid="danmaku-retry"')
    expect(renderMatch({ status: 'error', error: '暂时限流' })).toContain('暂时限流')
  })

  it('is rendered inside the danmaku settings popover', () => {
    const html = renderToStaticMarkup(
      createElement(DanmakuSettingsPanel, {
        preferences: defaultPlaybackPreferences(),
        onUpdate: () => undefined,
        matchSection: createElement(DanmakuMatchSection, {
          status: 'ready',
          result,
          enabled: true,
          keywordDraft: '',
          onKeywordDraftChange: () => undefined,
          onMatch: () => undefined
        })
      })
    )
    expect(html.indexOf('data-testid="danmaku-match-panel"')).toBeLessThan(html.indexOf('弹幕类型'))
    expect(html).toContain('凡人修仙传 · 凡人风起天南1重制版')
  })
})

describe('source hint', () => {
  it('points to the third-party setting only when it is empty and more sources could help', () => {
    expect(withDanmakuSourceHint('未找到与“X”匹配的公开弹幕，可修改匹配关键词', false)).toBe(
      '未找到与“X”匹配的公开弹幕，可修改匹配关键词。可在 设置 → 播放 → 第三方弹幕接口 添加更多来源'
    )
    expect(withDanmakuSourceHint('Bilibili 公开接口暂时限流，请稍后重试', false)).toContain('第三方弹幕接口')
    expect(withDanmakuSourceHint('未找到与“X”匹配的公开弹幕，可修改匹配关键词', true)).not.toContain('第三方')
    expect(withDanmakuSourceHint('弹幕匹配选集无效', false)).toBe('弹幕匹配选集无效')
  })
})
