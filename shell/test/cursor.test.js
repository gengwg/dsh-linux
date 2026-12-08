import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CURSOR_USAGE_URL, cursorHostEnv, findCursorAgent, readCursorStatus } from '../src/cursor.js'

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'cursor-discovery-'))
  const bin = join(home, '.local/bin')
  mkdirSync(bin, { recursive: true })
  const executable = join(bin, 'cursor-agent')
  writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  return { home, executable, env: { HOME: home, PATH: '/usr/bin' }, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

test('finds Cursor in the user bin and only explicit opt-in reaches the Host', () => {
  const f = fixture()
  try {
    assert.equal(findCursorAgent(f.env), f.executable)
    assert.deepEqual(cursorHostEnv(f.env, true), { DSH_LINUX_CURSOR_AGENT: f.executable })
    for (const enabled of [false, undefined, null, 0, 1, 'true', {}, []]) {
      assert.deepEqual(cursorHostEnv({ ...f.env, DSH_LINUX_CURSOR_AGENT: '/inherited' }, enabled), { DSH_LINUX_CURSOR_AGENT: '' })
    }
    assert.deepEqual(cursorHostEnv({ ...f.env, PATH: '/does-not-exist', HOME: '/does-not-exist' }, true), { DSH_LINUX_CURSOR_AGENT: '' })
    assert.equal(CURSOR_USAGE_URL, 'https://cursor.com/dashboard/spending')
  } finally { f.cleanup() }
})

test('missing Cursor returns a useful status without running a process', async () => {
  const f = fixture()
  try {
    let calls = 0
    const status = await readCursorStatus({
      env: { HOME: join(f.home, 'missing'), PATH: '/does-not-exist' }, enabled: false,
      run: async () => { calls++; throw new Error('must not run') },
    })
    assert.deepEqual(status, { found: false, enabled: false, authenticated: null, message: 'Cursor CLI not found' })
    assert.equal(calls, 0)
  } finally { f.cleanup() }
})

test('status exposes only authentication, not token or user fields', async () => {
  const f = fixture()
  try {
    let seen
    const status = await readCursorStatus({
      env: f.env, enabled: false,
      run: async (executable, args, options) => {
        seen = { executable, args, options }
        return { code: 0, stdout: JSON.stringify({ isAuthenticated: true, hasAccessToken: true, userInfo: { email: 'private@example.invalid' } }), stderr: '' }
      },
    })
    assert.deepEqual(status, { found: true, enabled: false, authenticated: true, message: 'Signed in' })
    assert.equal(seen.executable, f.executable)
    assert.deepEqual(seen.args, ['status', '--format', 'json'])
    assert.equal(seen.options.timeout, 5000)
    assert.ok(!('userInfo' in status) && !('hasAccessToken' in status))
  } finally { f.cleanup() }
})

test('status handles signed-out, process, malformed and timeout responses', async (t) => {
  const f = fixture()
  const cases = [
    ['signed out', { code: 0, stdout: '{"isAuthenticated":false}', stderr: '' }, false, 'Signed out'],
    ['exit', { code: 1, stdout: '', stderr: 'old CLI' }, null, 'old CLI'],
    ['malformed', { code: 0, stdout: 'not json', stderr: '' }, null, 'not json'],
    ['timeout', new Error('timed out'), null, 'timed out'],
  ]
  for (const [name, outcome, authenticated, message] of cases) {
    await t.test(name, async () => {
      const status = await readCursorStatus({
        env: f.env, enabled: true,
        run: async () => { if (outcome instanceof Error) throw outcome; return outcome },
      })
      assert.equal(status.found, true)
      assert.equal(status.authenticated, authenticated)
      assert.ok(status.message.includes(message), status.message)
      assert.ok(status.message.length <= 220)
    })
  }
  f.cleanup()
})
