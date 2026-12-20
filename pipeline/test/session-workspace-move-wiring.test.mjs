import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { e2eSuites } from '../e2e-suites.mjs'

const repo = resolve(import.meta.dirname, '../..')

test('development and upgrade installs apply Session moves after Workspace ordering and before later patches and E2E', () => {
  const installer = readFileSync(join(repo, 'scripts/dev-install.sh'), 'utf8')
  const upgrade = readFileSync(join(repo, 'pipeline/upgrade.mjs'), 'utf8')
  const upgradeE2e = upgrade.indexOf("check('end-to-end: headless")
  assert.ok(upgradeE2e >= 0, 'upgrade: end-to-end anchor missing')
  for (const [name, text, e2e] of [
    ['development', installer, undefined],
    ['upgrade', upgrade, upgradeE2e],
  ]) {
    const activity = text.indexOf('patch-workspace-activity-order.mjs')
    const move = text.indexOf('patch-session-workspace-move.mjs')
    const failover = text.indexOf('patch-model-failover.mjs')
    assert.ok(activity >= 0, `${name}: Workspace activity anchor missing`)
    assert.ok(move > activity, `${name}: Session move patch must follow Workspace activity ordering`)
    assert.ok(failover < 0 || move < failover, `${name}: Session move patch must precede model failover`)
    if (e2e !== undefined) assert.ok(move < e2e, `${name}: Session move patch must run before E2E`)
  }
})

test('README and desktop suite include real Session moves', () => {
  const readme = readFileSync(join(repo, 'README.md'), 'utf8')
  assert.match(readme, /drag an inactive Session onto another Workspace/i)
  assert.match(readme, /future working directory/i)
  assert.match(readme, /remove the Session move patch/i)
  assert.ok(e2eSuites(repo).app.includes('test/e2e/session-workspace-move.test.mjs'))
})
