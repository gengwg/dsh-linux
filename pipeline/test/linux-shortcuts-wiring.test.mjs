import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '../..')

test('development and upgrade installs apply the Linux shortcut patch before E2E', () => {
  const installer = readFileSync(join(repo, 'scripts/dev-install.sh'), 'utf8')
  const worktreeInstall = installer.indexOf('node scripts/patch-worktree-base.mjs runtime')
  const shortcutInstall = installer.indexOf('node scripts/patch-linux-shortcuts.mjs runtime')
  assert.ok(worktreeInstall >= 0, 'worktree base install anchor is missing')
  assert.ok(shortcutInstall > worktreeInstall, 'development installer must apply the Linux shortcut patch')

  const upgrade = readFileSync(join(repo, 'pipeline/upgrade.mjs'), 'utf8')
  const worktreeUpgrade = upgrade.indexOf("join(work, 'scripts/patch-worktree-base.mjs')")
  const shortcutUpgrade = upgrade.indexOf("join(work, 'scripts/patch-linux-shortcuts.mjs')")
  const e2e = upgrade.indexOf("check('end-to-end: headless")
  assert.ok(worktreeUpgrade >= 0, 'worktree base upgrade anchor is missing')
  assert.ok(shortcutUpgrade > worktreeUpgrade, 'upgrade must apply the Linux shortcut patch after the worktree base patch')
  assert.ok(e2e > shortcutUpgrade, 'upgrade must patch Linux shortcuts before E2E')
})

test('page-keys no longer handles keys owned by the shortcut service', () => {
  const pageKeys = readFileSync(join(repo, 'shell/src/page-keys.js'), 'utf8')
  assert.doesNotMatch(pageKeys, /button\('New session'/)
  assert.match(pageKeys, /only\(event, 'KeyB', false\)/)
  assert.doesNotMatch(pageKeys, /only\(event, 'KeyA', true\)/, 'approval focus lives in the shared client bundle')
  const client = readFileSync(join(repo, 'plugins/src/client.js'), 'utf8')
  assert.match(client, /createApprovalFocusHandler/)
  assert.match(client, /only\(event, 'KeyA', true\)/)
  const readme = readFileSync(join(repo, 'README.md'), 'utf8')
  assert.match(readme, /appear in Settings > Keyboard shortcuts/)
  assert.match(readme, /removed when upstream declares these Linux Web defaults itself/)
})
