// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import type { CMSVideoDetail } from '../src/core/cmsModels'
import {
  decideLiveRecovery,
  LIVE_RETRY_DELAY_MS,
  MAX_LIVE_AUTO_STEPS,
  nextLiveLine,
  SAME_LINE_RETRIES,
  type LiveRecoveryInput
} from '../src/core/liveRecovery'
import { applyLiveRecoveryDecision } from '../src/renderer/src/components/PlayerView'

function makeDetail(episodeCounts: number[]): CMSVideoDetail {
  return {
    summary: { id: 'live', name: '直播' },
    playSources: episodeCounts.map((count, sourceIndex) => ({
      id: sourceIndex,
      name: `线路 ${sourceIndex + 1}`,
      episodes: Array.from({ length: count }, (_item, episodeIndex) => ({
        id: episodeIndex,
        title: `分集 ${episodeIndex + 1}`,
        rawURL: `line-${sourceIndex}-${episodeIndex}`
      }))
    }))
  }
}

function decide(overrides: Partial<LiveRecoveryInput> = {}): ReturnType<typeof decideLiveRecovery> {
  return decideLiveRecovery({
    detail: makeDetail([2, 2]),
    sourceIndex: 0,
    episodeIndex: 0,
    sameLineFailures: 0,
    consumedAutoSteps: 0,
    ...overrides
  })
}

describe('live recovery policy', () => {
  it('keeps the existing retry and budget constants', () => {
    expect(MAX_LIVE_AUTO_STEPS).toBe(6)
    expect(SAME_LINE_RETRIES).toBe(2)
    expect(LIVE_RETRY_DELAY_MS).toBe(1200)
  })

  it('retries the current line for the first two failures', () => {
    expect(decide({ sameLineFailures: 0 })).toEqual({ action: 'retry' })
    expect(decide({ sameLineFailures: 1 })).toEqual({ action: 'retry' })
  })

  it('switches to the next episode on the third failure', () => {
    expect(decide({ sameLineFailures: 2 })).toEqual({
      action: 'switch',
      line: { sourceIndex: 0, episodeIndex: 1 }
    })
  })

  it('crosses into the next play source after its last episode', () => {
    expect(decide({ sourceIndex: 0, episodeIndex: 1, sameLineFailures: 2 })).toEqual({
      action: 'switch',
      line: { sourceIndex: 1, episodeIndex: 0 }
    })
  })

  it('wraps around after the final line', () => {
    expect(decide({ sourceIndex: 1, episodeIndex: 1, sameLineFailures: 2 })).toEqual({
      action: 'switch',
      line: { sourceIndex: 0, episodeIndex: 0 }
    })
  })

  it('uses navigation to cycle a single-line source instead of a same-line retry', () => {
    const detail = makeDetail([1])
    expect(nextLiveLine(detail, 0, 0)).toEqual({ sourceIndex: 0, episodeIndex: 0 })
    expect(decide({ detail, sameLineFailures: 2 })).toEqual({
      action: 'switch',
      line: { sourceIndex: 0, episodeIndex: 0 }
    })
  })

  it('stops when there is no line to retry or switch to', () => {
    const detail = makeDetail([0, 0])
    expect(decide({ detail, sameLineFailures: 0 })).toEqual({ action: 'stop' })
    expect(decide({ detail, sameLineFailures: 2 })).toEqual({ action: 'stop' })
  })

  it('starts at the first line when the current position is invalid', () => {
    expect(decide({ sourceIndex: 9, episodeIndex: 9, sameLineFailures: 2 })).toEqual({
      action: 'switch',
      line: { sourceIndex: 0, episodeIndex: 0 }
    })
  })

  it('allows the sixth automatic step and stops after its budget is consumed', () => {
    expect(decide({ consumedAutoSteps: 5 })).toEqual({ action: 'retry' })
    expect(decide({ consumedAutoSteps: 6 })).toEqual({ action: 'stop' })
    expect(decide({ consumedAutoSteps: 7, sameLineFailures: 2 })).toEqual({ action: 'stop' })
  })
})

describe('PlayerView live recovery actions', () => {
  it('maps a retry decision to retryToken without navigating', () => {
    const retry = vi.fn()
    const navigate = vi.fn()
    applyLiveRecoveryDecision({ action: 'retry' }, retry, navigate)
    expect(retry).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('maps a switch decision to the exact source and episode', () => {
    const retry = vi.fn()
    const navigate = vi.fn()
    applyLiveRecoveryDecision(
      { action: 'switch', line: { sourceIndex: 2, episodeIndex: 3 } },
      retry,
      navigate
    )
    expect(retry).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith(2, 3)
  })

  it('does nothing when the recovery budget is exhausted', () => {
    const retry = vi.fn()
    const navigate = vi.fn()
    applyLiveRecoveryDecision({ action: 'stop' }, retry, navigate)
    expect(retry).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })
})
