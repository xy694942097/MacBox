import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from '@ffprobe-installer/ffprobe'
import { existsSync } from 'node:fs'
import { MediaRemuxService } from './mediaRemux'

function executablePath(rawPath: string | null | undefined): string | undefined {
  if (!rawPath) return undefined
  const unpacked = rawPath.replace(/app\.asar([/\\])/, 'app.asar.unpacked$1')
  return existsSync(unpacked) ? unpacked : undefined
}

export function createBundledMediaRemuxService(): MediaRemuxService | undefined {
  const ffmpegPath = executablePath(ffmpegStatic)
  const ffprobePath = executablePath(ffprobeStatic.path)
  if (!ffmpegPath || !ffprobePath) return undefined
  return new MediaRemuxService({ ffmpegPath, ffprobePath })
}
