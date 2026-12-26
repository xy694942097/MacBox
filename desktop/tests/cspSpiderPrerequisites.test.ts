import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HttpClient } from '../src/core'
import type { CspSpiderTarget } from '../src/main/cspSpider'

const childProcess = vi.hoisted(() => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
  realSpawn: undefined as unknown as typeof import('node:child_process').spawn
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  childProcess.realSpawn = actual.spawn
  return { ...actual, execFile: childProcess.execFile, spawn: childProcess.spawn }
})

// Import after the child_process mock so the production Java probe is controlled.
const { CspSpiderService } = await import('../src/main/cspSpider')

const tempDirs: string[] = []
const fixtureHelper = path.resolve(__dirname, 'fixtures/csp-helper-fixture.mjs')

function remoteTarget(): CspSpiderTarget {
  return {
    siteId: 'fixture-site',
    name: 'CSP fixture',
    api: 'csp_Fixture',
    jar: 'https://example.com/spider.jar',
    ext: 'https://example.com/ext.json'
  }
}

async function executablePaths(helperInstalled = true): Promise<{ helperPath: string; javaExecutable: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-csp-prerequisites-'))
  tempDirs.push(dir)
  const helperPath = path.join(dir, 'macbox-csp-helper.jar')
  if (helperInstalled) await fs.writeFile(helperPath, 'owned helper fixture')
  return { helperPath, javaExecutable: path.join(dir, 'java') }
}

function stubJava(version: string | undefined, events: string[] = []): void {
  childProcess.execFile.mockImplementation((_executable, _args, _options, callback) => {
    events.push('java')
    queueMicrotask(() => {
      if (!version) callback(new Error('java not found'))
      else callback(null, { stdout: '', stderr: `openjdk version "${version}"` })
    })
  })
}

function recordingDownloads(events: string[] = []): { jarHttpClient: HttpClient; requests: string[] } {
  const requests: string[] = []
  return {
    requests,
    jarHttpClient: {
      send: async ({ url }) => {
        requests.push(url)
        events.push(url)
        return {
          status: 200,
          headers: { 'cache-control': 'no-store' },
          body: Buffer.from('owned fixture')
        }
      }
    }
  }
}

beforeEach(() => {
  childProcess.execFile.mockReset()
  childProcess.spawn.mockReset()
})

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('CspSpiderService production prerequisites', () => {
  it('rejects a missing helper before downloading JAR or ext', async () => {
    const { helperPath, javaExecutable } = await executablePaths(false)
    const { jarHttpClient, requests } = recordingDownloads()
    stubJava('17.0.1')
    const service = new CspSpiderService({ helperPath, javaExecutable, jarHttpClient })

    await expect(service.categories(remoteTarget())).rejects.toThrow('helper 未安装')
    expect(requests).toHaveLength(0)
    expect(childProcess.execFile).not.toHaveBeenCalled()
    expect(childProcess.spawn).not.toHaveBeenCalled()
  })

  it('rejects missing Java before downloading JAR or ext', async () => {
    const paths = await executablePaths()
    const { jarHttpClient, requests } = recordingDownloads()
    stubJava(undefined)
    const service = new CspSpiderService({ ...paths, jarHttpClient })

    await expect(service.categories(remoteTarget())).rejects.toThrow('需要 Java 17')
    expect(requests).toHaveLength(0)
    expect(childProcess.execFile).toHaveBeenCalledTimes(1)
    expect(childProcess.spawn).not.toHaveBeenCalled()
  })

  it('rejects Java 21 before downloading JAR or ext', async () => {
    const paths = await executablePaths()
    const { jarHttpClient, requests } = recordingDownloads()
    stubJava('21.0.1')
    const service = new CspSpiderService({ ...paths, jarHttpClient })

    await expect(service.categories(remoteTarget())).rejects.toThrow('需要 Java 17')
    expect(requests).toHaveLength(0)
    expect(childProcess.execFile).toHaveBeenCalledTimes(1)
    expect(childProcess.spawn).not.toHaveBeenCalled()
  })

  it('checks Java 17 once, then materializes JAR and ext before launching the helper', async () => {
    const paths = await executablePaths()
    const events: string[] = []
    const { jarHttpClient, requests } = recordingDownloads(events)
    stubJava('17.0.1', events)
    childProcess.spawn.mockImplementation((_executable, _args, options) => {
      events.push('spawn')
      return childProcess.realSpawn(process.execPath, [fixtureHelper], options)
    })
    const service = new CspSpiderService({ ...paths, jarHttpClient })

    expect(await service.categories(remoteTarget())).toEqual([{ id: 'movie', name: '电影' }])
    expect(events).toEqual([
      'java',
      'https://example.com/spider.jar',
      'https://example.com/ext.json',
      'spawn'
    ])
    expect(requests).toHaveLength(2)
    expect(childProcess.execFile).toHaveBeenCalledTimes(1)
    expect(childProcess.spawn).toHaveBeenCalledTimes(1)
  })
})
