import { describe, expect, it } from 'vitest'
import {
  classifyDiagnostic,
  classifyPlaybackStartFailure,
  sanitizeDiagnostic,
  summarizeAuditResults
} from '../scripts/source-audit-lib.mjs'

function result(overrides = {}) {
  return {
    sampleId: overrides.sampleId ?? 'S001',
    cohort: overrides.cohort ?? 'random100',
    executed: overrides.executed ?? true,
    skipReason: overrides.skipReason,
    classifications: overrides.classifications ?? [],
    stages: overrides.stages ?? {}
  }
}

describe('source audit diagnostics', () => {
  it('removes URLs, sensitive queries, authorization and private local paths', () => {
    const sanitized = sanitizeDiagnostic(
      'HTTP 403 https://example.test/watch?id=public&token=secret-value ' +
      'Authorization: Bearer abc.def.ghi cookie=session-value ' +
      'access_token=abc123 token=\'quoted-secret\' /Users/private/example/state.json'
    )
    expect(sanitized).not.toContain('example.test')
    expect(sanitized).not.toContain('secret-value')
    expect(sanitized).not.toContain('abc.def.ghi')
    expect(sanitized).not.toContain('session-value')
    expect(sanitized).not.toContain('abc123')
    expect(sanitized).not.toContain('quoted-secret')
    expect(sanitized).not.toContain('/Users/')
    expect(sanitized).toContain('HTTP 403')
    expect(sanitized).toContain('<url>')
  })

  it('classifies restrictions, rate limits, network and parse failures separately', () => {
    expect(classifyDiagnostic('HTTP 403 Forbidden')).toMatchObject({ code: 'access-restricted', httpStatus: 403 })
    expect(classifyDiagnostic('HTTP 429 Too Many Requests')).toMatchObject({ code: 'rate-limited', httpStatus: 429 })
    expect(classifyDiagnostic('fetch failed ENOTFOUND')).toMatchObject({ code: 'network-error' })
    expect(classifyDiagnostic('Unexpected token in JSON response')).toMatchObject({ code: 'parse-or-contract-failure' })
    expect(classifyDiagnostic('需要先登录云盘')).toMatchObject({ code: 'auth-required-or-not-verified' })
  })

  it('prioritizes the observed media HTTP status over generic playback engine errors', () => {
    const diagnostic = classifyPlaybackStartFailure(
      new Error('视频格式不支持或服务器返回 HTTP 500'),
      [{ status: 200, resourceType: 'xhr' }, { status: 403, resourceType: 'media' }]
    )
    expect(diagnostic).toMatchObject({
      code: 'access-restricted',
      signature: 'access-restricted:http-403',
      httpStatus: 403
    })
    expect(classifyPlaybackStartFailure(new Error('HTML5 unsupported'), []))
      .toMatchObject({ code: 'upstream-unsupported' })
  })

  it('bounds diagnostic length and removes control characters', () => {
    const sanitized = sanitizeDiagnostic(`bad\u0000\n${'x'.repeat(500)}`)
    expect(sanitized.length).toBeLessThanOrEqual(280)
    expect(sanitized).not.toMatch(/[\u0000\n]/)
  })
})

