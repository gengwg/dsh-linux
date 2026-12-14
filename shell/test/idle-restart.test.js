import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runningSessionsScript, waitUntilIdle } from '../src/idle-restart.js'

// Runs the page script in Node against a scripted session/list.
async function running(items, { ok = true } = {}) {
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    assert.equal(url, 'api/session/list')
    return { ok, status: ok ? 200 : 503, json: async () => ({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: { items } } }) }
  }
  return JSON.parse(await new Function('fetch', `return ${runningSessionsScript}`)(fetch))
}

test('only sessions with a turn running are listed, by title', async () => {
  const titles = await running([
    { sessionId: 's1', running: true, projections: { values: { title: 'Reviewing the post' } } },
    { sessionId: 's2', running: false, projections: { values: { title: 'Idle one' } } },
    { sessionId: 's3', running: true },
  ])
  assert.deepEqual(titles, ['Reviewing the post', 's3'])
})

test('no running sessions gives an empty list', async () => {
  assert.deepEqual(await running([{ sessionId: 's1', running: false }]), [])
})

test('the page script rejects on an RPC failure (main logs it and counts it as idle)', async () => {
  await assert.rejects(running([], { ok: false }), /HTTP 503/)
})

test('waitUntilIdle polls until nothing runs', async () => {
  const answers = [['a'], ['a'], []]
  const slept = []
  await waitUntilIdle(async () => answers.shift(), { intervalMs: 5000, sleep: async (ms) => { slept.push(ms) } })
  assert.deepEqual(slept, [5000, 5000])
  assert.equal(answers.length, 0)
})

test('waitUntilIdle treats a failed check as idle', async () => {
  let calls = 0
  await waitUntilIdle(async () => { calls++; throw new Error('page gone') }, { sleep: async () => assert.fail('must not wait') })
  assert.equal(calls, 1)
})

test('startIdleWait: now() ends the wait at once, without another check', async () => {
  const { startIdleWait } = await import('../src/idle-restart.js')
  let checks = 0
  const wait = startIdleWait(async () => { checks++; return ['busy'] }, { intervalMs: 60_000 })
  await new Promise((r) => setTimeout(r, 20))
  const before = checks
  const started = Date.now()
  wait.now()
  await wait.done
  assert.ok(Date.now() - started < 1000, 'now() must not wait out the interval')
  assert.equal(checks, before, 'now() must not ask the page again')
})

test('startIdleWait resolves on its own once idle', async () => {
  const { startIdleWait } = await import('../src/idle-restart.js')
  const answers = [['busy'], []]
  await startIdleWait(async () => answers.shift(), { intervalMs: 5 }).done
  assert.equal(answers.length, 0)
})

test('withTimeout rejects a check that never answers', async () => {
  const { withTimeout } = await import('../src/idle-restart.js')
  await assert.rejects(withTimeout(new Promise(() => {}), 20), /no answer within 20 ms/)
  assert.equal(await withTimeout(Promise.resolve(7), 1000), 7)
})

test('startIdleWait: now() during a check in flight ends the wait at once', async () => {
  const { startIdleWait } = await import('../src/idle-restart.js')
  const wait = startIdleWait(() => new Promise(() => {}), { intervalMs: 60_000 })
  await new Promise((r) => setTimeout(r, 20))
  const started = Date.now()
  wait.now()
  await wait.done
  assert.ok(Date.now() - started < 1000)
})

// A coordinator with scripted answers; `ask` answers 'wait', 'now' or 'cancel'.
async function coordinator({ running = [['busy'], []], answer = 'wait', quitting = () => false } = {}) {
  const { createRestartCoordinator } = await import('../src/idle-restart.js')
  const events = []
  let release
  const asked = new Promise((r) => { release = r })
  const restarts = createRestartCoordinator({
    listRunning: async () => running.shift() ?? [],
    ask: async (titles) => { events.push(`ask ${titles.join(',')}`); await asked; return answer },
    onPending: (on) => events.push(`pending ${on}`),
    isQuitting: quitting,
    log: (line) => events.push(`log ${line}`),
    intervalMs: 5,
  })
  return { restarts, events, release }
}

test('coordinator: nothing running restarts at once without asking', async () => {
  const { restarts, events } = await coordinator({ running: [[]] })
  let restarted = 0
  assert.equal(await restarts.request(async () => { restarted++ }, {}), 'restarted')
  assert.equal(restarted, 1)
  assert.deepEqual(events, ['log restart: nothing running'])
})

test('coordinator: a second request while the first still asks joins it', async () => {
  const { restarts, events, release } = await coordinator()
  let restarted = 0
  const first = restarts.request(async () => { restarted++ }, {})
  assert.equal(await restarts.request(async () => { restarted++ }, {}), 'waiting')
  release()
  assert.equal(await first, 'waiting')
  while (restarts.pending) await new Promise((r) => setTimeout(r, 5))
  assert.equal(restarted, 1)
  assert.deepEqual(events.filter((e) => e.startsWith('pending')), ['pending true', 'pending false'])
})

test('coordinator: quitting during the wait does not restart', async () => {
  let quitting = false
  const { restarts, release } = await coordinator({ running: [['busy'], ['busy'], ['busy']], quitting: () => quitting })
  let restarted = 0
  release()
  assert.equal(await restarts.request(async () => { restarted++ }, {}), 'waiting')
  quitting = true
  while (restarts.pending) await new Promise((r) => setTimeout(r, 5))
  assert.equal(restarted, 0)
})

