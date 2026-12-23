// Checks the Python Spider helper that ships as source: every module must be
// present and parse, and no bytecode cache may be left behind. It then
// installs the third-party bundle the helper prefers (lxml, PyQuery,
// BeautifulSoup and their dependencies) under py-helper/vendor/<interpreter
// tag>, from wheels pinned by URL and SHA-256. Nothing in the helper is
// executed here; parsing does not run module code.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const helperRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../py-helper')
const REQUIRED_MODULES = [
  'macbox_py_helper.py',
  'macbox_py/__init__.py',
  'macbox_py/bridge.py',
  'macbox_py/sandbox.py',
  'macbox_py/spider.py',
  'macbox_py/hostapi.py',
  'macbox_py/errors.py'
]
const CHECK_SOURCE = [
  'import ast, sys',
  'for name in sys.argv[1:]:',
  '    with open(name, "rb") as handle:',
  '        ast.parse(handle.read(), filename=name)',
  'print(len(sys.argv) - 1)'
].join('\n')

// The interpreter these wheels are built for: the Python 3.9 that macOS
// ships in /usr/bin. Other interpreters keep using the helper's own shims.
const BUNDLE_TAG = 'cpython-39'
const BUNDLE = [
  {
    name: 'lxml-6.2.1-cp39-cp39-macosx_10_9_universal2.whl',
    url: 'https://files.pythonhosted.org/packages/b3/93/d5e5989a31bea85fc48ba94225ca37d1d82b6425292c303e9112fc7f2d2f/lxml-6.2.1-cp39-cp39-macosx_10_9_universal2.whl',
    sha256: '3e0abc6dc2c70a58b88b96273ffa42fcf99f682c922fd77a122ed9b4d321cab3'
  },
  {
    name: 'pyquery-2.0.1-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/76/f5/5067b48012967ea166b9bd0a015b69e0560e4c6e7c06f28d9bab8f9dd10b/pyquery-2.0.1-py3-none-any.whl',
    sha256: 'aedfa0bd0eb9afc94b3ddbec8f375a6362b32bc9662f46e3e0d866483f4771b0'
  },
  {
    name: 'cssselect-1.3.0-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/ee/58/257350f7db99b4ae12b614a36256d9cc870d71d9e451e79c2dc3b23d7c3c/cssselect-1.3.0-py3-none-any.whl',
    sha256: '56d1bf3e198080cc1667e137bc51de9cadfca259f03c2d4e09037b3e01e30f0d'
  },
  {
    name: 'beautifulsoup4-4.12.3-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/b1/fe/e8c672695b37eecc5cbf43e1d0638d88d66ba3a44c4d321c796f4e59167f/beautifulsoup4-4.12.3-py3-none-any.whl',
    sha256: 'b80878c9f40111313e55da8ba20bdba06d8fa3969fc68304167741bbf9e082ed'
  },
  {
    name: 'soupsieve-2.8.4-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/5e/f5/0c41cb68dcae6b7de4fac4188a3a9589e21fb31df21ea3a2e888db95e6c9/soupsieve-2.8.4-py3-none-any.whl',
    sha256: 'e7e6b0769c8f51ed59acab6e994b00621096cfb1c640a7509295987388fbaf65'
  }
]

async function listFiles(directory, predicate) {
  const entries = await fs.readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (entry.name === 'vendor') continue
    if (entry.isDirectory()) files.push(...await listFiles(path.join(directory, entry.name), predicate))
    else if (predicate(entry.name)) files.push(path.join(directory, entry.name))
  }
  return files
}

function run(python, args) {
  const result = spawnSync(python, args, { encoding: 'utf8', stdio: 'pipe' })
  if (result.error) throw new Error(`Cannot run ${python}: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`${python} ${args[0]} failed (exited ${result.status}): ${(result.stderr || '').trim().slice(-4000)}`)
  }
  return result.stdout.trim()
}

async function download(url, sha256) {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`Download failed: ${url} (HTTP ${response.status})`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== sha256) throw new Error(`SHA-256 mismatch for ${url}: expected ${sha256}, got ${digest}`)
  return bytes
}

async function installBundle(python) {
  if (process.env.MACBOX_PY_SPIDER_VENDOR === 'skip') {
    console.log('Skipping the third-party bundle (MACBOX_PY_SPIDER_VENDOR=skip); the helper will use its own shims')
    return
  }
  const tag = run(python, ['-I', '-S', '-B', '-c', 'import sys; print(sys.implementation.cache_tag)'])
  if (tag !== BUNDLE_TAG) {
    console.log(`No third-party bundle for ${tag}; the helper will use its own shims`)
    return
  }
  const bundleRoot = path.join(helperRoot, 'vendor')
  const directory = path.join(bundleRoot, tag)
  const marker = path.join(directory, '.bundle.json')
  const expected = JSON.stringify({ tag, wheels: BUNDLE.map((wheel) => [wheel.name, wheel.sha256]) })
  if (await fs.readFile(marker, 'utf8').then((text) => text === expected).catch(() => false)) {
    console.log(`Third-party bundle already installed in ${directory}`)
    return
  }
  // A half-extracted bundle must never be used, so build it beside the old
  // one and move it into place only when every wheel is in.
  await fs.mkdir(bundleRoot, { recursive: true })
  const staging = await fs.mkdtemp(path.join(bundleRoot, `.staging-${tag}-`))
  const downloads = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-py-wheels-'))
  try {
    for (const wheel of BUNDLE) {
      const file = path.join(downloads, wheel.name)
      await fs.writeFile(file, await download(wheel.url, wheel.sha256))
      run(python, ['-I', '-S', '-B', '-m', 'zipfile', '-e', file, staging])
      console.log(`Extracted ${wheel.name}`)
    }
    await fs.writeFile(path.join(staging, '.bundle.json'), expected)
    await fs.rm(directory, { recursive: true, force: true })
    await fs.rename(staging, directory)
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true })
    throw error
  } finally {
    await fs.rm(downloads, { recursive: true, force: true })
  }
  console.log(`Installed the third-party bundle in ${directory}`)
}

const python = process.env.MACBOX_PY_SPIDER_PYTHON || (process.platform === 'darwin' ? '/usr/bin/python3' : 'python3')
const sources = (await listFiles(helperRoot, (name) => name.endsWith('.py'))).sort()
const relative = new Set(sources.map((file) => path.relative(helperRoot, file).split(path.sep).join('/')))
for (const name of REQUIRED_MODULES) {
  if (!relative.has(name)) throw new Error(`Missing helper module: ${name}`)
}
if (await listFiles(helperRoot, (name) => name === '__pycache__').then((files) => files.length > 0)) {
  throw new Error('py-helper contains __pycache__ directories; remove them before packaging')
}
const result = spawnSync(python, ['-I', '-B', '-c', CHECK_SOURCE, ...sources], { encoding: 'utf8', stdio: 'pipe' })
if (result.error) throw new Error(`Cannot run ${python}: ${result.error.message}`)
if (result.status !== 0) {
  throw new Error(`Helper syntax check failed (${python} exited ${result.status}): ${(result.stderr || '').trim().slice(-4000)}`)
}
console.log(`Checked ${result.stdout.trim()} Python helper files in ${helperRoot}`)
await installBundle(python)
