import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { e2eSuites } from '../e2e-suites.mjs'

const repo = resolve(import.meta.dirname, '../..')

test('development and upgrade installs apply folded Workspace pending indicators after Session moves and before E2E', () => {
  const installer = readFileSync(join(repo, 'scripts/dev-install.sh'), 'utf8')
  const upgrade = readFileSync(join(repo, 'pipeline/upgrade.mjs'), 'utf8')
  const upgradeE2e = upgrade.indexOf("check('end-to-end: headless")
  assert.ok(upgradeE2e >= 0, 'upgrade: end-to-end anchor missing')
  for (const [name, text, e2e] of [
    ['development', installer, undefined],
    ['upgrade', upgrade, upgradeE2e],
  ]) {
    const move = text.indexOf('patch-session-workspace-move.mjs')
    const folded = text.indexOf('patch-workspace-folded-pending.mjs')
    const failover = text.indexOf('patch-model-failover.mjs')
    assert.ok(move >= 0 && folded > move, `${name}: folded pending patch must follow Session moves`)
    assert.ok(failover < 0 || folded < failover, `${name}: folded pending patch must precede model failover`)
    if (e2e !== undefined) assert.ok(folded < e2e, `${name}: folded pending patch must run before E2E`)
  }
})

test('README and desktop suite cover folded Workspace pending indicators', () => {
  const readme = readFileSync(join(repo, 'README.md'), 'utf8')
  assert.match(readme, /Folded Workspaces show pending work/i)
  assert.match(readme, /remove the folded Workspace pending patch/i)
  assert.ok(e2eSuites(repo).app.includes('test/e2e/workspace-folded-pending.test.mjs'))
})
