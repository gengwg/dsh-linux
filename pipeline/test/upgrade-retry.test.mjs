import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const repo = resolve(import.meta.dirname, '../..')
const pinned = JSON.parse(readFileSync(join(repo, 'runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']

function stage(t, installerStatus) {
  const tree = mkdtempSync(join(tmpdir(), 'dsh-upgrade-retry-'))
  t.after(() => { rmSync(tree, { recursive: true, force: true }) })
  mkdirSync(join(tree, 'runtime'), { recursive: true })
  mkdirSync(join(tree, 'scripts'), { recursive: true })
  mkdirSync(join(tree, 'pipeline'), { recursive: true })
  writeFileSync(join(tree, 'runtime/package.json'), JSON.stringify({ dependencies: { '@deepseek-ai/dsh': pinned } }))
  for (const file of readdirSync(join(repo, 'pipeline')).filter((f) => f.endsWith('.mjs'))) {
    writeFileSync(join(tree, `pipeline/${file}`), readFileSync(join(repo, `pipeline/${file}`), 'utf8'))
  }
  writeFileSync(join(tree, 'scripts/dev-install.sh'), `#!/bin/sh\nprintf 'runtime synchronization failed\\n' >&2\nexit ${installerStatus}\n`)
  return tree
}

test('same-pin retry verifies the checkout runtime before reporting up to date', (t) => {
  const tree = stage(t, 1)
  const result = spawnSync(process.execPath, [join(tree, 'pipeline/upgrade.mjs'), '--candidate', pinned, '--only-compat'], {
    env: { ...process.env, XDG_STATE_HOME: join(tree, 'state') }, encoding: 'utf8', timeout: 900_000,
  })
  assert.equal(result.status, 1)
  assert.match(result.stdout + result.stderr, /runtime synchronization failed/)
  assert.doesNotMatch(result.stdout + result.stderr, /up to date/)
})
