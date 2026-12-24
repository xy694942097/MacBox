import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const helperRoot = path.join(desktop, 'csp-helper')
const target = path.join(helperRoot, 'target')
const cache = process.env.MACBOX_CSP_BUILD_CACHE || path.join(os.tmpdir(), 'macbox-csp-helper-cache-v1')
const artifacts = {
  asm: {
    file: 'asm-9.8.jar', size: 126113,
    sha256: '876eab6a83daecad5ca67eb9fcabb063c97b5aeb8cf1fca7a989ecde17522051',
    url: 'https://repo1.maven.org/maven2/org/ow2/asm/asm/9.8/asm-9.8.jar'
  },
  gson: {
    file: 'gson-2.11.0.jar', size: 298435,
    sha256: '57928d6e5a6edeb2abd3770a8f95ba44dce45f3b23b7a9dc2b309c581552a78b',
    url: 'https://repo1.maven.org/maven2/com/google/code/gson/gson/2.11.0/gson-2.11.0.jar'
  },
  json: {
    file: 'json-20240303.jar', size: 78332,
    sha256: '3cf6cd6892e32e2b4c1c39e0f52f5248a2f5b37646fdfbb79a66b46b618414ed',
    url: 'https://repo1.maven.org/maven2/org/json/json/20240303/json-20240303.jar'
  },
  jsoup: {
    file: 'jsoup-1.18.3.jar', size: 459202,
    sha256: '5be1ccd3228ae5fd6eed1bd6d827bac2bc65b91c20e9957d16ea65f739f15302',
    url: 'https://repo1.maven.org/maven2/org/jsoup/jsoup/1.18.3/jsoup-1.18.3.jar'
  },
  r8: {
    file: 'r8-9.6.3.jar', size: 21410657,
    sha256: '1b6a1ae2e088c7821256c71e1e5df7b0d0b1e4ed397bede779bfe116754895ac',
    url: 'https://dl.google.com/dl/android/maven2/com/android/tools/r8/9.6.3/r8-9.6.3.jar'
  },
  dex2jar: {
    file: 'dex-tools-2.4.39.zip', size: 2895785,
    sha256: 'e969c5b5bd035265fcfb3841e189f4e98ba7289ad37b4078aec0b25d3b84908a',
    url: 'https://github.com/ThexXTURBOXx/dex2jar/releases/download/2.4.39/dex-tools-2.4.39.zip'
  }
}

function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, { encoding: 'utf8', stdio: 'pipe', ...options })
  if (result.status !== 0) {
    throw new Error(`${executable} exited ${result.status}: ${(result.stderr || result.stdout || '').trim().slice(-4000)}`)
  }
  return result.stdout.trim()
}

async function verify(file, artifact) {
  const bytes = await fs.readFile(file)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (bytes.length !== artifact.size || digest !== artifact.sha256) {
    throw new Error(`Dependency verification failed: ${artifact.file}`)
  }
  return bytes
}

