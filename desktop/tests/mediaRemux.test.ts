import { EventEmitter } from 'node:events'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MediaRemuxService, parseRemuxProbe, shouldRemuxCloudPlayback, type MediaRemuxServiceOptions } from '../src/main/mediaRemux'

interface FakeToolProcess extends EventEmitter {
  stdout: PassThrough
  stderr: PassThrough
  killed: boolean
  kill: ReturnType<typeof vi.fn>
}

const fixtureProbe = {
  format: { duration: '1432.5', size: '939992206', format_name: 'matroska,webm' },
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', profile: 'High', width: 1920, height: 1080, pix_fmt: 'yuv420p' },
    { index: 1, codec_type: 'audio', codec_name: 'aac', profile: 'LC', channels: 2, channel_layout: 'stereo', tags: { language: 'jpn' } },
    { index: 2, codec_type: 'subtitle', codec_name: 'ass', tags: { language: 'chi' } }
  ]
}

const services = new Set<MediaRemuxService>()

afterEach(async () => {
  await Promise.all([...services].map((service) => service.closeForTests()))
  services.clear()
})

function service(options: Partial<Pick<MediaRemuxServiceOptions, 'spawnProcess' | 'openUpstream'>> = {}): MediaRemuxService {
  const created = new MediaRemuxService({
    ffmpegPath: '/fixture/ffmpeg',
    ffprobePath: '/fixture/ffprobe',
    spawnProcess: options.spawnProcess,
    openUpstream: options.openUpstream
  })
  services.add(created)
  return created
}

function upstream(statusCode: number, headers: Record<string, string>, body = ''): Readable {
  return Object.assign(Readable.from([body]), { statusCode, headers })
}

function fakeProcess(output = '', exitCode = 0): FakeToolProcess {
  const emitter = new EventEmitter()
  const child = Object.assign(emitter, {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killed: false,
    kill: vi.fn(() => {
      child.killed = true
      queueMicrotask(() => child.emit('close', null))
      return true
    })
  })
  queueMicrotask(() => {
    child.stdout.end(output)
    child.stderr.end()
    child.emit('close', exitCode)
  })
  return child
}

function spawnStub(implementation: (command: string, args: string[]) => FakeToolProcess): MediaRemuxServiceOptions['spawnProcess'] {
  return implementation as unknown as MediaRemuxServiceOptions['spawnProcess']
}

describe('MKV remux metadata', () => {
  it('selects Quark MKV without enabling unrelated containers or providers', () => {
    expect(shouldRemuxCloudPlayback({ provider: 'quark', format: 'mkv' })).toBe(true)
    expect(shouldRemuxCloudPlayback({ provider: 'quark', format: '', temporaryCopy: { fileName: 'episode.MKV' } })).toBe(true)
    expect(shouldRemuxCloudPlayback({ provider: 'aliyun', format: 'mkv' })).toBe(false)
    expect(shouldRemuxCloudPlayback({ provider: 'quark', format: 'mp4' })).toBe(false)
  })

  it('keeps safe media metadata and maps H.264 with the first compatible audio', () => {
    const metadata = parseRemuxProbe(fixtureProbe)
    expect(metadata).toMatchObject({
      duration: 1432.5,
      size: 939992206,
      formatName: 'matroska,webm',
      video: { index: 0, codecName: 'h264', profile: 'High', pixFmt: 'yuv420p' },
      audio: { index: 1, codecName: 'aac', channels: 2 },
      subtitles: [{ index: 2, codecName: 'ass', language: 'chi' }]
    })
  })

  it.each([
    ['HEVC', { ...fixtureProbe, streams: [{ index: 0, codec_type: 'video', codec_name: 'hevc' }] }],
    ['AC-3', { ...fixtureProbe, streams: [fixtureProbe.streams[0], { index: 1, codec_type: 'audio', codec_name: 'ac3' }] }]
  ])('rejects %s instead of silently transcoding or discarding all audio', (_name, value) => {
    expect(() => parseRemuxProbe(value)).toThrow('不能仅靠无损转封装播放')
  })
})

