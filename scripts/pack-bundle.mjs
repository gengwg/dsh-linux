#!/usr/bin/env node
// Pack the bundle and our plugins as one file that `dsh plugin add` installs
// into any dsh, such as the official desktop app:
//   scripts/pack-bundle.mjs [output folder]
//   dsh plugin --profile desktop add file:<the printed path>
// In the repo the bundle points at its siblings by path; here they travel inside
// it. Run scripts/dev-install.sh first, which generates the presets.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '..')
const out = resolve(process.argv[2] ?? join(repo, 'dist'))
const read = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
const stage = mkdtempSync(join(tmpdir(), 'dsh-linux-pack-'))

/** Copy what the package publishes, and nothing else. */
function copy(from, to) {
  mkdirSync(to, { recursive: true })
  for (const file of ['package.json', ...read(from).files]) {
    if (!existsSync(join(from, file))) throw new Error(`${join(from, file)} is missing`)
    cpSync(join(from, file), join(to, file), { recursive: true })
  }
}

try {
  const manifest = read(join(repo, 'bundle'))
  const dsh = read(join(repo, 'runtime')).dependencies['@deepseek-ai/dsh']
  copy(join(repo, 'bundle'), stage)
  cpSync(join(repo, 'LICENSE'), join(stage, 'LICENSE'))
  const dependencies = { ...manifest.dependencies }
  const bundleDependencies = []
  for (const [name, source] of Object.entries(manifest.dependencies).filter(([, source]) => source.startsWith('file:'))) {
    const from = resolve(repo, 'bundle', source.slice('file:'.length))
    copy(from, join(stage, 'node_modules', name))
    const inner = read(from)
    dependencies[name] = inner.version
    for (const [dep, version] of Object.entries(inner.dependencies ?? {})) {
      if ((dependencies[dep] ?? version) !== version) throw new Error(`${name} needs ${dep} ${version}, but ${dependencies[dep]} is already in the pack`)
      dependencies[dep] = version
    }
    bundleDependencies.push(name)
  }
  // The presets are generated from this dsh, so a later minor release needs a new pack.
  const [major, minor] = dsh.split('.').map(Number)
  const engines = { dsh: `>=${dsh} <${major}.${minor + 1}.0-0` }
  writeFileSync(join(stage, 'package.json'), JSON.stringify({ ...manifest, scripts: undefined, engines, dependencies, bundleDependencies }, null, 2))
  mkdirSync(out, { recursive: true })
  const file = execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', out, stage], { encoding: 'utf8' }).trim()
  console.log(join(out, file))
} finally { rmSync(stage, { recursive: true, force: true }) }
