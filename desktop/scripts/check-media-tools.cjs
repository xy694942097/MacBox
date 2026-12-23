const { existsSync, statSync } = require('node:fs')
const path = require('node:path')

const ARCH_NAMES = { 1: 'x64', 3: 'arm64' }

/** Fail instead of silently packaging a player without its target media tools. */
module.exports = async function checkMediaTools(context) {
  const platform = context.electronPlatformName
  const arch = ARCH_NAMES[context.arch]
  if (!arch || !['darwin', 'win32', 'linux'].includes(platform)) {
    throw new Error(`MKV 转封装工具不支持此打包目标：${platform}/${String(context.arch)}`)
  }
  const extension = platform === 'win32' ? '.exe' : ''
  const root = path.resolve(__dirname, '..')
  const tools = [
    path.join(root, 'node_modules', 'ffmpeg-static', `ffmpeg${extension}`),
    path.join(root, 'node_modules', '@ffprobe-installer', `${platform}-${arch}`, `ffprobe${extension}`)
  ]
  const missing = tools.filter((file) => !existsSync(file) || !statSync(file).isFile())
  if (missing.length > 0) {
    throw new Error(
      `缺少 ${platform}-${arch} 的 FFmpeg/FFprobe，不能在当前主机交叉打包该目标。` +
      '请在目标平台使用锁文件安装依赖后重新打包；不得在播放时下载二进制。'
    )
  }
}

if (require.main === module) {
  const [platform, archName] = process.argv.slice(2)
  const arch = { x64: 1, arm64: 3 }[archName]
  module.exports({ electronPlatformName: platform, arch }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
