#!/usr/bin/env node
// Update this checkout to origin/main, back up and quit the running Windows
// build, rebuild it, sync the new resources into the installed app, and
// relaunch MacBox if it was running.
// Windows only; macOS uses scripts/install-latest-mac.sh.
//
//   npm --prefix desktop run install:win
//   npm --prefix desktop run install:win -- --dry-run       build only, leave the installed app alone
//   npm --prefix desktop run install:win -- --allow-local   package this checkout even if it differs from origin/main
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktop, '..')
const builtDir = path.join(desktop, 'release', 'win-unpacked')
const builtExe = path.join(builtDir, 'MacBox.exe')
const stateFile = path.join(os.homedir(), '.macbox', 'desktop-state.json')
const backupRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'MacBoxBackups')
const dependencyStamp = path.join(desktop, 'release', '.package-lock.win.sha256')

function parseArgs(argv) {
  const unknownArgs = argv.filter((arg) => !['--dry-run', '--allow-local'].includes(arg))
  if (unknownArgs.length > 0) throw new Error(`Unknown option: ${unknownArgs.join(', ')}`)
  return { dryRun: argv.includes('--dry-run'), allowLocal: argv.includes('--allow-local') }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const step = (message) => console.log(`\n==> ${message}`)

function git(args) {
  const result = spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', stdio: 'pipe' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`)
  }
  return result.stdout.trim()
}

function npmRun(args) {
  const result = spawnSync('npm.cmd', ['--prefix', desktop, ...args], {
    cwd: desktop,
    stdio: 'inherit',
    shell: true
  })
  if (result.status !== 0) throw new Error(`npm ${args.join(' ')} exited ${result.status}`)
}

function powershell(script) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    stdio: 'pipe'
  })
  if (result.status !== 0) {
    throw new Error(`PowerShell failed: ${(result.stderr || result.stdout || '').trim()}`)
  }
  return result.stdout.trim()
}

function appProcesses() {
  const output = powershell(
    `Get-CimInstance Win32_Process -Filter "Name='MacBox.exe'" | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress`
  )
  if (!output) return []
  const parsed = JSON.parse(output)
  return Array.isArray(parsed) ? parsed : [parsed]
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function updateCheckout(allowLocal) {
  step('Updating to origin/main')
  git(['fetch', 'origin', 'main'])
  const ancestor = spawnSync('git', ['-C', repoRoot, 'merge-base', '--is-ancestor', 'HEAD', 'origin/main'])
  if (ancestor.status === 0) git(['merge', '--ff-only', 'origin/main'])
  if (allowLocal) {
    console.log('Packaging the current checkout as is (--allow-local).')
    return
  }
  const base = git(['rev-parse', 'origin/main'])
  const head = git(['rev-parse', 'HEAD'])
  // Use content-level diff: on Windows core.autocrlf can mark generated
  // spiderAssets files as modified even when their contents match HEAD.
  const unstaged = spawnSync('git', ['-C', repoRoot, 'diff', '--quiet'])
  const staged = spawnSync('git', ['-C', repoRoot, 'diff', '--cached', '--quiet'])
  const untracked = git(['ls-files', '--others', '--exclude-standard'])
  if (head !== base || unstaged.status !== 0 || staged.status !== 0 || untracked !== '') {
    console.error('This checkout differs from origin/main, so it was not packaged.')
    console.error(git(['status', '--porcelain']))
    console.error('Commit and merge the work first, or pass --allow-local to package it as is.')
    process.exit(1)
  }
  console.log(`Building ${git(['rev-parse', '--short', 'origin/main'])} on ${git(['rev-parse', '--abbrev-ref', 'HEAD'])}.`)
}

async function installDependencies() {
  const lockFile = path.join(desktop, 'package-lock.json')
  const lockSha = sha256(lockFile)
  let stamp = ''
  try { stamp = (await fs.readFile(dependencyStamp, 'utf8')).trim() } catch {}
  if (!existsSync(path.join(desktop, 'node_modules')) || stamp !== lockSha) {
    step('Installing dependencies')
    npmRun(['ci'])
    await fs.mkdir(path.dirname(dependencyStamp), { recursive: true })
    await fs.writeFile(dependencyStamp, `${lockSha}\n`)
  }
}

function hasJava17() {
  const candidates = []
  if (process.env.MACBOX_CSP_JAVA) candidates.push(process.env.MACBOX_CSP_JAVA)
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, 'bin', 'java.exe'))
  candidates.push('java.exe')
  for (const candidate of candidates) {
    try {
      const result = spawnSync(candidate, ['-version'], { encoding: 'utf8', timeout: 5_000 })
      if (result.status === 0 && /version "17(?:\.|")/.test(`${result.stdout ?? ''}\n${result.stderr ?? ''}`)) return true
    } catch {}
  }
  return false
}

