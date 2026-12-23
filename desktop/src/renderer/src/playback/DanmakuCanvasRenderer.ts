import {
  danmakuCommentY,
  danmakuRegion,
  danmakuStartIndex,
  isDanmakuTimelineJump,
  type DanmakuItem,
  type DanmakuMode,
  type DanmakuPosition
} from '../../../core/danmaku'

export interface DanmakuCanvasOptions {
  enabled: boolean
  opacity: number
  fontScale: number
  speed: number
  displayArea: number
  position: DanmakuPosition
  /** Comment types the user hides. */
  blockedModes: DanmakuMode[]
}

interface ActiveComment {
  item: DanmakuItem
  lane: number
  width: number
  startedAt: number
}

const FIXED_LIFETIME_SECONDS = 5
const MAX_ACTIVE_COMMENTS = 120
const LANE_GAP_PX = 24

/**
 * Canvas overlay whose only clock is HTMLVideoElement.currentTime.
 * Pausing freezes positions, seeking reconstructs the insertion cursor, and
 * playback-rate changes naturally accelerate the media-time animation.
 */
export class DanmakuCanvasRenderer {
  private video: HTMLVideoElement | null = null
  private canvas: HTMLCanvasElement | null = null
  private context: CanvasRenderingContext2D | null = null
  private frameId: number | null = null
  private resizeObserver: ResizeObserver | null = null
  private items: DanmakuItem[] = []
  private active: ActiveComment[] = []
  private fixed = new Map<DanmakuMode, ActiveComment[]>()
  private laneBlockedUntil: number[] = []
  private cursor = 0
  private previousTime = 0
  private width = 1
  private height = 1
  private options: DanmakuCanvasOptions = {
    enabled: true,
    opacity: 0.85,
    fontScale: 1,
    speed: 1,
    displayArea: 0.5,
    position: 'top',
    blockedModes: []
  }

  attach(video: HTMLVideoElement, canvas: HTMLCanvasElement): void {
    this.destroy()
    this.video = video
    this.canvas = canvas
    this.context = canvas.getContext('2d')
    this.previousTime = Number.isFinite(video.currentTime) ? video.currentTime : 0
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(canvas)
    this.resize()
    this.frameId = requestAnimationFrame(this.draw)
  }

  setItems(items: DanmakuItem[]): void {
    this.items = items
    this.resetTimeline()
  }

  setOptions(options: DanmakuCanvasOptions): void {
    const layoutChanged =
      options.fontScale !== this.options.fontScale ||
      options.speed !== this.options.speed ||
      options.displayArea !== this.options.displayArea ||
      options.position !== this.options.position
    this.options = { ...options }
    if (layoutChanged) this.resetTimeline()
    if (!options.enabled) this.clear()
  }

  private resetTimeline(): void {
    const time = this.video?.currentTime ?? 0
    this.active = []
    this.fixed.clear()
    this.laneBlockedUntil = []
    this.cursor = danmakuStartIndex(this.items, Math.max(0, time - 0.3))
    this.previousTime = time
  }