test('coordinator: cancel frees the slot for the next request', async () => {
  const { restarts, release } = await coordinator({ running: [['busy'], []], answer: 'cancel' })
  release()
  assert.equal(await restarts.request(async () => {}, {}), 'cancelled')
  assert.equal(restarts.pending, false)
  assert.equal(await restarts.request(async () => {}, {}), 'restarted')
})

test('coordinator: Restart now from the menu ends the wait', async () => {
  const { restarts, release } = await coordinator({ running: [['busy'], ['busy'], ['busy'], ['busy']] })
  let restarted = 0
  release()
  await restarts.request(async () => { restarted++ }, {})
  assert.equal(restarts.waiting, true)
  restarts.now()
  while (restarts.pending) await new Promise((r) => setTimeout(r, 5))
  assert.equal(restarted, 1)
})

// Every outcome leaves one log line, so a manual check reads the log instead of the session files.
const logs = (events) => events.filter((e) => e.startsWith('log ')).map((e) => e.slice(4).replace(/\d+ s/, 'N s'))
const settle = async (restarts) => { while (restarts.pending) await new Promise((r) => setTimeout(r, 5)) }

test('coordinator log: Restart now in the dialog', async () => {
  const { restarts, events, release } = await coordinator({ answer: 'now' })
  release()
  await restarts.request(async () => {}, {})
  assert.deepEqual(logs(events), ['restart now: stops 1 running session(s)'])
})

test('coordinator log: Later in the dialog', async () => {
  const { restarts, events, release } = await coordinator({ answer: 'cancel' })
  release()
  await restarts.request(async () => {}, {})
  assert.deepEqual(logs(events), ['restart cancelled'])
})

test('coordinator log: the wait ends when the sessions go idle', async () => {
  const { restarts, events, release } = await coordinator({ running: [['busy'], ['busy'], []] })
  release()
  await restarts.request(async () => {}, {})
  await settle(restarts)
  assert.deepEqual(logs(events), ['restart waits for 1 running session(s)', 'restart after waiting N s: sessions idle'])
})

test('coordinator log: the wait ends from the menu', async () => {
  const { restarts, events, release } = await coordinator({ running: [['busy'], ['busy'], ['busy'], ['busy']] })
  release()
  await restarts.request(async () => {}, {})
  restarts.now()
  await settle(restarts)
  assert.deepEqual(logs(events), ['restart waits for 1 running session(s)', 'restart after waiting N s: Restart now from the menu'])
})

test('coordinator log: a quit during the wait drops the restart', async () => {
  let quitting = false
  const { restarts, events, release } = await coordinator({ running: [['busy'], ['busy'], ['busy']], quitting: () => quitting })
  release()
  await restarts.request(async () => {}, {})
  quitting = true
  await settle(restarts)
  assert.deepEqual(logs(events), ['restart waits for 1 running session(s)', 'restart dropped: quitting'])
})

test('strict recovery: unknown offers retry and never replaces automatically', async () => {
  const { createRecoveryCoordinator } = await import('../src/idle-restart.js')
  const states = []
  let replaced = 0
  const recovery = createRecoveryCoordinator({
    checkRunning: async () => { throw new Error('unavailable') },
    ask: async ({ state }) => { states.push(state); return 'retry' },
    replace: async () => { replaced++ },
  })
  assert.equal(await recovery.request(), 'retry')
  assert.deepEqual(states, ['unknown'])
  assert.equal(replaced, 0)
})

test('strict recovery: unknown is replaced only by an explicit destructive choice', async () => {
  const { createRecoveryCoordinator } = await import('../src/idle-restart.js')
  let replaced = 0
  const recovery = createRecoveryCoordinator({
    checkRunning: async () => { throw new Error('unavailable') },
    ask: async ({ state }) => { assert.equal(state, 'unknown'); return 'now' },
    replace: async () => { replaced++ },
  })
  assert.equal(await recovery.request(), 'replaced')
  assert.equal(replaced, 1)
})

test('strict recovery: a failed drain check asks before polling can continue', async () => {
  const { createRecoveryCoordinator } = await import('../src/idle-restart.js')
  let checks = 0
  const states = []
  let replaced = 0
  const recovery = createRecoveryCoordinator({
    checkRunning: async () => {
      checks++
      if (checks === 2) throw new Error('unavailable')
      return checks === 1 ? ['Busy'] : []
    },
    ask: async ({ state }) => { states.push(state); return state === 'unknown' ? 'retry' : 'wait' },
    replace: async () => { replaced++ },
    intervalMs: 1,
  })
  assert.equal(await recovery.request(), 'waiting')
  while (recovery.pending) await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(states, ['busy', 'unknown'])
  assert.equal(replaced, 1)
})

test('strict recovery: background Quit during a pending unknown reaches its cancellation hook', async () => {
  const { createRecoveryCoordinator } = await import('../src/idle-restart.js')
  let checks = 0
  let cancelled = 0
  let replaced = 0
  const recovery = createRecoveryCoordinator({
    checkRunning: async () => { checks++; if (checks === 2) throw new Error('unavailable'); return ['Busy'] },
    ask: async ({ state }) => state === 'unknown' ? 'cancel' : 'wait',
    replace: async () => { replaced++ },
    onCancelled: () => { cancelled++ },
    intervalMs: 1,
  })
  assert.equal(await recovery.request(), 'waiting')
  while (recovery.pending) await new Promise((r) => setTimeout(r, 5))
  assert.equal(cancelled, 1)
  assert.equal(replaced, 0)
})