export function buildCspHelper({ javaAvailable = hasJava17(), runNpm = npmRun } = {}) {
  if (!javaAvailable) {
    throw new Error('Java 17 (JAVA_HOME or MACBOX_CSP_JAVA) is required to rebuild csp-helper; existing target files are not reused.')
  }
  runNpm(['run', 'build:csp'])
}

export async function createBuildOutput(releaseDir) {
  await fs.mkdir(releaseDir, { recursive: true })
  return fs.mkdtemp(path.join(releaseDir, 'win-build-'))
}

async function hashDirectory(root) {
  const hashes = {}
  async function visit(directory, prefix = '') {
    const entries = await fs.readdir(directory, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), relative)
      else if (entry.isFile()) hashes[relative] = sha256(path.join(directory, entry.name))
    }
  }
  await visit(root)
  return hashes
}

async function readBuildHashes(root) {
  const asar = path.join(root, 'resources', 'app.asar')
  const executable = path.join(root, 'MacBox.exe')
  const helper = path.join(root, 'resources', 'csp-helper')
  const required = [
    asar,
    executable,
    path.join(helper, 'macbox-csp-helper.jar'),
    path.join(helper, 'NOTICE.md'),
    path.join(helper, 'lib')
  ]
  if (required.some((file) => !existsSync(file))) {
    throw new Error(`${root} was not produced completely.`)
  }
  const helperHashes = await hashDirectory(helper)
  if (!Object.keys(helperHashes).some((file) => file.startsWith('lib/') && file.endsWith('.jar'))) {
    throw new Error(`${helper} does not contain its runtime libraries.`)
  }
  const hashes = {
    'MacBox.exe': sha256(executable),
    'resources/app.asar': sha256(asar)
  }
  for (const [file, hash] of Object.entries(helperHashes)) {
    hashes[`resources/csp-helper/${file}`] = hash
  }
  return hashes
}

function assertMatchingHashes(actual, expected) {
  const files = Object.keys(expected)
  if (Object.keys(actual).length !== files.length || files.some((file) => actual[file] !== expected[file])) {
    throw new Error('Installed files do not match the new build; the previous app will be restored.')
  }
}

