import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { e2eSuites } from '../e2e-suites.mjs'

const repo = resolve(import.meta.dirname, '../..')

test('upgrade applies Workspace activity ordering after existing patches and before E2E', () => {
  const upgrade = readFileSync(join(repo, 'pipeline/upgrade.mjs'), 'utf8')
  const titlePatch = upgrade.indexOf("join(work, 'scripts/patch-session-title.mjs')")
  const workspacePatch = upgrade.indexOf("join(work, 'scripts/patch-workspace-activity-order.mjs')")
  const e2e = upgrade.indexOf("check('end-to-end: headless")
  assert.ok(titlePatch >= 0, 'session-title patch anchor is missing')
  assert.ok(workspacePatch > titlePatch, 'Workspace activity patch must follow the existing patches')
  assert.ok(e2e > workspacePatch, 'Workspace activity patch must run before E2E')
})

test('development installer applies Workspace activity ordering after existing patches', () => {
  const installer = readFileSync(join(repo, 'scripts/dev-install.sh'), 'utf8')
  const titlePatch = installer.indexOf('node scripts/patch-session-title.mjs runtime')
  const workspacePatch = installer.indexOf('node scripts/patch-workspace-activity-order.mjs runtime')
  assert.ok(titlePatch >= 0, 'session-title patch anchor is missing')
  assert.ok(workspacePatch > titlePatch, 'Workspace activity patch must follow the existing patches')
})

test('README tracks the upstream replacement path', () => {
  const readme = readFileSync(join(repo, 'README.md'), 'utf8')
  assert.ok(readme.includes('Last updated'), 'README must name the existing ordering mode')
  assert.ok(readme.includes('discussions/15783'), 'README must link the upstream request')
  assert.match(readme, /remove the Workspace activity patch/i, 'README must state the removal rule')
})

test('direct builds refresh the patched runtime first', () => {
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
  assert.equal(pkg.scripts.prebuild, 'scripts/dev-install.sh')
})

test('upgrade desktop checks include Workspace ordering E2E', () => {
  const upgrade = readFileSync(join(repo, 'pipeline/upgrade.mjs'), 'utf8')
  assert.match(upgrade, /check\('end-to-end: desktop app[^\n]*e2e\(suites\.app\)\)/)
  assert.ok(e2eSuites(repo).app.includes('test/e2e/workspace-order.test.mjs'))
})
