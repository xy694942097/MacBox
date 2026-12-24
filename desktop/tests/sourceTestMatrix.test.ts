import { describe, expect, it } from 'vitest'
import { parseDefaultSources } from '../src/core/defaultSources'
import {
  getSourceTestMatrix,
  sourceTestFailures,
  type SourceTestDefinition,
  type SourceTestResultLike
} from '../src/core/sourceTestMatrix'

function passingResult(definition: SourceTestDefinition): SourceTestResultLike {
  return {
    executed: true,
    isolatedAuditAuthorization: true,
    runtime: {
      kind: definition.kind,
      kindMatchesInput: true,
      spiderEnabled: definition.requiresSpiderAuthorization
    },
    stages: {
      categories: { status: 'ok' },
      browse: { status: 'ok' },
      search: { status: definition.search === 'skip' ? 'skipped' : 'ok' },
      detail: { status: 'ok' },
      playbackResolve: { status: 'ok' },
      playbackStart: { status: 'started' }
    },
    playback: {
      actual: {
        formatKind: definition.expectedFormats[0],
        isLive: definition.content === 'live',
        officialPreview: definition.content === 'public-preview'
      }
    }
  }
}

describe('built-in source test matrix', () => {
  const matrix = getSourceTestMatrix(parseDefaultSources().sites)

  it('covers every implemented source runtime and several observed media formats', () => {
    expect(matrix).toHaveLength(8)
    expect(new Set(matrix.map((entry) => entry.kind))).toEqual(new Set([
      'appleCMSJSON',
      'woggCloud',
      'huyaLive',
      'jsSpider',
      'androidSpider',
      'pythonSpider'
    ]))
    expect(new Set(matrix.flatMap((entry) => entry.expectedFormats))).toEqual(new Set(['m3u8', 'mp4']))
    expect(JSON.stringify(matrix)).not.toMatch(/https?:\/\//)
  })

  it('accepts only complete stage, format and content evidence', () => {
    for (const definition of matrix) {
      expect(sourceTestFailures(definition, passingResult(definition)), definition.id).toEqual([])
    }
  })

  it('does not mistake a resolved URL or an allowed empty search for playback', () => {
    const definition = matrix.find((entry) => entry.id === 'js-tuxiaobei-mp4')!
    const result = passingResult(definition)
    result.stages.search = { status: 'empty' }
    expect(sourceTestFailures(definition, result)).toEqual([])
    result.stages.playbackStart = { status: 'not-run' }
    expect(sourceTestFailures(definition, result)).toEqual(['playback-not-started'])
  })

  it('rejects format drift, missing live/preview evidence and unauthorized Spiders', () => {
    const js = matrix.find((entry) => entry.id === 'js-tuxiaobei-mp4')!
    const wrongFormat = passingResult(js)
    wrongFormat.playback!.actual!.formatKind = 'm3u8'
    expect(sourceTestFailures(js, wrongFormat)).toContain('media-format-mismatch')
    wrongFormat.runtime!.spiderEnabled = false
    expect(sourceTestFailures(js, wrongFormat)).toContain('isolated-spider-not-authorized')

    const live = matrix.find((entry) => entry.id === 'native-huya-live-hls')!
    const notLive = passingResult(live)
    notLive.playback!.actual!.isLive = false
    expect(sourceTestFailures(live, notLive)).toContain('not-live-playback')

    const preview = matrix.find((entry) => entry.id === 'wogg-aliyun-public-preview')!
    const notPreview = passingResult(preview)
    notPreview.playback!.actual!.officialPreview = false
    expect(sourceTestFailures(preview, notPreview)).toContain('not-official-public-preview')
  })
})