export async function buildApp({
  desktopRoot = desktop,
  buildHelper = buildCspHelper,
  runNpm = npmRun,
  runBuilder = spawnSync
} = {}) {
  step('Building Windows app')
  buildHelper()
  runNpm(['run', 'build'])
  // Always package into a new, empty directory owned by this run. Existing
  // release directories and helper targets are never treated as a fresh build.
  const outputDir = await createBuildOutput(path.join(desktopRoot, 'release'))
  try {
    const cli = path.join(desktopRoot, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
    const builder = runBuilder(process.execPath, [
      cli, '--win', '--dir', '--publish', 'never',
      `--config.directories.output=${outputDir}`
    ], { cwd: desktopRoot, stdio: 'inherit' })
    if (builder.status !== 0) throw new Error(`electron-builder --win --dir exited ${builder.status}`)
    const newBuiltDir = path.join(outputDir, 'win-unpacked')
    const hashes = await readBuildHashes(newBuiltDir)
    return { outputDir, newBuiltDir, asarSha: hashes['resources/app.asar'], hashes }
  } catch (error) {
    try { await fs.rm(outputDir, { recursive: true, force: true }) } catch {}
    throw error
  }
}

function assertInstallDirectory(installDir) {
  if (!existsSync(installDir)) return
  if (!existsSync(path.join(installDir, 'MacBox.exe')) || !existsSync(path.join(installDir, 'resources', 'app.asar'))) {
    throw new Error(`${installDir} is not a recognized MacBox installation; refusing to replace it.`)
  }
}

async function quitApp() {
  const processes = appProcesses()
  if (processes.length === 0) return false
  const normalizedBuilt = path.resolve(builtExe).toLowerCase()
  const foreign = processes.filter((entry) => !entry.ExecutablePath || path.resolve(entry.ExecutablePath).toLowerCase() !== normalizedBuilt)
  if (foreign.length > 0) {
    throw new Error(
      `MacBox.exe is running from another location (expected ${normalizedBuilt}, got ` +
      `${foreign.map((entry) => String(entry.ExecutablePath)).join(', ')}); refusing to replace it.`
    )
  }
  step('Quitting MacBox')
  const mainPids = processes.map((entry) => Number(entry.ProcessId)).filter(Number.isFinite)
  powershell(`foreach ($id in @(${mainPids.join(',')})) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p) { $p.CloseMainWindow() | Out-Null } }`)
  for (let waited = 0; waited < 30; waited += 1) {
    if (appProcesses().length === 0) return true
    await sleep(1_000)
  }
  throw new Error('MacBox is still running, so nothing was replaced.')
}

async function backupApp(stamp, { installDir, backupParent, statePath }) {
  await fs.mkdir(backupParent, { recursive: true })
  const backupDir = await fs.mkdtemp(path.join(backupParent, `${stamp}-`))
  if (existsSync(installDir)) {
    await fs.cp(installDir, path.join(backupDir, 'win-unpacked'), { recursive: true })
  }
  if (existsSync(statePath)) {
    await fs.copyFile(statePath, path.join(backupDir, 'desktop-state.json'))
  }
  console.log(`Previous build and state kept in ${backupDir}`)
  return backupDir
}

export async function replaceBuild(built, {
  installDir = builtDir,
  backupParent = backupRoot,
  statePath = stateFile,
  stamp = new Date().toISOString().replace(/[:.]/g, '-')
} = {}) {
  step('Replacing installed build')
  assertInstallDirectory(installDir)
  const backupDir = await backupApp(stamp, { installDir, backupParent, statePath })
  const hadPrevious = existsSync(installDir)
  let previousRoot = ''
  let heldPrevious = ''
  let movedPrevious = false
  let movedNew = false
  try {
    if (hadPrevious) {
      // Keep the old directory on the same filesystem until the new build is
      // verified. The separate backup may be on another Windows drive.
      previousRoot = await fs.mkdtemp(path.join(path.dirname(installDir), 'win-previous-'))
      heldPrevious = path.join(previousRoot, 'win-unpacked')
      await fs.rename(installDir, heldPrevious)
      movedPrevious = true
    }
    await fs.rename(built.newBuiltDir, installDir)
    movedNew = true
    assertMatchingHashes(await readBuildHashes(installDir), built.hashes)
  } catch (error) {
    const restoreErrors = []
    if (movedNew) {
      try { await fs.rm(installDir, { recursive: true, force: true }) } catch (restoreError) { restoreErrors.push(restoreError) }
    }
    if (movedPrevious) {
      try { await fs.rename(heldPrevious, installDir) } catch (restoreError) { restoreErrors.push(restoreError) }
    }
    if (restoreErrors.length > 0) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}; restore failed, previous build remains at ${heldPrevious || backupDir}`)
    }
    if (previousRoot) {
      try { await fs.rm(previousRoot, { recursive: true, force: true }) } catch {}
    }
    if (hadPrevious) console.error(`Replacement failed; the complete previous app was restored. Backup: ${backupDir}.`)
    throw error
  }
  if (previousRoot) {
    try { await fs.rm(previousRoot, { recursive: true, force: true }) } catch {
      console.log(`Temporary previous build kept at ${previousRoot} (safe to delete manually).`)
    }
  }
  return backupDir
}

async function relaunchApp() {
  step('Relaunching MacBox')
  const child = spawn(builtExe, [], { cwd: builtDir, detached: true, stdio: 'ignore' })
  child.unref()
  for (let waited = 0; waited < 15; waited += 1) {
    if (appProcesses().length > 0) {
      console.log('MacBox restarted.')
      return
    }
    await sleep(1_000)
  }
  throw new Error('MacBox did not start within 15 seconds.')
}

export async function main(argv = process.argv.slice(2)) {
  if (process.platform !== 'win32') {
    console.error('This script installs the Windows app only.')
    process.exit(1)
  }
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
    return
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  updateCheckout(options.allowLocal)
  await installDependencies()
  if (options.dryRun) {
    step('Dry run: building without replacing the installed app')
    buildCspHelper()
    npmRun(['run', 'build'])
    console.log(`Dry run: ${builtDir} was left untouched.`)
    return
  }

  // Finish and verify the new build before quitting or changing the old app.
  const built = await buildApp()
  try {
    const wasRunning = await quitApp()
    await replaceBuild(built, { stamp })
    if (!wasRunning) {
      console.log('MacBox was not running, so it was not started.')
    } else {
      await relaunchApp()
    }
    step('Installed')
    console.log(`Build: ${built.asarSha}`)
  } finally {
    try {
      await fs.rm(built.outputDir, { recursive: true, force: true })
    } catch {
      console.log(`Temporary build output kept at ${built.outputDir} (safe to delete manually).`)
    }
  }
}

const invokedAsScript = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedAsScript) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