  private resize(): void {
    if (!this.canvas) return
    const bounds = this.canvas.getBoundingClientRect()
    const width = Math.max(1, Math.round(bounds.width))
    const height = Math.max(1, Math.round(bounds.height))
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
    if (this.width !== width || this.height !== height) this.resetTimeline()
    this.width = width
    this.height = height
    this.canvas.width = Math.round(width * dpr)
    this.canvas.height = Math.round(height * dpr)
    this.context?.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  private clear(): void {
    this.context?.clearRect(0, 0, this.width, this.height)
  }

  private velocity(): number {
    // A comment crosses the visible canvas in eight seconds at 1x danmaku
    // speed. Every scrolling comment shares velocity, preventing catch-up
    // collisions within a lane. Media playback rate scales currentTime itself.
    return Math.max(40, this.width / 8) * this.options.speed
  }

  private fontSize(): number {
    return Math.max(16, Math.min(42, Math.round(this.height / 24))) * this.options.fontScale
  }

  private laneCount(lineHeight: number): number {
    const region = danmakuRegion(this.height, this.options.displayArea, this.options.position)
    return Math.max(1, Math.floor(region.height / lineHeight))
  }

  private measure(text: string): number {
    return this.context?.measureText(text).width ?? text.length * this.fontSize()
  }

  private chooseScrollLane(time: number, textWidth: number, laneCount: number): number | undefined {
    const velocity = this.velocity()
    // Once the previous comment's tail plus a gap is inside the screen, the
    // next comment can enter. Equal velocities keep that gap stable.
    for (let lane = 0; lane < laneCount; lane += 1) {
      const fixedOccupiesLane = [...this.fixed.values()].some((comments) =>
        comments.some((comment) => comment.lane === lane && time >= comment.startedAt && time - comment.startedAt < FIXED_LIFETIME_SECONDS)
      )
      if (!fixedOccupiesLane && (this.laneBlockedUntil[lane] ?? 0) <= time) {
        this.laneBlockedUntil[lane] = time + (textWidth + LANE_GAP_PX) / velocity
        return lane
      }
    }
    return undefined
  }

  private chooseFixedLane(mode: DanmakuMode, time: number, laneCount: number): number | undefined {
    const comments = this.fixed.get(mode) ?? []
    this.fixed.set(mode, comments)
    for (let lane = 0; lane < laneCount; lane += 1) {
      const fixedFree = [...this.fixed.values()].every((items) =>
        !items.some((comment) => comment.lane === lane && time >= comment.startedAt && time - comment.startedAt < FIXED_LIFETIME_SECONDS)
      )
      const scrollFree = !this.active.some((comment) => comment.lane === lane)
      if (fixedFree && scrollFree) return lane
    }
    return undefined
  }

  private addDueComments(time: number, laneCount: number): void {
    while (this.cursor < this.items.length && this.items[this.cursor].time <= time) {
      const item = this.items[this.cursor]
      this.cursor += 1
      // Hidden types are skipped as they come due; ones already on screen finish their run.
      if (this.options.blockedModes.includes(item.mode)) continue
      // A late network response or a long main-thread stall must not dump the
      // entire past timeline onto the screen in one frame.
      if (time - item.time > 0.35 || this.active.length >= MAX_ACTIVE_COMMENTS) continue
      const width = this.measure(item.text)
      if (item.mode === 'scroll') {
        const lane = this.chooseScrollLane(time, width, laneCount)
        if (lane !== undefined) this.active.push({ item, lane, width, startedAt: item.time })
      } else {
        const lane = this.chooseFixedLane(item.mode, time, laneCount)
        if (lane !== undefined) {
          const comments = this.fixed.get(item.mode) ?? []
          comments.push({ item, lane, width, startedAt: time })
          this.fixed.set(item.mode, comments)
        }
      }
    }
  }

  private paintComment(comment: ActiveComment, x: number, y: number): void {
    const context = this.context
    if (!context) return
    context.globalAlpha = this.options.opacity
    context.lineWidth = Math.max(2, this.fontSize() / 10)
    context.strokeStyle = 'rgba(0, 0, 0, 0.72)'
    context.fillStyle = comment.item.color
    context.lineJoin = 'round'
    // fillText/strokeText treat remote comments strictly as plain text.
    context.strokeText(comment.item.text, x, y)
    context.fillText(comment.item.text, x, y)
  }

  private readonly draw = (): void => {
    if (!this.video || !this.canvas || !this.context) return
    this.frameId = requestAnimationFrame(this.draw)
    if (!this.options.enabled) {
      this.clear()
      this.canvas.dataset.activeCount = '0'
      return
    }
    const current = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0
    if (isDanmakuTimelineJump(this.previousTime, current)) this.resetTimeline()
    this.previousTime = current
    this.clear()
    if (this.items.length === 0) {
      this.canvas.dataset.activeCount = '0'
      return
    }

    const fontSize = this.fontSize()
    const lineHeight = Math.ceil(fontSize * 1.45)
    const region = danmakuRegion(this.height, this.options.displayArea, this.options.position)
    const laneCount = this.laneCount(lineHeight)
    this.context.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
    this.context.textBaseline = 'middle'
    this.addDueComments(current, laneCount)

    const velocity = this.velocity()
    this.active = this.active.filter((comment) => {
      const elapsed = Math.max(0, current - comment.item.time)
      const x = this.width - elapsed * velocity
      if (x + comment.width < -4) return false
      const y = danmakuCommentY(region, comment.lane, lineHeight, 'scroll')
      this.paintComment(comment, x, y)
      return true
    })

    for (const [mode, comments] of this.fixed) {
      const kept = comments.filter((comment) => current - comment.startedAt < FIXED_LIFETIME_SECONDS && current >= comment.startedAt)
      this.fixed.set(mode, kept)
      for (const comment of kept) {
        const x = Math.max(0, (this.width - comment.width) / 2)
        const y = danmakuCommentY(region, comment.lane, lineHeight, mode)
        this.paintComment(comment, x, y)
      }
    }
    this.canvas.dataset.activeCount = String(
      this.active.length + [...this.fixed.values()].reduce((sum, comments) => sum + comments.length, 0)
    )
    this.context.globalAlpha = 1
  }

  destroy(): void {
    if (this.frameId !== null) cancelAnimationFrame(this.frameId)
    this.frameId = null
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    this.clear()
    this.video = null
    this.canvas = null
    this.context = null
    this.items = []
    this.active = []
    this.fixed.clear()
    this.laneBlockedUntil = []
  }
}
