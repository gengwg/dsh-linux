import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ensureShellDeps, staleShellDeps } from '../shell-deps.mjs'

const LOCK = {
  '': { name: 'shell' },
  'node_modules/electron': { version: '44.0.0' },
  'node_modules/dbus-native': { version: '0.16.3' },
  'node_modules/mac-only': { version: '1.0.0', optional: true },
}

function shell(t, installed, { binary = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shell-deps-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const put = (path, value) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), value) }
  const install = (packages) => put('node_modules/.package-lock.json', JSON.stringify({ packages }))
  put('package-lock.json', JSON.stringify({ packages: LOCK }))
  if (installed) install(installed)
  if (binary) put('node_modules/electron/dist/electron', '')
  return { dir, put, install }
}
const CURRENT = { 'node_modules/electron': { version: '44.0.0' }, 'node_modules/dbus-native': { version: '0.16.3' } }

test('an install that matches the lockfile is left alone, whatever optional packages it lacks', (t) => {
  const { dir } = shell(t, CURRENT)
  assert.deepEqual(staleShellDeps(dir), [])
  const r = ensureShellDeps(dir, { npm: () => assert.fail('npm ran'), node: () => assert.fail('node ran') })
  assert.equal(r.ok, true)
})

test('a dependency added to the lockfile after the install is installed before the app is tested', (t) => {
  const s = shell(t, { 'node_modules/electron': { version: '44.0.0' } })
  assert.deepEqual(staleShellDeps(s.dir), ['dbus-native (missing, want 0.16.3)'])
  const calls = []
  const r = ensureShellDeps(s.dir, {
    npm: (args, o) => { calls.push([args[0], o.cwd]); s.install(CURRENT); return { status: 0 } },
    node: () => assert.fail('the Electron binary is present'),
  })
  assert.deepEqual(calls, [['ci', s.dir]])
  assert.equal(r.ok, true)
  assert.match(r.detail, /dbus-native/)
})

test('a changed version and a missing install both count as stale', (t) => {
  assert.deepEqual(staleShellDeps(shell(t, { ...CURRENT, 'node_modules/electron': { version: '43.0.0' } }).dir), ['electron (43.0.0, want 44.0.0)'])
  assert.equal(staleShellDeps(shell(t, null).dir).length, 2)
})

test('the Electron binary is fetched when npm did not run its install script', (t) => {
  const s = shell(t, CURRENT, { binary: false })
  const r = ensureShellDeps(s.dir, {
    npm: () => assert.fail('the packages are current'),
    node: (args) => { assert.match(args[0], /electron\/install\.js$/); s.put('node_modules/electron/dist/electron', ''); return { status: 0 } },
  })
  assert.equal(r.ok, true)
})

test('a failed install, or one that still does not match, fails the check and says why', (t) => {
  const a = shell(t, null)
  assert.deepEqual(ensureShellDeps(a.dir, { npm: () => ({ status: 1, stderr: 'npm error code E503' }), node: () => ({ status: 0 }) }), { ok: false, detail: 'npm ci in shell/ failed: npm error code E503' })
  const b = shell(t, null)
  const r = ensureShellDeps(b.dir, { npm: () => ({ status: 0 }), node: () => ({ status: 0 }) })
  assert.equal(r.ok, false)
  assert.match(r.detail, /still differ.*electron/)
})
