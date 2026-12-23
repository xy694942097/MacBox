interface RemuxInfo {
  duration: number
  video: { codecName: string; profile?: string; level?: number }
  audio?: { codecName: string }
}

function remuxMimeType(info: RemuxInfo): string {
  const profiles: Record<string, string> = {
    baseline: '42e0',
    'constrained baseline': '42e0',
    main: '4d40',
    high: '6400',
    'high 10': '6e00'
  }
  const profile = profiles[(info.video.profile ?? 'high').toLowerCase()] ?? '6400'
  const level = Math.max(0, Math.min(255, Math.trunc(info.video.level ?? 42)))
  const codecs = [`avc1.${profile}${level.toString(16).padStart(2, '0')}`]
  if (info.audio?.codecName === 'aac') codecs.push('mp4a.40.2')
  if (info.audio?.codecName === 'mp3') codecs.push('mp4a.6b')
  return `video/mp4; codecs="${codecs.join(', ')}"`
}

interface RemuxTransportCallbacks {
  onReady: () => void
  onError: (message: string) => void
}

function abortError(): Error {
  return new DOMException('Remux request superseded', 'AbortError')
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError())
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, milliseconds)
    const onAbort = (): void => {
      window.clearTimeout(timer)
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Streams main-process FFmpeg fMP4 output into MSE. Seek starts a fresh
 * stream-copy at the requested timestamp, so a remote MKV is never downloaded
 * in full merely to make the timeline seekable.
 */
export class RemuxedMp4Transport {
  private readonly video: HTMLVideoElement
  private readonly baseURL: string
  private readonly callbacks: RemuxTransportCallbacks
  private info: RemuxInfo | undefined
  private controller: AbortController | undefined
  private mediaSource: MediaSource | undefined
  private sourceBuffer: SourceBuffer | undefined
  private objectURL: string | undefined
  private generation = 0
  private forwardBufferSeconds = 30
  private destroyed = false

  constructor(video: HTMLVideoElement, baseURL: string, callbacks: RemuxTransportCallbacks) {
    this.video = video
    this.baseURL = baseURL
    this.callbacks = callbacks
  }

  setForwardBufferSeconds(seconds: number): void {
    this.forwardBufferSeconds = Math.max(5, seconds)
  }

  async load(start: number, resume: boolean): Promise<void> {
    const generation = ++this.generation
    this.controller?.abort()
    const controller = new AbortController()
    this.controller = controller
    this.clearMediaSource()
    try {
      const info = await this.fetchInfo(controller.signal)
      this.assertActive(generation)
      if (info.video.codecName !== 'h264' || (info.audio && !['aac', 'mp3'].includes(info.audio.codecName))) {
        throw new Error('当前媒体编码不能通过无损转封装播放')
      }
      const mimeType = remuxMimeType(info)
      if (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported(mimeType)) {
        throw new Error('当前 Chromium 环境不支持该 H.264/AAC 组合的 MSE 解码')
      }
      await this.openSource(info, mimeType, start, resume, generation, controller)
    } catch (error) {
      if (this.destroyed || generation !== this.generation || controller.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      controller.abort()
      this.clearMediaSource()
      this.callbacks.onError(message)
      throw error
    }
  }

  seek(seconds: number, resume: boolean): void {
    void this.load(seconds, resume).catch(() => undefined)
  }

  private assertActive(generation: number): void {
    if (this.destroyed || generation !== this.generation) throw abortError()
  }

  private async fetchInfo(signal: AbortSignal): Promise<RemuxInfo> {
    if (this.info) return this.info
    const response = await fetch(`${this.baseURL}/info.json`, {
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal
    })
    const value = await response.json() as RemuxInfo & { error?: string }
    if (!response.ok) throw new Error(value.error || `MKV 媒体探测失败（HTTP ${response.status}）`)
    if (!Number.isFinite(value.duration) || value.duration <= 0 || value.video?.codecName !== 'h264') {
      throw new Error('MKV 媒体探测结果无效')
    }
    this.info = value
    return value
  }

  private async openSource(
    info: RemuxInfo,
    mimeType: string,
    start: number,
    resume: boolean,
    generation: number,
    controller: AbortController
  ): Promise<void> {
    const mediaSource = new MediaSource()
    const objectURL = URL.createObjectURL(mediaSource)
    this.mediaSource = mediaSource
    this.objectURL = objectURL
    const opened = new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        mediaSource.removeEventListener('sourceopen', onOpen)
        mediaSource.removeEventListener('error', onError)
        controller.signal.removeEventListener('abort', onOpenAbort)
      }
      const onOpen = (): void => { cleanup(); resolve() }
      const onError = (): void => { cleanup(); reject(new Error('MKV 的 MSE 媒体源初始化失败')) }
      const onOpenAbort = (): void => { cleanup(); reject(abortError()) }
      mediaSource.addEventListener('sourceopen', onOpen, { once: true })
      mediaSource.addEventListener('error', onError, { once: true })
      controller.signal.addEventListener('abort', onOpenAbort, { once: true })
      if (controller.signal.aborted) onOpenAbort()
    })
    this.video.src = objectURL
    this.video.load()
    await opened
    this.assertActive(generation)
    mediaSource.duration = info.duration
    const sourceBuffer = mediaSource.addSourceBuffer(mimeType)
    try {
      sourceBuffer.mode = 'segments'
    } catch {
      // Fragmented MP4 defaults to segment timestamps in Chromium.
    }
    // FFmpeg stream-copy seeking emits timestamps relative to the seek point.
    // Restore the original timeline in MSE instead of relying on the ignored
    // output_ts_offset muxer option.
    if (start > 0) sourceBuffer.timestampOffset = start
    this.sourceBuffer = sourceBuffer
    let readySettled = false
    let resolveReady!: () => void
    let rejectReady!: (error: Error) => void
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    const failReady = (error: Error): void => {
      if (readySettled) return
      readySettled = true
      rejectReady(error)
    }
    const onAbort = (): void => failReady(abortError())
    const onVideoError = (): void => failReady(new Error('Chromium 无法解码 MKV 转封装后的音视频'))
    controller.signal.addEventListener('abort', onAbort, { once: true })
    this.video.addEventListener('error', onVideoError)
    const finishReady = (): void => {
      if (readySettled || generation !== this.generation || controller.signal.aborted) return
      if (start > 0 && Math.abs(this.video.currentTime - start) > 0.75) {
        try {
          this.video.currentTime = start
        } catch {
          return
        }
      }
      readySettled = true
      resolveReady()
      this.callbacks.onReady()
      if (resume) void this.video.play().catch(() => undefined)
    }
    this.video.addEventListener('loadedmetadata', finishReady)
    this.video.addEventListener('canplay', finishReady)

    const pump = this.pump(mediaSource, sourceBuffer, start, generation, controller)
    void pump.catch((error) => failReady(error instanceof Error ? error : new Error(String(error))))
    const readyTimeout = window.setTimeout(() => failReady(new Error('MKV 转封装首段加载超时')), 60_000)
    try {
      await ready
      void pump.catch((error) => {
        if (this.destroyed || generation !== this.generation || controller.signal.aborted) return
        controller.abort()
        this.callbacks.onError(error instanceof Error ? error.message : String(error))
      })
    } catch (error) {
      controller.abort()
      void pump.catch(() => undefined)
      throw error
    } finally {
      window.clearTimeout(readyTimeout)
      controller.signal.removeEventListener('abort', onAbort)
      this.video.removeEventListener('error', onVideoError)
      this.video.removeEventListener('loadedmetadata', finishReady)
      this.video.removeEventListener('canplay', finishReady)
    }
  }

  private async pump(
    mediaSource: MediaSource,
    sourceBuffer: SourceBuffer,
    start: number,
    generation: number,
    controller: AbortController
  ): Promise<void> {
    const url = new URL(`${this.baseURL}/media.mp4`)
    if (start > 0) url.searchParams.set('start', String(start))
    const response = await fetch(url, {
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal
    })
    if (!response.ok || !response.body) throw new Error(`MKV 转封装流读取失败（HTTP ${response.status}）`)
    const reader = response.body.getReader()
    let appendedBytes = 0
    let lastPruneBytes = 0
    try {
      for (;;) {
        this.assertActive(generation)
        while (this.bufferedAhead() > this.forwardBufferSeconds + 15) {
          await delay(250, controller.signal)
          this.assertActive(generation)
        }
        const { done, value } = await reader.read()
        if (done) break
        if (value.length === 0) continue
        await this.append(sourceBuffer, value, controller.signal)
        if (
          this.info && mediaSource.readyState === 'open' &&
          Math.abs(mediaSource.duration - this.info.duration) > 0.05
        ) {
          mediaSource.duration = this.info.duration
        }
        appendedBytes += value.length
        if (appendedBytes - lastPruneBytes >= 8 * 1024 * 1024) {
          await this.prunePlayed(sourceBuffer, controller.signal)
          lastPruneBytes = appendedBytes
        }
      }
      this.assertActive(generation)
      while (sourceBuffer.updating) await this.waitForUpdate(sourceBuffer, controller.signal)
      if (mediaSource.readyState === 'open') mediaSource.endOfStream()
    } finally {
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
  }

  private bufferedAhead(): number {
    const current = this.video.currentTime
    const buffered = this.video.buffered
    for (let index = 0; index < buffered.length; index += 1) {
      if (current >= buffered.start(index) - 0.5 && current <= buffered.end(index)) {
        return Math.max(0, buffered.end(index) - current)
      }
    }
    return 0
  }

  private waitForUpdate(sourceBuffer: SourceBuffer, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        sourceBuffer.removeEventListener('updateend', onEnd)
        sourceBuffer.removeEventListener('error', onError)
        sourceBuffer.removeEventListener('abort', onError)
        signal?.removeEventListener('abort', onSignalAbort)
      }
      const onEnd = (): void => { cleanup(); resolve() }
      const onError = (): void => { cleanup(); reject(new Error('MKV 转封装数据追加失败')) }
      const onSignalAbort = (): void => { cleanup(); reject(abortError()) }
      sourceBuffer.addEventListener('updateend', onEnd, { once: true })
      sourceBuffer.addEventListener('error', onError, { once: true })
      sourceBuffer.addEventListener('abort', onError, { once: true })
      signal?.addEventListener('abort', onSignalAbort, { once: true })
      if (signal?.aborted) onSignalAbort()
    })
  }

  private updateSourceBuffer(
    sourceBuffer: SourceBuffer,
    signal: AbortSignal,
    operation: () => void
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        sourceBuffer.removeEventListener('updateend', onEnd)
        sourceBuffer.removeEventListener('error', onError)
        sourceBuffer.removeEventListener('abort', onError)
        signal.removeEventListener('abort', onSignalAbort)
      }
      const onEnd = (): void => { cleanup(); resolve() }
      const onError = (): void => { cleanup(); reject(new Error('MKV 转封装数据追加失败')) }
      const onSignalAbort = (): void => { cleanup(); reject(abortError()) }
      sourceBuffer.addEventListener('updateend', onEnd, { once: true })
      sourceBuffer.addEventListener('error', onError, { once: true })
      sourceBuffer.addEventListener('abort', onError, { once: true })
      signal.addEventListener('abort', onSignalAbort, { once: true })
      try {
        if (signal.aborted) throw abortError()
        operation()
      } catch (error) {
        cleanup()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private async append(sourceBuffer: SourceBuffer, bytes: Uint8Array, signal: AbortSignal): Promise<void> {
    while (sourceBuffer.updating) await this.waitForUpdate(sourceBuffer, signal)
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    await this.updateSourceBuffer(sourceBuffer, signal, () => sourceBuffer.appendBuffer(copy.buffer))
  }

  private async prunePlayed(sourceBuffer: SourceBuffer, signal: AbortSignal): Promise<void> {
    const keepAfter = this.video.currentTime - 30
    if (keepAfter <= 0 || this.video.buffered.length === 0) return
    const removeEnd = Math.min(keepAfter, this.video.buffered.end(0))
    if (removeEnd <= this.video.buffered.start(0) + 1) return
    while (sourceBuffer.updating) await this.waitForUpdate(sourceBuffer, signal)
    const removeStart = this.video.buffered.start(0)
    await this.updateSourceBuffer(sourceBuffer, signal, () => sourceBuffer.remove(removeStart, removeEnd))
  }

  private clearMediaSource(): void {
    this.sourceBuffer = undefined
    if (this.mediaSource && this.mediaSource.readyState === 'open') {
      try {
        this.mediaSource.endOfStream()
      } catch {
        // Replacing the element source is sufficient on older Chromium builds.
      }
    }
    this.mediaSource = undefined
    try {
      this.video.pause()
      this.video.removeAttribute('src')
      this.video.load()
    } catch {
      // The previous source may already have failed.
    }
    if (this.objectURL) URL.revokeObjectURL(this.objectURL)
    this.objectURL = undefined
  }

  destroy(): void {
    this.destroyed = true
    this.generation += 1
    this.controller?.abort()
    this.controller = undefined
    this.clearMediaSource()
    this.info = undefined
  }
}
