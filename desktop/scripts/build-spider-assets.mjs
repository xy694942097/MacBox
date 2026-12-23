// Reproducible browser/QuickJS bundles from pinned npm packages, not copied from another app.
import { build } from 'vite'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const assetRoot = path.join(desktopRoot, 'src/main/spiderAssets')
const generatedDir = path.join(assetRoot, 'generated')

const assets = [
  {
    name: 'cheerio', packageName: 'cheerio', entry: 'cheerio-entry.mjs', output: 'cheerio.min.js',
    license: 'LICENSE.cheerio.txt', notices: 'THIRD-PARTY-NOTICES.cheerio.txt',
    // drpy2 rules call JSONPath and Jinja template helpers through the cheerio module.
    withPackages: ['jsonpath-plus', 'nunjucks']
  },
  { name: 'crypto-js', packageName: 'crypto-js', entry: 'crypto-entry.mjs', output: 'crypto-js.js', license: 'LICENSE.crypto-js.txt', notices: 'THIRD-PARTY-NOTICES.crypto-js.txt' }
]
const allowedLicenses = new Set(['MIT', 'BSD-2-Clause', 'ISC'])
const desktopPackage = JSON.parse(await fs.readFile(path.join(desktopRoot, 'package.json'), 'utf8'))

async function resolvePackageDir(name, fromDir) {
  let current = fromDir
  while (current.startsWith(desktopRoot)) {
    const candidate = path.join(current, 'node_modules', name)
    try {
      await fs.access(path.join(candidate, 'package.json'))
      return candidate
    } catch {}
    if (current === desktopRoot) break
    current = path.dirname(current)
  }
  throw new Error(`Cannot resolve ${name} from ${fromDir}`)
}

async function bundledPackages(packageName, withPackages = []) {
  const packages = new Map()
  async function visit(packageDir) {
    const packageJson = JSON.parse(await fs.readFile(path.join(packageDir, 'package.json'), 'utf8'))
    const id = `${packageJson.name}@${packageJson.version}`
    if (packages.has(id)) return
    if (!allowedLicenses.has(packageJson.license)) {
      throw new Error(`${id} has unapproved bundled license: ${packageJson.license}`)
    }
    const entries = await fs.readdir(packageDir)
    const licenseName = entries.find((name) => /^licen[sc]e(?:\.|$)/i.test(name))
    let notice
    if (licenseName) {
      notice = await fs.readFile(path.join(packageDir, licenseName), 'utf8')
    } else if (packageJson.license === 'ISC' && packageJson.author) {
      const author = typeof packageJson.author === 'string' ? packageJson.author : packageJson.author.name
      notice = `The npm package declares ISC and names its author in package.json; it does not include a separate license file.\n\nCopyright (c) ${author}\n\nPermission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`
    } else {
      throw new Error(`${id} has no license notice`)
    }
    packages.set(id, {
      name: packageJson.name,
      version: packageJson.version,
      license: packageJson.license,
      notice
    })
    for (const dependency of Object.keys(packageJson.dependencies ?? {})) {
      await visit(await resolvePackageDir(dependency, packageDir))
    }
  }
  await visit(await resolvePackageDir(packageName, desktopRoot))
  for (const extra of withPackages) await visit(await resolvePackageDir(extra, desktopRoot))
  return [...packages.values()].sort((left, right) => left.name.localeCompare(right.name))
}

await fs.mkdir(generatedDir, { recursive: true })
const manifest = { schemaVersion: 1, target: 'QuickJS ES2020', assets: {} }
for (const asset of assets) {
  await build({
    configFile: false,
    root: desktopRoot,
    logLevel: 'error',
    build: {
      target: 'es2020',
      minify: true,
      emptyOutDir: false,
      outDir: generatedDir,
      lib: {
        entry: path.join(assetRoot, asset.entry),
        name: `MacBox${asset.name}`,
        formats: ['es'],
        fileName: () => asset.output
      },
      rollupOptions: { output: { exports: 'named' } }
    }
  })
  const packageRoot = path.join(desktopRoot, 'node_modules', asset.packageName)
  const packageJson = JSON.parse(await fs.readFile(path.join(packageRoot, 'package.json'), 'utf8'))
  if (desktopPackage.devDependencies[asset.packageName] !== packageJson.version) {
    throw new Error(`${asset.packageName} must be pinned exactly in devDependencies`)
  }
  const packages = await bundledPackages(asset.packageName, asset.withPackages ?? [])
  const rootLicense = packages.find((item) => item.name === asset.packageName)
  await fs.writeFile(path.join(assetRoot, asset.license), rootLicense.notice)
  const notices = packages.map((item) => [
    `${item.name}@${item.version} — ${item.license}`,
    '='.repeat(80),
    item.notice.trimEnd()
  ].join('\n')).join('\n\n')
  await fs.writeFile(path.join(assetRoot, asset.notices), `${notices}\n`)
  const outputFile = path.join(generatedDir, asset.output)
  const source = await fs.readFile(outputFile)
  manifest.assets[asset.name] = {
    package: asset.packageName,
    version: packageJson.version,
    license: packageJson.license,
    source: `npm:${asset.packageName}@${packageJson.version}`,
    file: `generated/${asset.output}`,
    licenseFile: asset.license,
    noticesFile: asset.notices,
    bundledPackages: packages.map(({ name, version, license }) => ({ name, version, license })),
    sha256: createHash('sha256').update(source).digest('hex')
  }
}
await fs.writeFile(path.join(assetRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Built ${assets.length} pinned, license-checked QuickJS assets`)
