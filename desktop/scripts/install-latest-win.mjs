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
const builtResources = path.join(builtDir, 'resources')
const builtAsar = path.join(builtResources, 'app.asar')
const stateFile = path.join(os.homedir(), '.macbox', 'desktop-state.json')
const backupRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'MacBoxBackups')
const dependencyStamp = path.join(desktop, 'release', '.package-lock.win.sha256')

const dryRun = process.argv.includes('--dry-run')
const allowLocal = process.argv.includes('--allow-local')
const unknownArgs = process.argv.slice(2).filter((arg) => !['--dry-run', '--allow-local'].includes(arg))
if (unknownArgs.length > 0) {
  console.error(`Unknown option: ${unknownArgs.join(', ')}`)
  process.exit(2)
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

function updateCheckout() {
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

function cspHelperReady() {
  return existsSync(path.join(desktop, 'csp-helper', 'target', 'macbox-csp-helper.jar')) &&
    existsSync(path.join(desktop, 'csp-helper', 'target', 'lib'))
}

function buildCspHelper() {
  if (hasJava17()) {
    npmRun(['run', 'build:csp'])
  } else if (cspHelperReady()) {
    console.log('Java 17 not found; reusing the existing csp-helper/target artifacts.')
  } else {
    throw new Error('Java 17 (JAVA_HOME or MACBOX_CSP_JAVA) is required to build csp-helper')
  }
}

function buildApp(stamp) {
  step('Building Windows app')
  buildCspHelper()
  npmRun(['run', 'build'])
  // Build into a fresh output directory so electron-builder never has to delete
  // the running/occupied win-unpacked tree before extracting Electron.
  const outputDir = path.join(desktop, 'release', `win-build-${stamp}`)
  const cli = path.join(desktop, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
  const builder = spawnSync(process.execPath, [
    cli, '--win', '--dir', '--publish', 'never',
    `--config.directories.output=${outputDir}`
  ], { cwd: desktop, stdio: 'inherit' })
  if (builder.status !== 0) throw new Error(`electron-builder --win --dir exited ${builder.status}`)
  const newBuiltDir = path.join(outputDir, 'win-unpacked')
  const asar = path.join(newBuiltDir, 'resources', 'app.asar')
  if (!existsSync(asar) || !existsSync(path.join(newBuiltDir, 'MacBox.exe'))) {
    throw new Error(`${newBuiltDir} was not produced completely.`)
  }
  return { outputDir, newBuiltDir, asarSha: sha256(asar) }
}

async function copyInto(source, destination) {
  const stat = await fs.stat(source)
  if (stat.isDirectory()) {
    await fs.mkdir(destination, { recursive: true })
    for (const entry of await fs.readdir(source)) {
      await copyInto(path.join(source, entry), path.join(destination, entry))
    }
  } else {
    // copyFile overwrites in place without unlinking the destination.
    await fs.copyFile(source, destination)
  }
}

async function syncBuild(newBuiltDir, asarSha) {
  step('Replacing installed build')
  for (const entry of await fs.readdir(newBuiltDir)) {
    await copyInto(path.join(newBuiltDir, entry), path.join(builtDir, entry))
  }
  if (!existsSync(builtAsar) || sha256(builtAsar) !== asarSha) {
    throw new Error(`Installed app.asar does not match the build (${asarSha}).`)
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

async function backupApp(stamp) {
  const backupDir = path.join(backupRoot, stamp)
  await fs.mkdir(backupDir, { recursive: true })
  if (existsSync(builtDir)) {
    await fs.cp(builtDir, path.join(backupDir, 'win-unpacked'), { recursive: true })
  }
  if (existsSync(stateFile)) {
    await fs.copyFile(stateFile, path.join(backupDir, 'desktop-state.json'))
  }
  console.log(`Previous build and state kept in ${backupDir}`)
  return backupDir
}

async function restoreApp(backupDir) {
  const backupResources = path.join(backupDir, 'win-unpacked', 'resources')
  if (existsSync(backupResources)) {
    await copyInto(backupResources, builtResources)
  }
  console.error(`Replacement failed; the previous resources were restored from ${backupDir}.`)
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

async function main() {
  if (process.platform !== 'win32') {
    console.error('This script installs the Windows app only.')
    process.exit(1)
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  updateCheckout()
  await installDependencies()
  if (dryRun) {
    step('Dry run: building without replacing the installed app')
    buildCspHelper()
    npmRun(['run', 'build'])
    console.log(`Dry run: ${builtDir} was left untouched.`)
    return
  }
  const wasRunning = await quitApp()
  const backupDir = await backupApp(stamp)
  let built
  try {
    built = buildApp(stamp)
    await syncBuild(built.newBuiltDir, built.asarSha)
  } catch (error) {
    await restoreApp(backupDir)
    throw error
  }
  try {
    await fs.rm(built.outputDir, { recursive: true, force: true })
  } catch {
    console.log(`Temporary build output kept at ${built.outputDir} (safe to delete manually).`)
  }
  if (!wasRunning) {
    console.log('MacBox was not running, so it was not started.')
  } else {
    await relaunchApp()
  }
  step('Installed')
  console.log(`Build: ${built.asarSha}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
