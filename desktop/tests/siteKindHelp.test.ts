import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { SiteCompatibility } from '../src/core/tvbox'
import { SiteKindHelp } from '../src/renderer/src/components/Sidebar'

const supportedKinds: Array<[SiteCompatibility, string, string]> = [
  [{ kind: 'appleCMSJSON', baseURL: 'https://cms.example.test/api.php' }, 'CMS JSON', '苹果 CMS JSON · cms.example.test'],
  [{ kind: 'huyaLive', baseURL: 'https://www.huya.com' }, '直播', '虎牙公开直播 · FLV / HLS'],
  [{ kind: 'woggCloud', baseURL: 'https://wogg.example.test' }, '云盘聚合', '玩偶哥哥网页 + 云盘 · wogg.example.test'],
  [{ kind: 'jsSpider' }, 'JS Spider', 'JS/drpy2 Spider · 沙箱隔离 · 需逐源启用'],
  [{ kind: 'androidSpider' }, 'Android Spider', 'Android/DEX Spider · 独立 Java 17 进程 · 需逐源启用'],
  [{ kind: 'pythonSpider' }, 'Python Spider', 'Python Spider · 独立沙箱进程 · 需逐源启用']
]

function renderKindHelp(compatibility: SiteCompatibility): string {
  return renderToStaticMarkup(createElement(SiteKindHelp, {
    site: { key: 'fixture', name: 'Fixture', compatibility }
  }))
}

describe('site kind help', () => {
  it.each(supportedKinds)('shows the $kind type and description beside the source', (compatibility, label, summary) => {
    const markup = renderKindHelp(compatibility)
    const tooltip = `源类型：${label}\n${summary}`

    expect(markup).toContain('class="site-kind-help"')
    expect(markup).toContain('<button type="button" class="site-kind-help"')
    expect(markup).toContain(`data-source-kind="${compatibility.kind}"`)
    expect(markup).toContain('data-testid="site-kind-help-fixture"')
    expect(markup).toContain(`aria-label="${tooltip}"`)
    expect(markup).not.toContain('title=')
    expect(markup).toContain('<svg')
  })

  it('keeps the unsupported reason available on the same help control', () => {
    const markup = renderKindHelp({
      kind: 'unsupported',
      reason: { kind: 'xmlCMS', code: 'XML_CMS', message: 'XML is unsupported' }
    })

    expect(markup).toContain('data-source-kind="unsupported"')
    expect(markup).toContain('源类型：不支持\n不支持 · XML_CMS')
  })
})