describe('MediaRemuxService', () => {
  it('stream-copies the selected streams from the requested seek', async () => {
    const calls: Array<{ command: string; args: string[] }> = []
    const spawnProcess = spawnStub((command: string, args: string[]) => {
      calls.push({ command, args })
      return fakeProcess(command.includes('ffprobe') ? JSON.stringify(fixtureProbe) : 'fragmented-mp4-fixture')
    })
    const remux = service({ spawnProcess })
    const session = await remux.createSession('https://media.example.com/episode.mkv?signature=private', {}, 7)
    const response = await fetch(`${session.url}/media.mp4?start=12.5`)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('fragmented-mp4-fixture')
    const ffmpeg = calls.find((call) => call.command === '/fixture/ffmpeg')!
    expect(ffmpeg.args).toContain('-c')
    expect(ffmpeg.args[ffmpeg.args.indexOf('-c') + 1]).toBe('copy')
    expect(ffmpeg.args).toContain('-ss')
    expect(ffmpeg.args[ffmpeg.args.indexOf('-ss') + 1]).toBe('12.500')
    expect(ffmpeg.args).not.toContain('-output_ts_offset')
    expect(ffmpeg.args.filter((arg) => arg === '-map').map((arg, index) => ({ arg, index }))).toHaveLength(2)
    expect(ffmpeg.args).toContain('0:0')
    expect(ffmpeg.args).toContain('0:1')
    expect(ffmpeg.args).not.toContain('0:2')
    expect(ffmpeg.args.join(' ')).not.toContain('signature=private')
    expect(ffmpeg.args.join(' ')).toContain('frag_keyframe+empty_moov+default_base_moof')
  })

  it('forwards bounded ranges and strips credentials on cross-origin redirects', async () => {
    const openUpstream = vi.fn()
      .mockResolvedValueOnce(upstream(302, { location: 'https://cdn.example.net/final.mkv' }))
      .mockResolvedValueOnce(upstream(206, { 'content-range': 'bytes 0-3/8', 'content-type': 'video/x-matroska' }, 'test'))
    const remux = service({ openUpstream, spawnProcess: spawnStub(() => fakeProcess()) })
    const session = await remux.createSession('https://media.example.com/episode.mkv', {
      Cookie: 'private-cookie', Authorization: 'private-token', Referer: 'https://pan.quark.cn/', 'User-Agent': 'fixture'
    }, 8)
    const response = await fetch(`${session.url}/source`, { headers: { Range: 'bytes=0-3' } })
    expect(response.status).toBe(206)
    expect(await response.text()).toBe('test')
    expect(openUpstream).toHaveBeenCalledTimes(2)
    expect(openUpstream.mock.calls[0][0].headers.Range).toBe('bytes=0-3')
    const redirected = openUpstream.mock.calls[1][0]
    expect(redirected.url).toBe('https://cdn.example.net/final.mkv')
    expect(redirected.headers.Range).toBe('bytes=0-3')
    expect(redirected.headers.Cookie).toBeUndefined()
    expect(redirected.headers.Authorization).toBeUndefined()
    expect(redirected.headers.Referer).toBeUndefined()
    expect(redirected.headers['User-Agent']).toBe('fixture')
  })

  it('reports safe upstream status without leaking source URLs or credentials', async () => {
    const remux = service({ spawnProcess: spawnStub(() => fakeProcess('', 1)) })
    const secretURL = 'https://media.example.com/episode.mkv?signature=do-not-leak'
    const session = await remux.createSession(secretURL, { Cookie: 'do-not-leak-cookie' }, 9)
    ;(remux as unknown as { sessions: Map<string, { lastUpstreamStatus: number }> }).sessions
      .get(session.sessionID)!.lastUpstreamStatus = 412
    const response = await fetch(`${session.url}/info.json`)
    const text = await response.text()
    expect(response.status).toBe(502)
    expect(text).toContain('HTTP 412')
    expect(text).not.toContain('do-not-leak')
    expect(text).not.toContain('media.example.com')
  })

  it('kills in-flight tools and rejects requests when a session is revoked', async () => {
    const emitter = new EventEmitter()
    const child: FakeToolProcess = Object.assign(emitter, {
      stdout: new PassThrough(), stderr: new PassThrough(), killed: false,
      kill: vi.fn(() => {
        child.killed = true
        queueMicrotask(() => child.emit('close', null))
        return true
      })
    })
    const remux = service({ spawnProcess: spawnStub(() => child) })
    const session = await remux.createSession('https://media.example.com/episode.mkv', {}, 10)
    const pending = fetch(`${session.url}/info.json`)
    await vi.waitFor(() => expect(remux['sessions'].get(session.sessionID)?.processes.size).toBe(1))
    remux.revoke(session.sessionID)
    const response = await pending
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('media.example.com')
    expect(child.kill).toHaveBeenCalled()
    expect(remux['sessions'].size).toBe(0)
    expect((await fetch(`${session.url}/info.json`)).status).toBe(403)
  })
})
