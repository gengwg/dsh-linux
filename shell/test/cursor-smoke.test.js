import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { smokeTestCursor } from '../src/cursor-smoke.js'

const root = resolve(import.meta.dirname, '../..')
const runtimeDir = join(root, 'runtime')
const executable = join(root, 'test/support/fake-cursor-agent.cjs')

function fixture(scenario) {
  const home = mkdtempSync(join(tmpdir(), 'cursor-smoke-test-'))
  const log = join(home, 'cursor.jsonl')
  const env = { ...process.env, FAKE_CURSOR_LOG: log, FAKE_CURSOR_SCENARIO: scenario }
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
  return { home, env, calls, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

test('smoke test uses Ask mode and returns committed assistant text', async () => {
  const f = fixture()
  try {
    const result = await smokeTestCursor({ runtimeDir, executable, env: f.env, timeoutMs: 5000 })
    assert.equal(result.text.trim(), 'CURSOR_OK')
    assert.equal(result.mode, 'ask')
    assert.equal(result.rejectedPermissions, 0)
    const launch = f.calls().find((entry) => entry.type === 'argv')
    assert.deepEqual(launch.argv, ['--mode', 'ask', '--disable-project-configs', 'acp'])
    assert.deepEqual(launch.configPermissions, { allow: [], deny: ['Shell(*)', 'Write(**)'] })
    assert.ok(!existsSync(launch.configDir), 'isolated Cursor config directory was not removed')
    const session = f.calls().find((entry) => entry.type === 'receive' && entry.value.method === 'session/new')
    assert.equal(session.value.params.mcpServers.length, 0)
    assert.ok(!existsSync(session.value.params.cwd), 'temporary session directory was not removed')
  } finally { f.cleanup() }
})

test('smoke test uses the pinned Node even when node is absent from PATH', async () => {
  const f = fixture()
  f.env.PATH = '/nonexistent-bin'
  const cursor = join(f.home, 'cursor-agent')
  writeFileSync(cursor, readFileSync(executable, 'utf8').replace(/^#!.*/, `#!${process.execPath}`), { mode: 0o755 })
  try {
    const result = await smokeTestCursor({ runtimeDir, executable: cursor, env: f.env, nodeExecutable: process.execPath, timeoutMs: 5000 })
    assert.equal(result.text.trim(), 'CURSOR_OK')
  } finally { f.cleanup() }
})

test('smoke test rejects a Cursor permission request and continues read-only', async () => {
  const f = fixture('SMOKE_PERMISSION')
  try {
    const result = await smokeTestCursor({ runtimeDir, executable, env: f.env, timeoutMs: 5000 })
    assert.equal(result.text.trim(), 'CURSOR_OK')
    assert.equal(result.rejectedPermissions, 0, 'the adapter must deny before the parent client')
    assert.equal(f.calls().find((entry) => entry.type === 'permissionDenied').denied, true)
  } finally { f.cleanup() }
})

test('smoke test refuses a session that is not in Ask mode', async () => {
  const f = fixture()
  f.env.FAKE_CURSOR_MODE = 'agent'
  f.env.FAKE_CURSOR_SET_MODE = 'refuse'
  try {
    await assert.rejects(smokeTestCursor({ runtimeDir, executable, env: f.env }), /Ask mode/)
    assert.ok(f.calls().some((entry) => entry.type === 'receive' && entry.value.method === 'session/close'), 'failed Ask setup did not close the downstream session')
  } finally { f.cleanup() }
})

test('smoke test rejects a later non-Ask mode update', async () => {
  const f = fixture()
  f.env.FAKE_CURSOR_MODE_UPDATE = 'agent'
  try {
    await assert.rejects(smokeTestCursor({ runtimeDir, executable, env: f.env }), /verified Ask/)
  } finally { f.cleanup() }
})

test('smoke test rejects a missing Node executable without hanging', async () => {
  const f = fixture()
  try {
    await assert.rejects(smokeTestCursor({
      runtimeDir, executable, env: f.env, nodeExecutable: join(f.home, 'missing-node'), timeoutMs: 500,
    }), /ENOENT|spawn|failed/)
  } finally { f.cleanup() }
})

test('smoke test rejects a single response chunk beyond the output cap', async () => {
  const f = fixture('OVERSIZE')
  try {
    await assert.rejects(smokeTestCursor({ runtimeDir, executable, env: f.env, timeoutMs: 5000 }), /exceeded 4096/)
  } finally { f.cleanup() }
})

test('malformed ACP and child exit produce bounded errors', async (t) => {
  for (const scenario of ['MALFORMED', 'EXIT']) {
    await t.test(scenario, async () => {
      const f = fixture(scenario)
      try {
        await assert.rejects(smokeTestCursor({ runtimeDir, executable, env: f.env, timeoutMs: 1000 }), (error) => {
          assert.ok(error.message.length <= 220, error.message)
          return true
        })
      } finally { f.cleanup() }
    })
  }
})

test('timeout kills the child and removes its temporary directory', async () => {
  const f = fixture('HANG')
  try {
    await assert.rejects(smokeTestCursor({ runtimeDir, executable, env: f.env, timeoutMs: 1000 }), /timed out|timeout/i)
    const launch = f.calls().find((entry) => entry.type === 'argv')
    assert.ok(launch, 'fake child never started')
    assert.ok(!alive(launch.pid), 'child survived timeout')
    const session = f.calls().find((entry) => entry.type === 'receive' && entry.value.method === 'session/new')
    assert.ok(session, 'timeout happened before the session was created')
    assert.ok(!existsSync(session.value.params.cwd), 'temporary session directory survived timeout')
  } finally { f.cleanup() }
})
