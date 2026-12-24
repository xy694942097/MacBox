import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import packageJson from '../package.json'
import { RELEASE_NOTES } from '../src/shared/releaseNotes'
import { VersionModal, releaseDateLabel } from '../src/renderer/src/components/VersionModal'

describe('release notes', () => {
  it('describe the version in package.json, so every version ships with its own notes', () => {
    expect(RELEASE_NOTES[0].version).toBe(packageJson.version)
  })

  it('list versions newest first with at least one change each and valid dates', () => {
    const versions = RELEASE_NOTES.map((entry) => entry.version)
    expect(new Set(versions).size).toBe(versions.length)
    for (const entry of RELEASE_NOTES) {
      expect(entry.changes.length).toBeGreaterThan(0)
      expect(entry.changes.every((change) => change.trim() !== '')).toBe(true)
      if (entry.releasedAt) expect(entry.releasedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
    const dated = RELEASE_NOTES.filter((entry) => entry.releasedAt).map((entry) => entry.releasedAt ?? '')
    expect(dated).toEqual([...dated].sort().reverse())
  })

  it('mark only released versions with a date', () => {
    expect(releaseDateLabel({ version: '1.0.0', changes: [] })).toBe('尚未发布')
    expect(releaseDateLabel({ version: '1.0.0', releasedAt: '2026-12-24', changes: [] })).toBe('发布于 2026-12-24')
  })
})

describe('version dialog', () => {
  const render = (version: string): string =>
    renderToStaticMarkup(createElement(VersionModal, { version, onClose: () => undefined }))

  it('shows the running version and every version with its changes', () => {
    const html = render('0.3.0-phase3')
    expect(html).toContain('当前版本 0.3.0-phase3')
    for (const entry of RELEASE_NOTES) {
      expect(html).toContain(`data-testid="version-entry-${entry.version}"`)
      for (const change of entry.changes) expect(html).toContain(change)
    }
    // The newest version is rendered before the older ones.
    const first = html.indexOf(`data-testid="version-entry-${RELEASE_NOTES[0].version}"`)
    const last = html.indexOf(`data-testid="version-entry-${RELEASE_NOTES[RELEASE_NOTES.length - 1].version}"`)
    expect(first).toBeLessThan(last)
  })

  it('labels exactly the running version as current', () => {
    const html = render('0.3.0-phase3')
    expect(html.match(/data-current="true"/g)).toHaveLength(1)
  })

  it('is a modal dialog with a close button', () => {
    const html = render('0.4.0')
    expect(html).toContain('data-testid="version-close"')
    expect(html).toContain('data-testid="version-modal"')
    expect(html).toContain('aria-modal="true"')
  })
})
