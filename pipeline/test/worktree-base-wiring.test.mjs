import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '../..')

test('development and upgrade installs patch the forge worktree base before E2E', () => {
  const installer = readFileSync(join(repo, 'scripts/dev-install.sh'), 'utf8')
  const modelsInstall = installer.indexOf('node scripts/patch-openrouter-models.mjs runtime')
  const worktreeInstall = installer.indexOf('node scripts/patch-worktree-base.mjs runtime')
  assert.ok(modelsInstall >= 0, 'openrouter models install anchor is missing')
  assert.ok(worktreeInstall > modelsInstall, 'development installer must apply the worktree base patch after the openrouter models patch')

  const upgrade = readFileSync(join(repo, 'pipeline/upgrade.mjs'), 'utf8')
  const modelsUpgrade = upgrade.indexOf("join(work, 'scripts/patch-openrouter-models.mjs')")
  const worktreeUpgrade = upgrade.indexOf("join(work, 'scripts/patch-worktree-base.mjs')")
  const e2e = upgrade.indexOf("check('end-to-end: headless")
  assert.ok(modelsUpgrade >= 0, 'openrouter models upgrade anchor is missing')
  assert.ok(worktreeUpgrade > modelsUpgrade, 'upgrade must apply the worktree base patch after the openrouter models patch')
  assert.ok(e2e > worktreeUpgrade, 'upgrade must patch the worktree base before E2E')
})

test('the bundle mounts the worktree base service plugin', () => {
  const bundle = readFileSync(join(repo, 'bundle/cordis.patch.yml'), 'utf8')
  assert.match(bundle, /- id: dsh-linux-worktree-base\n\s+name: dsh-linux-plugins\/worktree-base/)
  const pkg = JSON.parse(readFileSync(join(repo, 'plugins/package.json'), 'utf8'))
  assert.equal(pkg.exports['./worktree-base'], './src/worktree-base.js')
})

test('README documents the per-repository worktree base and its retirement', () => {
  const readme = readFileSync(join(repo, 'README.md'), 'utf8')
  assert.match(readme, /"worktreeBase"/)
  assert.match(readme, /Default worktree base per repository/i)
  assert.match(readme, /remove the plugin, patch, installer call sites and this setting together/i)
})
