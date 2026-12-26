import type { CMSVideoDetail } from './cmsModels'

// Live playback follows Box's live controller behavior: on failure re-resolve a
// fresh temporary URL for the current line, switch to the next line once that
// line keeps failing, and wrap around when the list is exhausted. The budget is
// bounded so a dead room cannot loop forever, and it is restored once the
// stream actually plays again.
export const MAX_LIVE_AUTO_STEPS = 6
export const SAME_LINE_RETRIES = 2
export const LIVE_RETRY_DELAY_MS = 1200

export interface LiveLine {
  sourceIndex: number
  episodeIndex: number
}

export interface LiveRecoveryInput {
  detail: CMSVideoDetail
  sourceIndex: number
  episodeIndex: number
  sameLineFailures: number
  consumedAutoSteps: number
}

export type LiveRecoveryDecision =
  | { action: 'retry' }
  | { action: 'switch'; line: LiveLine }
  | { action: 'stop' }

/** Flattens play sources into line order and returns the following line, wrapping at the end. */
export function nextLiveLine(
  detail: CMSVideoDetail,
  sourceIndex: number,
  episodeIndex: number
): LiveLine | undefined {
  const flat: LiveLine[] = []
  detail.playSources.forEach((item, si) => {
    item.episodes.forEach((_episode, ei) => flat.push({ sourceIndex: si, episodeIndex: ei }))
  })
  if (flat.length === 0) return undefined
  const current = flat.findIndex(
    (item) => item.sourceIndex === sourceIndex && item.episodeIndex === episodeIndex
  )
  if (current < 0) return flat[0]
  return flat[(current + 1) % flat.length]
}

/** Chooses one bounded recovery step without owning timers, playback, or navigation. */
export function decideLiveRecovery(input: LiveRecoveryInput): LiveRecoveryDecision {
  if (input.consumedAutoSteps >= MAX_LIVE_AUTO_STEPS) return { action: 'stop' }
  if (input.detail.playSources.every((source) => source.episodes.length === 0)) {
    return { action: 'stop' }
  }
  if (input.sameLineFailures < SAME_LINE_RETRIES) return { action: 'retry' }
  const line = nextLiveLine(input.detail, input.sourceIndex, input.episodeIndex)
  return line ? { action: 'switch', line } : { action: 'stop' }
}
