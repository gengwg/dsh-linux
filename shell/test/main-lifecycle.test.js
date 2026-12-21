import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createQuitCoordinator } from '../src/quit.js'

async function lifecycle(overrides = {}) {
  const { createShellLifecycle } = await import('../src/lifecycle.js')
  const events = []
  const gate = createShellLifecycle({
    relaunch: () => events.push('relaunch'),
    quit: () => events.push('quit'),
    exit: () => events.push('exit'),
    stop: async () => { events.push('stop') },
    ...overrides,
  })
  return { gate, events }
}

test('ordinary Restart relaunches through immediate process exit and does not stop the host', async () => {
  const { gate, events } = await lifecycle()
  gate.restart(true)
  let prevented = false
  await gate.willQuit({ preventDefault: () => { prevented = true } })
  assert.deepEqual(events, ['relaunch', 'exit'])
  assert.equal(prevented, false)
  assert.equal(gate.preserving, true)
})

test('update Restart uses stop mode and intercepts will-quit once for cleanup', async () => {
  const { gate, events } = await lifecycle()
  gate.restart(false)
  let prevented = 0
  await gate.willQuit({ preventDefault: () => { prevented++ } })
  await gate.willQuit({ preventDefault: () => { prevented++ } })
  assert.deepEqual(events, ['relaunch', 'quit', 'stop'])
  assert.equal(prevented, 1)
  assert.equal(gate.preserving, false)
})

test('a failed stop reports the error and force-exits instead of hanging Quit', async () => {
  const { gate, events } = await lifecycle({
    stop: async () => { events.push('stop'); throw new Error('/proc read failed') },
    onStopError: (error) => events.push(error.message),
  })
  let prevented = 0
  await gate.willQuit({ preventDefault: () => { prevented++ } })
  assert.equal(prevented, 1)
  assert.deepEqual(events, ['stop', '/proc read failed', 'exit'])
})

test('cancelled Quit leaves the shell lifecycle untouched', async () => {
  const { gate, events } = await lifecycle()
  const quit = createQuitCoordinator({
    checkRunning: async () => ['Busy'],
    ask: async () => 'cancel',
    quit: (mode) => gate.exit(mode),
  })
  assert.equal(await quit.request(), 'cancelled')
  assert.equal(gate.quitting, false)
  assert.deepEqual(events, [])
})

test('stale or orphaned hosts get only the local waiting page', async () => {
  const { hostPage } = await import('../src/lifecycle.js')
  const waiting = '/app/ui/host-waiting.html'
  assert.deepEqual(hostPage({ url: 'http://127.0.0.1:123/?token=secret', stale: true }, waiting), { kind: 'waiting', path: waiting })
  assert.deepEqual(hostPage({ url: 'http://127.0.0.1:123/?token=secret', orphaned: true }, waiting), { kind: 'waiting', path: waiting })
  assert.deepEqual(hostPage({ url: 'http://127.0.0.1:123/?token=secret' }, waiting), { kind: 'host', url: 'http://127.0.0.1:123/?token=secret' })
})

test('an attached-host monitor reports liveness loss once and can be disposed', async () => {
  const { createHostMonitor } = await import('../src/lifecycle.js')
  let alive = true
  let exited = 0
  const monitor = createHostMonitor({ handle: { supervisor: { pid: 123 } }, isAlive: () => alive, onExit: () => { exited++ }, intervalMs: 1 })
  await new Promise((resolve) => setTimeout(resolve, 10))
  alive = false
  await new Promise((resolve) => setTimeout(resolve, 20))
  monitor.dispose()
  assert.equal(exited, 1)
})

test('initial recovery Retry repeats the activity check until a decision is reached', async () => {
  const { requestRecovery } = await import('../src/lifecycle.js')
  const outcomes = ['retry', 'retry', 'replaced']
  let calls = 0
  const result = await requestRecovery({ request: async () => { calls++; return outcomes.shift() } })
  assert.equal(result, 'replaced')
  assert.equal(calls, 3)
})

test('a host still starting routes to the local recovery page instead of Invalid URL', async () => {
  const { hostPage } = await import('../src/lifecycle.js')
  const waiting = '/app/ui/host-waiting.html'
  assert.deepEqual(hostPage({ status: 'starting', url: null }, waiting), { kind: 'waiting', path: waiting })
})

test('a pending settings marker makes an attached host stale and clears only for a new host', async () => {
  const { createReplacementMarker } = await import('../src/lifecycle.js')
  const dir = mkdtempSync(join(tmpdir(), 'replacement-marker-'))
  try {
    const marker = createReplacementMarker(dir)
    marker.mark()
    assert.equal(statSync(join(dir, 'host/restart-required')).mode & 0o777, 0o600)
    const attached = { status: 'ready', attached: true, stale: false }
    marker.apply(attached)
    assert.equal(attached.stale, true)
    assert.equal(existsSync(join(dir, 'host/restart-required')), true)
    const fresh = { status: 'ready', attached: false, stale: false }
    marker.apply(fresh)
    assert.equal(fresh.stale, false)
    assert.equal(existsSync(join(dir, 'host/restart-required')), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a failed replacement restores its pending state and reports failure to the caller', async () => {
  const { restartForRecovery } = await import('../src/lifecycle.js')
  let restored = 0
  const result = await restartForRecovery({ startMain: async () => false, onFailure: () => { restored++ } })
  assert.equal(result, false)
  assert.equal(restored, 1)
})
