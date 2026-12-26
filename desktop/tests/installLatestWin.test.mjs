import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildApp,
  buildCspHelper,
  createBuildOutput,
  replaceBuild
} from '../scripts/install-latest-win.mjs'

const temporaryRoots = []

async function temporaryRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-win-install-test-'))
  temporaryRoots.push(root)
  return root
}

function writeFile(file, contents) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, contents)
}

function writeBuild(root, label) {
  writeFile(path.join(root, 'MacBox.exe'), `${label}-exe`)
  writeFile(path.join(root, 'resources', 'app.asar'), `${label}-asar`)
  writeFile(path.join(root, 'resources', 'csp-helper', 'macbox-csp-helper.jar'), `${label}-helper`)
  writeFile(path.join(root, 'resources', 'csp-helper', 'NOTICE.md'), `${label}-notice`)
  writeFile(path.join(root, 'resources', 'csp-helper', 'lib', 'runtime.jar'), `${label}-runtime`)
}

async function packageBuild(desktopRoot, label) {
  return buildApp({
    desktopRoot,
    buildHelper: () => undefined,
    runNpm: () => undefined,
    runBuilder: (_executable, args) => {
      const outputArg = args.find((arg) => arg.startsWith('--config.directories.output='))
      const outputDir = outputArg.slice('--config.directories.output='.length)
      writeBuild(path.join(outputDir, 'win-unpacked'), label)
      return { status: 0 }
    }
  })
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe('Windows install build freshness', () => {
  it('rebuilds csp-helper instead of trusting a stale target', async () => {
    const root = await temporaryRoot()
    const target = path.join(root, 'csp-helper', 'target')
    writeFile(path.join(target, 'macbox-csp-helper.jar'), 'stale')
    const calls = []
    buildCspHelper({
      javaAvailable: true,
      runNpm: (args) => {
        calls.push(args)
        writeFile(path.join(target, 'macbox-csp-helper.jar'), 'current')
      }
    })
    expect(calls).toEqual([['run', 'build:csp']])
    expect(readFileSync(path.join(target, 'macbox-csp-helper.jar'), 'utf8')).toBe('current')
  })

  it('refuses to reuse a forged target when Java 17 is unavailable', async () => {
    const root = await temporaryRoot()
    const jar = path.join(root, 'csp-helper', 'target', 'macbox-csp-helper.jar')
    writeFile(jar, 'forged')
    let buildCalled = false
    expect(() => buildCspHelper({
      javaAvailable: false,
      runNpm: () => { buildCalled = true }
    })).toThrow('existing target files are not reused')
    expect(buildCalled).toBe(false)
    expect(readFileSync(jar, 'utf8')).toBe('forged')
  })

  it('creates a new empty package output instead of reusing an existing directory', async () => {
    const root = await temporaryRoot()
    const release = path.join(root, 'release')
    const stale = path.join(release, 'win-build-stale')
    writeFile(path.join(stale, 'win-unpacked', 'MacBox.exe'), 'stale')
    const first = await createBuildOutput(release)
    const second = await createBuildOutput(release)
    expect(first).not.toBe(stale)
    expect(second).not.toBe(stale)
    expect(second).not.toBe(first)
    expect(readdirSync(first)).toEqual([])
    expect(readdirSync(second)).toEqual([])
  })

  it('leaves the installed app untouched when packaging fails', async () => {
    const root = await temporaryRoot()
    const installDir = path.join(root, 'release', 'win-unpacked')
    writeBuild(installDir, 'old')
    await expect(buildApp({
      desktopRoot: root,
      buildHelper: () => undefined,
      runNpm: () => undefined,
      runBuilder: (_executable, args) => {
        const outputArg = args.find((arg) => arg.startsWith('--config.directories.output='))
        const outputDir = outputArg.slice('--config.directories.output='.length)
        writeFile(path.join(outputDir, 'win-unpacked', 'MacBox.exe'), 'half-built')
        return { status: 1 }
      }
    })).rejects.toThrow('electron-builder --win --dir exited 1')
    expect(readFileSync(path.join(installDir, 'MacBox.exe'), 'utf8')).toBe('old-exe')
    expect(readFileSync(path.join(installDir, 'resources', 'app.asar'), 'utf8')).toBe('old-asar')
    expect(readdirSync(path.join(root, 'release'))).toEqual(['win-unpacked'])
  })
})

describe('Windows install replacement', () => {
  it('installs a successful current build and backs up the complete previous app', async () => {
    const root = await temporaryRoot()
    const installDir = path.join(root, 'release', 'win-unpacked')
    const backupParent = path.join(root, 'backups')
    const statePath = path.join(root, 'state', 'desktop-state.json')
    writeBuild(installDir, 'old')
    writeFile(path.join(installDir, 'old-only.dll'), 'old-only')
    writeFile(statePath, 'state')
    const built = await packageBuild(root, 'new')
    const backupDir = await replaceBuild(built, {
      installDir, backupParent, statePath, stamp: 'test'
    })
    expect(readFileSync(path.join(installDir, 'MacBox.exe'), 'utf8')).toBe('new-exe')
    expect(readFileSync(path.join(installDir, 'resources', 'csp-helper', 'macbox-csp-helper.jar'), 'utf8')).toBe('new-helper')
    expect(existsSync(path.join(installDir, 'old-only.dll'))).toBe(false)
    expect(readFileSync(path.join(backupDir, 'win-unpacked', 'old-only.dll'), 'utf8')).toBe('old-only')
    expect(readFileSync(path.join(backupDir, 'desktop-state.json'), 'utf8')).toBe('state')
  })

  it('restores the whole previous app when new-build verification fails', async () => {
    const root = await temporaryRoot()
    const installDir = path.join(root, 'release', 'win-unpacked')
    writeBuild(installDir, 'old')
    writeFile(path.join(installDir, 'old-only.dll'), 'old-only')
    const built = await packageBuild(root, 'new')
    writeFile(path.join(built.newBuiltDir, 'new-only.dll'), 'new-only')
    const forged = {
      ...built,
      hashes: { ...built.hashes, 'resources/csp-helper/macbox-csp-helper.jar': '0'.repeat(64) }
    }
    await expect(replaceBuild(forged, {
      installDir,
      backupParent: path.join(root, 'backups'),
      statePath: path.join(root, 'state', 'desktop-state.json'),
      stamp: 'test'
    })).rejects.toThrow('previous app will be restored')
    expect(readFileSync(path.join(installDir, 'MacBox.exe'), 'utf8')).toBe('old-exe')
    expect(readFileSync(path.join(installDir, 'resources', 'app.asar'), 'utf8')).toBe('old-asar')
    expect(readFileSync(path.join(installDir, 'old-only.dll'), 'utf8')).toBe('old-only')
    expect(existsSync(path.join(installDir, 'new-only.dll'))).toBe(false)
  })

  it('refuses to delete or overwrite an unrecognized user directory', async () => {
    const root = await temporaryRoot()
    const installDir = path.join(root, 'release', 'win-unpacked')
    writeFile(path.join(installDir, 'user-data.txt'), 'keep-me')
    const built = await packageBuild(root, 'new')
    await expect(replaceBuild(built, {
      installDir,
      backupParent: path.join(root, 'backups'),
      statePath: path.join(root, 'state', 'desktop-state.json'),
      stamp: 'test'
    })).rejects.toThrow('not a recognized MacBox installation')
    expect(readFileSync(path.join(installDir, 'user-data.txt'), 'utf8')).toBe('keep-me')
    expect(existsSync(path.join(installDir, 'MacBox.exe'))).toBe(false)
    expect(readFileSync(path.join(built.newBuiltDir, 'MacBox.exe'), 'utf8')).toBe('new-exe')
  })
})