describe('source audit summary', () => {
  it('never counts skipped Android or unauthorized JS as a pass', () => {
    const summary = summarizeAuditResults([
      result({
        sampleId: 'S001', executed: false, skipReason: 'android-jar-not-run',
        classifications: ['android-jar-not-run'],
        stages: {
          categories: { status: 'skipped' }, browse: { status: 'skipped' },
          search: { status: 'skipped' }, playbackStart: { status: 'skipped' }
        }
      }),
      result({
        sampleId: 'S002', executed: false, skipReason: 'unauthorized-runtime',
        classifications: ['unauthorized-runtime'],
        stages: { categories: { status: 'skipped' }, browse: { status: 'skipped' } }
      }),
      result({
        sampleId: 'S003', classifications: ['browse-ok'],
        stages: { categories: { status: 'ok' }, browse: { status: 'ok' } }
      })
    ])
    expect(summary.cohorts.random100.execution).toMatchObject({ total: 3, executed: 1, skipped: 2 })
    expect(summary.cohorts.random100.stages.categories.ok).toBe(1)
    expect(summary.cohorts.random100.stages.categories.skipped).toBe(2)
    expect(summary.cohorts.random100.checks.browseOk).toBe(1)
    expect(summary.cohorts.random100.checks.playbackStarted).toBe(0)
  })

  it('keeps random100 and supplement statistics separate', () => {
    const summary = summarizeAuditResults([
      result({ classifications: ['browse-ok', 'detail-ok'], stages: { browse: { status: 'ok' } } }),
      result({
        sampleId: 'B001', cohort: 'supplement',
        classifications: ['browse-ok', 'detail-ok', 'playback-resolve-ok', 'playback-started'],
        stages: { browse: { status: 'ok' }, playbackStart: { status: 'started' } }
      }),
      result({
        sampleId: 'A001', cohort: 'authorizedSupplement',
        classifications: ['browse-ok', 'detail-ok'],
        stages: { browse: { status: 'ok' }, detail: { status: 'ok' } }
      })
    ])
    expect(summary.cohorts.random100.execution.total).toBe(1)
    expect(summary.cohorts.random100.checks.playbackStarted).toBe(0)
    expect(summary.cohorts.supplement.execution.total).toBe(1)
    expect(summary.cohorts.supplement.checks.playbackStarted).toBe(1)
    expect(summary.cohorts.supplement.checks.playbackResolveOk).toBe(1)
    expect(summary.cohorts.authorizedSupplement.execution.total).toBe(1)
    expect(summary.cohorts.authorizedSupplement.checks.detailOk).toBe(1)
    expect(summary.cohorts.authorizedSupplement.checks.playbackStarted).toBe(0)
  })

  it('reports jsReachableSupplement on its own and never adds it to the fixed cohorts', () => {
    const summary = summarizeAuditResults([
      result({ classifications: ['browse-ok'], stages: { browse: { status: 'ok' } } }),
      result({
        sampleId: 'J001', cohort: 'jsReachableSupplement',
        classifications: ['browse-ok', 'detail-ok', 'playback-resolve-ok', 'playback-started'],
        stages: { browse: { status: 'ok' }, detail: { status: 'ok' }, playbackStart: { status: 'started' } }
      }),
      result({ sampleId: 'A001', cohort: 'authorizedSupplement', classifications: ['browse-ok'] })
    ])
    expect(summary.cohorts.random100.execution.total).toBe(1)
    expect(summary.cohorts.random100.checks.playbackStarted).toBe(0)
    expect(summary.cohorts.authorizedSupplement.checks.playbackStarted).toBe(0)
    expect(summary.cohorts.jsReachableSupplement).toMatchObject({
      execution: { total: 1, executed: 1, skipped: 0 },
      checks: { detailOk: 1, playbackStarted: 1 }
    })
  })

  it('records isolated audit authorization without mixing cohorts', () => {
    const summary = summarizeAuditResults([
      result({ sampleId: 'S008', cohort: 'random100' }),
      result({ sampleId: 'X002', cohort: 'supplement' })
    ], { isolatedAuditAuthorization: true })
    expect(summary.isolatedAuditAuthorization).toBe(true)
    expect(summary.cohorts.random100.execution.total).toBe(1)
    expect(summary.cohorts.supplement.execution.total).toBe(1)
  })

  it('separates empty upstream content, resolve failure and engine failure', () => {
    const summary = summarizeAuditResults([
      result({
        classifications: ['empty-upstream-content'],
        stages: { browse: { status: 'empty' }, playbackResolve: { status: 'not-run' } }
      }),
      result({
        sampleId: 'S002', classifications: ['detail-ok', 'playback-resolve-failed'],
        stages: {
          detail: { status: 'ok' },
          playbackResolve: { status: 'failed', error: { signature: 'network-error' } },
          playbackStart: { status: 'not-run' }
        }
      }),
      result({
        sampleId: 'S003', classifications: ['detail-ok', 'playback-resolve-ok', 'playback-engine-failed', 'playback-resolve-only'],
        stages: {
          detail: { status: 'ok' }, playbackResolve: { status: 'ok' },
          playbackStart: { status: 'failed', error: { signature: 'http-error:http-404' } }
        }
      })
    ])
    const random = summary.cohorts.random100
    expect(random.stages.browse.empty).toBe(1)
    expect(random.checks.detailOk).toBe(2)
    expect(random.checks.playbackResolveOk).toBe(1)
    expect(random.checks.playbackStarted).toBe(0)
    expect(random.checks.playbackResolveOnly).toBe(1)
    expect(random.failureSignatures).toEqual({ 'network-error': 1, 'http-error:http-404': 1 })
  })
})
