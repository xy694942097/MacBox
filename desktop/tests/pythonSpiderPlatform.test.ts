import { execFile, spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as net from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { PythonSpiderService, type PythonSpiderTarget } from '../src/main/pythonSpider'

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: vi.fn(),
  spawn: vi.fn()
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  mkdtemp: vi.fn(),
  open: vi.fn(),
  realpath: vi.fn(),
  rm: vi.fn(),
  stat: vi.fn()
}))

vi.mock('node:net', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:net')>(),
  createServer: vi.fn()
}))

describe('PythonSpiderService platform preflight', () => {
  it('rejects every model operation on win32 before rule or process side effects', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      const send = vi.fn()
      const command = vi.fn()
      const service = new PythonSpiderService({
        httpClient: { send },
        scriptHttpClient: { send },
        command
      })
      const remote: PythonSpiderTarget = {
        siteId: 'remote',
        name: 'Remote Python',
        api: 'https://cdn.example.com/spider.py'
      }
      const operations = [
        () => service.categories(remote),
        () => service.videos(remote, undefined, 1),
        () => service.videos(remote, 'movie', 1),
        () => service.search(remote, 'keyword', 1),
        () => service.detail(remote, 'video-1'),
        () => service.play(remote, 'flag', 'https://media.example.com/index.m3u8')
      ]
      for (const operation of operations) {
        await expect(operation()).rejects.toThrow('Python Spider 当前仅支持 macOS')
      }

      const local: PythonSpiderTarget = {
        siteId: 'local',
        name: 'Local Python',
        api: './spider.py',
        configPath: '/config/config.json'
      }
      await expect(service.categories(local)).rejects.toThrow('Python Spider 当前仅支持 macOS')

      expect(send).toHaveBeenCalledTimes(0)
      expect(fs.open).toHaveBeenCalledTimes(0)
      expect(fs.realpath).toHaveBeenCalledTimes(0)
      expect(fs.mkdtemp).toHaveBeenCalledTimes(0)
      expect(fs.rm).toHaveBeenCalledTimes(0)
      expect(fs.stat).toHaveBeenCalledTimes(0)
      expect(net.createServer).toHaveBeenCalledTimes(0)
      expect(execFile).toHaveBeenCalledTimes(0)
      expect(spawn).toHaveBeenCalledTimes(0)
      expect(command).toHaveBeenCalledTimes(0)
    } finally {
      platform.mockRestore()
    }
  })
})
