import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { provideShellDeps, staleShellDeps } from '../shell-deps.mjs'

const LOCK = {
  '': { name: 'shell' },
  'node_modules/electron': { version: '44.0.0' },
  'node_modules/dbus-native': { version: '0.16.3' },
  'node_modules/mac-only': { version: '1.0.0', optional: true },
}
const CURRENT = { 'node_modules/electron': { version: '44.0.0' }, 'node_modules/dbus-native': { version: '0.16.3' } }
const OLD = { 'node_modules/electron': { version: '44.0.0' } }

const put = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value) }
const writeInstalled = (shell, packages, { binary = true } = {}) => {
  put(join(shell, 'node_modules/.package-lock.json'), JSON.stringify({ packages }))
  if (binary) put(join(shell, 'node_modules/electron/dist/electron'), '')
}

// A checkout's shell/ and the scratch copy's, which starts without node_modules.
function shells(t, installed, options) {
  const dir = mkdtempSync(join(tmpdir(), 'shell-deps-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const [checkout, scratch] = ['checkout', 'scratch'].map((name) => join(dir, name))
  for (const shell of [checkout, scratch]) put(join(shell, 'package-lock.json'), JSON.stringify({ packages: LOCK }))
  if (installed) writeInstalled(checkout, installed, options)
  return { checkout, scratch }
}
const never = (what) => () => assert.fail(`${what} ran`)

test('current packages are linked from the checkout, whatever optional ones it lacks', (t) => {
  const s = shells(t, CURRENT)
  assert.deepEqual(staleShellDeps(s.checkout), [])
  assert.equal(provideShellDeps(s.checkout, s.scratch, { npm: never('npm'), node: never('node') }).ok, true)
  assert.equal(lstatSync(join(s.scratch, 'node_modules')).isSymbolicLink(), true)
})

test('a dependency added since the install goes into the scratch copy, and the checkout is untouched', (t) => {
  const s = shells(t, OLD)
  assert.deepEqual(staleShellDeps(s.checkout), ['dbus-native (missing, want 0.16.3)'])
  const calls = []
  const r = provideShellDeps(s.checkout, s.scratch, {
    npm: (args, o) => { calls.push([args[0], o.cwd]); writeInstalled(s.scratch, CURRENT); return { status: 0 } },
    node: never('node'),
  })
  assert.deepEqual(calls, [['ci', s.scratch]])
  assert.equal(r.ok, true)
  assert.match(r.detail, /dbus-native/)
  assert.equal(lstatSync(join(s.scratch, 'node_modules')).isSymbolicLink(), false)
  assert.deepEqual(JSON.parse(readFileSync(join(s.checkout, 'node_modules/.package-lock.json'), 'utf8')).packages, OLD)
})

test('a changed version and a missing install both count as stale', (t) => {
  assert.deepEqual(staleShellDeps(shells(t, { ...CURRENT, 'node_modules/electron': { version: '43.0.0' } }).checkout), ['electron (43.0.0, want 44.0.0)'])
  assert.equal(staleShellDeps(shells(t, null).checkout).length, 2)
})

test('a checkout without the Electron binary gets a scratch install that has it', (t) => {
  const s = shells(t, CURRENT, { binary: false })
  const r = provideShellDeps(s.checkout, s.scratch, {
    npm: () => { writeInstalled(s.scratch, CURRENT, { binary: false }); return { status: 0 } },
    node: (args, o) => {
      assert.equal(args[0], join(s.scratch, 'node_modules/electron/install.js'))
      assert.equal(o.cwd, s.scratch)
      put(join(s.scratch, 'node_modules/electron/dist/electron'), '')
      return { status: 0 }
    },
  })
  assert.equal(r.ok, true)
  assert.equal(existsSync(join(s.checkout, 'node_modules/electron/dist/electron')), false)
})

test('a failed install, or one that still does not match, fails the check and says why', (t) => {
  const a = shells(t, null)
  assert.deepEqual(provideShellDeps(a.checkout, a.scratch, { npm: () => ({ status: 1, stderr: 'npm error code E503' }), node: never('node') }), { ok: false, detail: 'npm ci in shell/ failed: npm error code E503' })
  const quiet = provideShellDeps(a.checkout, a.scratch, { npm: () => ({ status: 1, stderr: '', stdout: 'only here' }), node: never('node') })
  assert.match(quiet.detail, /only here/)
  const long = provideShellDeps(a.checkout, a.scratch, { npm: () => ({ status: 1, stderr: `npm error code ERESOLVE\n${'detail '.repeat(200)}` }), node: never('node') })
  assert.match(long.detail, /ERESOLVE/)
  const r = provideShellDeps(a.checkout, a.scratch, { npm: () => ({ status: 0 }), node: never('node') })
  assert.equal(r.ok, false)
  assert.match(r.detail, /still differ.*electron/)
})