async function materialize(artifact) {
  const destination = path.join(cache, artifact.file)
  try {
    await verify(destination, artifact)
    return destination
  } catch (error) {
    if (error?.code !== 'ENOENT') await fs.rm(destination, { force: true })
  }
  const response = await fetch(artifact.url, { signal: AbortSignal.timeout(90_000), redirect: 'follow' })
  if (!response.ok) throw new Error(`Dependency download failed (${response.status}): ${artifact.url}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length !== artifact.size || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) {
    throw new Error(`Downloaded dependency verification failed: ${artifact.file}`)
  }
  const temporary = `${destination}.${process.pid}.tmp`
  await fs.writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' })
  await fs.rename(temporary, destination)
  return destination
}

async function javaHome() {
  if (process.env.MACBOX_CSP_JAVA_HOME) return process.env.MACBOX_CSP_JAVA_HOME
  if (process.platform === 'darwin') return run('/usr/libexec/java_home', ['-v', '17'])
  if (!process.env.JAVA_HOME) throw new Error('Set MACBOX_CSP_JAVA_HOME to a Java 17 JDK')
  return process.env.JAVA_HOME
}

await fs.mkdir(cache, { recursive: true })
const files = Object.fromEntries(await Promise.all(Object.entries(artifacts).map(async ([key, artifact]) => [key, await materialize(artifact)])))
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'macbox-csp-build-'))
try {
  const extracted = path.join(work, 'dex2jar')
  await fs.mkdir(extracted)
  if (process.platform === 'win32') run('tar', ['-xf', files.dex2jar, '-C', extracted])
  else run('unzip', ['-q', files.dex2jar, '-d', extracted])
  const converterRoot = path.join(extracted, 'dex-tools-2.4.39')
  const lib = path.join(target, 'lib')
  await fs.rm(target, { recursive: true, force: true })
  await fs.mkdir(lib, { recursive: true })
  await fs.copyFile(path.join(helperRoot, 'NOTICE.md'), path.join(target, 'NOTICE.md'))
  const converterLibs = (await fs.readdir(path.join(converterRoot, 'lib'))).filter((name) => name.endsWith('.jar')).sort()
  for (const name of converterLibs) await fs.copyFile(path.join(converterRoot, 'lib', name), path.join(lib, name))
  for (const key of ['asm', 'gson', 'json', 'jsoup']) await fs.copyFile(files[key], path.join(lib, artifacts[key].file))
  await fs.copyFile(path.join(converterRoot, 'lib', 'open-source-license.txt'), path.join(lib, 'dex2jar-open-source-license.txt'))

  const java = await javaHome()
  const javac = path.join(java, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac')
  const javaExe = path.join(java, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
  const jar = path.join(java, 'bin', process.platform === 'win32' ? 'jar.exe' : 'jar')
  const version = run(javaExe, ['-version'])
  const classes = path.join(work, 'helper-classes')
  await fs.mkdir(classes)
  const sourceRoot = path.join(helperRoot, 'src/main/java')
  const sources = (await fs.readdir(sourceRoot, { recursive: true })).filter((name) => name.endsWith('.java')).map((name) => path.join(sourceRoot, name))
  run(javac, ['--release', '17', '-encoding', 'UTF-8', '-cp', path.join(lib, '*'), '-d', classes, ...sources])
  const helperJar = path.join(target, 'macbox-csp-helper.jar')
  const manifest = path.join(work, 'MANIFEST.MF')
  const classPath = (await fs.readdir(lib)).filter((name) => name.endsWith('.jar')).sort().map((name) => `lib/${name}`).join(' ')
  const manifestLine = (name, value) => {
    let remaining = `${name}: ${value}`
    const lines = []
    while (remaining.length > 70) {
      lines.push(remaining.slice(0, 70))
      remaining = ` ${remaining.slice(70)}`
    }
    lines.push(remaining)
    return lines.join('\r\n')
  }
  await fs.writeFile(manifest, `Manifest-Version: 1.0\r\n${manifestLine('Main-Class', 'com.macbox.csp.HelperMain')}\r\n${manifestLine('Class-Path', classPath)}\r\n\r\n`)
  run(jar, ['--create', '--file', helperJar, '--manifest', manifest, '-C', classes, '.'])

  const gsonPatchClasses = path.join(work, 'gson-patch-classes')
  await fs.mkdir(gsonPatchClasses)
  run(javac, ['--release', '17', '-encoding', 'UTF-8', '-cp', files.asm, '-d', gsonPatchClasses, path.join(helperRoot, 'src/build/PatchGson.java')])
  run(javaExe, ['-cp', `${gsonPatchClasses}${path.delimiter}${files.asm}`, 'PatchGson', path.join(lib, artifacts.gson.file)])

  const fixtureClasses = path.join(work, 'fixture-classes')
  await fs.mkdir(fixtureClasses)
  const fixtureSource = path.join(helperRoot, 'src/test/fixture/com/github/catvod/spider/Fixture.java')
  const fixtureInitSource = path.join(helperRoot, 'src/test/fixture/com/github/catvod/spider/Init.java')
  run(javac, ['--release', '8', '-encoding', 'UTF-8', '-cp', `${helperJar}${path.delimiter}${path.join(lib, '*')}`, '-d', fixtureClasses, fixtureSource, fixtureInitSource])
  const fixtureInput = path.join(work, 'fixture-classes.jar')
  run(jar, ['--create', '--file', fixtureInput, '-C', fixtureClasses, '.'])
  const dexOutput = path.join(work, 'dex-output')
  await fs.mkdir(dexOutput)
  run(javaExe, ['-cp', files.r8, 'com.android.tools.r8.D8', '--release', '--min-api', '24', '--lib', java, '--classpath', helperJar, '--output', dexOutput, fixtureInput])
  const dex = await fs.readFile(path.join(dexOutput, 'classes.dex'))
  const dexVersion = dex.subarray(4, 7).toString('ascii')
  if (dex.subarray(0, 4).toString('ascii') !== 'dex\n' || Number(dexVersion) > 38) {
    throw new Error(`Fixture requires DEX 035-038, got ${dexVersion}`)
  }
  const fixtureJar = path.join(target, 'csp-fixture.jar')
  run(jar, ['--create', '--file', fixtureJar, '-C', dexOutput, 'classes.dex'])
  run(javaExe, ['-cp', path.join(lib, '*'), path.join(helperRoot, 'src/test/OversizedFixture.java'),
    path.join(target, 'csp-oversized-fixture.jar')])
  console.log(`Built ${helperJar}`)
  console.log(`Built ${fixtureJar} (DEX ${dexVersion})`)
} finally {
  await fs.rm(work, { recursive: true, force: true })
}
