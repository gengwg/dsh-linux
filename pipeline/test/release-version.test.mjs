import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { assertTagTarget, assertVersion, assertVersionAvailable, nextVersion, previousTag, renderNotes, setVersion } from '../../scripts/release-version.mjs'

const repo = resolve(import.meta.dirname, '../..')
const script = join(repo, 'scripts/release-version.mjs')

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-release-version-'))
  const files = {
    'shell/package.json': { name: 'dsh-linux', version: '0.3.0-beta.8' },
    'shell/package-lock.json': { name: 'dsh-linux', version: '0.3.0-beta.8', packages: { '': { version: '0.3.0-beta.8' } } },
    'bundle/package.json': { name: 'dsh-linux-bundle', version: '0.3.0-beta.8' },
    'plugins/package.json': { name: 'dsh-linux-plugins', version: '0.3.0-beta.8' },
  }
  for (const [path, value] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), `${JSON.stringify(value, null, 2)}\n`)
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('nextVersion increments beta, RC and stable patch versions', () => {
  assert.equal(nextVersion('0.3.0-beta.8'), '0.3.0-beta.9')
  assert.equal(nextVersion('0.3.0-rc.1'), '0.3.0-rc.2')
  assert.equal(nextVersion('0.3.0'), '0.3.1')
  for (const version of ['v0.3.0', '1.2', '0.3.0-alpha.1', '']) assert.throws(() => nextVersion(version), /invalid version/)
})

test('setVersion accepts an RC across every manifest', () => {
  const f = fixture()
  try {
    setVersion(f.root, '0.4.0-rc.1')
    assertVersion(f.root, '0.4.0-rc.1')
    const lock = JSON.parse(readFileSync(join(f.root, 'shell/package-lock.json'), 'utf8'))
    assert.equal(lock.version, '0.4.0-rc.1')
    assert.equal(lock.packages[''].version, '0.4.0-rc.1')
  } finally { f.cleanup() }
})

test('setVersion synchronizes all manifests and assertVersion rejects a mismatch', () => {
  const f = fixture()
  try {
    setVersion(f.root, '0.4.0-beta.2')
    assertVersion(f.root, '0.4.0-beta.2')
    const lock = JSON.parse(readFileSync(join(f.root, 'shell/package-lock.json'), 'utf8'))
    assert.equal(lock.version, '0.4.0-beta.2')
    assert.equal(lock.packages[''].version, '0.4.0-beta.2')
    assert.ok(readFileSync(join(f.root, 'plugins/package.json'), 'utf8').endsWith('\n'))
    const bundle = JSON.parse(readFileSync(join(f.root, 'bundle/package.json'), 'utf8'))
    bundle.version = '0.4.0-beta.1'
    writeFileSync(join(f.root, 'bundle/package.json'), `${JSON.stringify(bundle, null, 2)}\n`)
    assert.throws(() => assertVersion(f.root, '0.4.0-beta.2'), /bundle\/package.json/)
    assert.throws(() => setVersion(f.root, 'not-a-version'), /invalid version/)
  } finally { f.cleanup() }
})

test('renderNotes includes installation, previous tag, and changes', () => {
  const notes = renderNotes({ version: '0.4.0-beta.2', previousTag: 'v0.4.0-beta.1', subjects: ['Fix links (#22)', 'Add Cursor (#19)'] })
  assert.match(notes, /Prerelease of DSH for Linux/)
  assert.match(notes, /gh release download v0\.4\.0-beta\.2/)
  assert.match(notes, /gh release download v0\.4\.0-beta\.2[^\n]*--clobber/)
  assert.match(notes, /## Changes since v0\.4\.0-beta\.1/)
  assert.match(notes, /- Fix links \(#22\)\n- Add Cursor \(#19\)/)
  assert.match(notes, /dsh-linux_0\.4\.0-beta\.2_amd64\.deb/)
  const rc = renderNotes({ version: '0.4.0-rc.1', previousTag: 'v0.4.0-beta.2', subjects: ['Upgrade dsh'] })
  assert.match(rc, /Prerelease of DSH for Linux/)
  assert.match(rc, /gh release download v0\.4\.0-rc\.1/)
})

test('CLI computes the next version and accepts the current manifests', () => {
  const current = JSON.parse(readFileSync(join(repo, 'shell/package.json'), 'utf8')).version
  assert.equal(execFileSync(process.execPath, [script, 'next'], { cwd: repo, encoding: 'utf8' }).trim(), nextVersion(current))
  execFileSync(process.execPath, [script, 'check', current], { cwd: repo, stdio: 'pipe' })
})

test('previousTag excludes the tag being built and falls back to HEAD for an untagged release', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-release-tags-'))
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, stdio: 'ignore' })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(root, 'file'), 'one')
    git('add', '.'); git('commit', '-q', '-m', 'one'); git('tag', 'v0.1.0')
    writeFileSync(join(root, 'file'), 'two')
    git('add', '.'); git('commit', '-q', '-m', 'two'); git('tag', 'v0.2.0')
    assert.equal(previousTag(root, '0.2.0'), 'v0.1.0')
    assert.equal(previousTag(root, '0.3.0'), 'v0.2.0')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the first tag has no same-version previous release', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-release-first-tag-'))
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, stdio: 'ignore' })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(root, 'file'), 'one')
    git('add', '.'); git('commit', '-q', '-m', 'one'); git('tag', 'v0.1.0')
    assert.equal(previousTag(root, '0.1.0'), 'the previous release')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('duplicate versions are rejected and an existing tag must match the release commit', () => {
  const remote = mkdtempSync(join(tmpdir(), 'dsh-release-remote-'))
  const root = mkdtempSync(join(tmpdir(), 'dsh-release-local-'))
  try {
    execFileSync('git', ['init', '-q', '--bare', remote], { stdio: 'ignore' })
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, stdio: 'ignore' })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(root, 'file'), 'one')
    git('add', '.'); git('commit', '-q', '-m', 'one')
    git('remote', 'add', 'origin', remote)
    git('push', '-q', '-u', 'origin', 'main')
    git('tag', 'v0.1.0'); git('push', '-q', 'origin', 'v0.1.0')
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    assertTagTarget(root, '0.1.0', sha)
    assert.throws(() => assertTagTarget(root, '0.1.0', '0'.repeat(40)), /does not match/)
    assert.throws(() => assertVersionAvailable(root, '0.1.0'), /already exists/)
    git('tag', '-a', 'v0.2.0', '-m', 'release'); git('push', '-q', 'origin', 'v0.2.0')
    assertTagTarget(root, '0.2.0', sha)
    assertVersionAvailable(root, '0.3.0')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(remote, { recursive: true, force: true })
  }
})
