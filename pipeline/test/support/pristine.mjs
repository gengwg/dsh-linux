// Published copies of the pinned upstream packages, for tests that patch them.
// Undoing our own edits in the installed runtime breaks each time a later patch
// touches the same file.
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const repo = resolve(import.meta.dirname, '../../..')
const PINNED_DSH = JSON.parse(readFileSync(join(repo, 'runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']
const unpacked = new Map()
let root

const removeRoot = () => { if (root !== undefined) rmSync(root, { recursive: true, force: true }) }
process.on('exit', removeRoot)
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    removeRoot()
    process.kill(process.pid, signal)
  })
}

/** Directory of the published `@deepseek-ai/<name>` at the pinned version, downloaded once per test process. */
export function pristinePackage(name) {
  if (unpacked.has(name)) return unpacked.get(name)
  if (root === undefined) {
    mkdirSync(join(repo, '.superpowers/sdd'), { recursive: true })
    root = mkdtempSync(join(repo, '.superpowers/sdd/pristine-'))
  }
  const target = join(root, name)
  mkdirSync(target)
  const pack = spawnSync('npm', ['pack', `@deepseek-ai/${name}@${PINNED_DSH}`, '--pack-destination', target], { encoding: 'utf8' })
  assert.equal(pack.status, 0, `pristine pack ${name}: ${pack.stderr}`)
  const extract = spawnSync('tar', ['-xzf', join(target, pack.stdout.trim().split('\n').at(-1)), '-C', target], { encoding: 'utf8' })
  assert.equal(extract.status, 0, extract.stderr)
  unpacked.set(name, join(target, 'package'))
  return unpacked.get(name)
}

/** Copy a published package into a staged runtime. */
export function stagePristine(runtime, name) {
  cpSync(pristinePackage(name), join(runtime, 'node_modules/@deepseek-ai', name), { recursive: true })
}
