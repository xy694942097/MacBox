// Checks the Python Spider helper that ships as source: every module must be
// present and parse, and no bytecode cache may be left behind. Nothing in the
// helper is executed here; parsing does not run module code.
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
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

async function listFiles(directory, predicate) {
  const entries = await fs.readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await listFiles(full, predicate))
    else if (predicate(entry.name)) files.push(full)
  }
  return files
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
