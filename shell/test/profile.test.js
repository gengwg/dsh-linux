import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureProfile, BUNDLES, DEFAULT_BUNDLES, UPGRADE_BUNDLES } from '../src/profile.js'

// On for new profiles only: an existing profile never had them offered.
const NEW_PROFILE_ONLY = [
  '@deepseek-ai/dsh-experimental-session-titles-bundle',
  '@deepseek-ai/dsh-experimental-session-search',
]

test('creates the profile, then repairs only the bundle list and keeps the user layer', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-'))
  const env = { HOME: home }
  try {
    assert.equal(ensureProfile(env).action, 'created')
    const dir = join(home, '.dsh/profiles/linux')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dsh.profile.bundles, [...BUNDLES, ...DEFAULT_BUNDLES])
    for (const b of NEW_PROFILE_ONLY) assert.ok(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dsh.profile.bundles.includes(b), b)
    writeFileSync(join(dir, 'cordis.patch.yml'), '- id: mine\n  disabled: true\n')
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    pkg.dsh.profile.bundles = ['my-extra-bundle', '@deepseek-ai/dsh-base']
    pkg.dependencies = { 'my-extra-bundle': '1.0.0' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
    assert.equal(ensureProfile(env).action, 'repaired')
    const after = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual(after.dsh.profile.bundles, [...BUNDLES, 'my-extra-bundle'])
    assert.deepEqual(after.dependencies, { 'my-extra-bundle': '1.0.0' })
    assert.equal(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8'), '- id: mine\n  disabled: true\n')
    assert.equal(ensureProfile(env).action, 'unchanged')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('default bundles are added once; turning one off on the Plugins page sticks', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-'))
  const env = { HOME: home }
  const pkgPath = join(home, '.dsh/profiles/linux/package.json')
  const read = () => JSON.parse(readFileSync(pkgPath, 'utf8'))
  try {
    ensureProfile(env)
    assert.deepEqual(read().dsh.profile.bundles, [...BUNDLES, ...DEFAULT_BUNDLES])
    // The Plugins page disables a bundle by dropping it from the list.
    const pkg = read()
    pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => !DEFAULT_BUNDLES.includes(b))
    writeFileSync(pkgPath, JSON.stringify(pkg))
    assert.equal(ensureProfile(env).action, 'unchanged')
    assert.deepEqual(read().dsh.profile.bundles, BUNDLES)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('the plugin-market bundle is offered as a default once and disabling it sticks', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-'))
  const env = { HOME: home }
  const dir = join(home, '.dsh/profiles/linux')
  const pkgPath = join(dir, 'package.json')
  const read = () => JSON.parse(readFileSync(pkgPath, 'utf8'))
  try {
    ensureProfile(env)
    assert.ok(DEFAULT_BUNDLES.includes('@deepseek-ai/dsh-experimental-plugin-market-bundle'))
    assert.ok(read().dsh.profile.bundles.includes('@deepseek-ai/dsh-experimental-plugin-market-bundle'))
    // Disabling Discover drops the bundle from the list; a later start keeps it off.
    const pkg = read()
    pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => b !== '@deepseek-ai/dsh-experimental-plugin-market-bundle')
    writeFileSync(pkgPath, JSON.stringify(pkg))
    assert.equal(ensureProfile(env).action, 'unchanged')
    assert.ok(!read().dsh.profile.bundles.includes('@deepseek-ai/dsh-experimental-plugin-market-bundle'))
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('an existing profile gets upgrade bundles only, so a prior opt-out stays off', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-'))
  const env = { HOME: home }
  const dir = join(home, '.dsh/profiles/linux')
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dsh-profile-linux', private: true, dependencies: {}, dsh: { profile: { bundles: [...BUNDLES, 'my-extra-bundle'] } } }))
    assert.equal(ensureProfile(env).action, 'repaired')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dsh.profile.bundles, [...BUNDLES, 'my-extra-bundle', ...UPGRADE_BUNDLES])
    for (const b of NEW_PROFILE_ONLY) assert.ok(!JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dsh.profile.bundles.includes(b), b)
    assert.equal(ensureProfile(env).action, 'unchanged')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('a profile file that is a broken symlink fails with the link target named', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-'))
  const env = { HOME: home }
  try {
    ensureProfile(env)
    const link = join(home, '.dsh/profiles/linux/cordis.patch.yml')
    const target = join(home, 'dotfiles/missing/cordis.patch.yml')
    rmSync(link)
    symlinkSync(target, link)
    assert.throws(() => ensureProfile(env), (e) => e.message.includes(link) && e.message.includes(target))
  } finally { rmSync(home, { recursive: true, force: true }) }
})
