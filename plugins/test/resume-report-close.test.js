import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../src/resume-report-close.js'
import { apply, cleanReports, Config } from '../src/resume-report-close.js'

const resumed = (sessionId) => ({ sessionId, status: 'resumed' })
const view = (items, earlierRuns = []) => ({ previousRun: 'settled', selectionLimit: 10, items, earlierRuns })
const tick = () => new Promise((resolve) => setImmediate(resolve))

/** Follows the service's contract: whole views on watch, one decide per decision. */
function service(first) {
  let current = first
  let wake = () => {}
  return {
    decisions: [],
    show(next) { current = next; wake() },
    async *watch(signal) {
      let sent
      signal.addEventListener('abort', () => wake(), { once: true })
      while (!signal.aborted) {
        if (current !== sent) { sent = current; yield sent; continue }
        await new Promise((resolve) => { wake = resolve })
      }
    },
    decide(decision) { this.decisions.push(decision) },
  }
}

function start(t, first) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sessionAutoResume = service(first)
  let dispose
  const scope = { sessionAutoResume, effect: (run) => { dispose = run() }, logger: { warn: assert.fail } }
  apply({ inject: (services, run) => { assert.deepEqual(services, ['sessionAutoResume']); run(scope) } }, new Config({}))
  t.after(() => dispose())
  return { sessionAutoResume, dispose: () => dispose() }
}

test('the row itself waits for nothing, and reports close after five minutes', () => {
  assert.equal(plugin.inject, undefined)
  assert.equal(new Config({}).closeAfterMs, 300_000)
})

test('only reports whose every session continued cleanly may close', () => {
  assert.deepEqual([...cleanReports(view([resumed('a'), resumed('b')])).values()], [{ resume: [], dismiss: ['a', 'b'] }])
  for (const status of ['awaiting-decision', 'queued', 'resuming', 'failed']) {
    assert.equal(cleanReports(view([resumed('a'), { sessionId: 'b', status }])).size, 0, status)
  }
  assert.equal(cleanReports(view([{ ...resumed('a'), error: 'not saved', errorCode: 'SESSION_AUTO_RESUME_UNFLUSHED' }])).size, 0)
  assert.equal(cleanReports(view([])).size, 0)
  const earlier = [
    { runId: 'ok', startedAt: 1, items: [resumed('a')] },
    { runId: 'bad', startedAt: 2, items: [resumed('a'), { sessionId: 'b', status: 'failed', error: 'x' }] },
  ]
  assert.deepEqual([...cleanReports(view([], earlier)).values()], [{ resume: [], dismiss: [], acknowledge: ['ok'] }])
})

test('the wait starts once the last session has continued, and later views do not restart it', async (t) => {
  const { sessionAutoResume } = start(t, view([{ sessionId: 'a', status: 'resuming' }]))
  await tick()
  t.mock.timers.tick(300_000)
  assert.deepEqual(sessionAutoResume.decisions, [])
  sessionAutoResume.show(view([resumed('a')]))
  await tick()
  t.mock.timers.tick(200_000)
  sessionAutoResume.show(view([resumed('a')], [{ runId: 'old', startedAt: 1, items: [resumed('b')] }]))
  await tick()
  t.mock.timers.tick(99_999)
  assert.deepEqual(sessionAutoResume.decisions, [])
  t.mock.timers.tick(1)
  assert.deepEqual(sessionAutoResume.decisions, [{ resume: [], dismiss: ['a'] }])
})

test('a report the user closed first is left alone', async (t) => {
  const { sessionAutoResume } = start(t, view([resumed('a')]))
  await tick()
  sessionAutoResume.show(view([]))
  await tick()
  t.mock.timers.tick(300_000)
  assert.deepEqual(sessionAutoResume.decisions, [])
})

test('stopping the plugin cancels a pending close', async (t) => {
  const { sessionAutoResume, dispose } = start(t, view([resumed('a')]))
  await tick()
  dispose()
  t.mock.timers.tick(300_000)
  assert.deepEqual(sessionAutoResume.decisions, [])
})

test('a failed view stream cancels pending closes and says so', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const warnings = []
  const scope = {
    sessionAutoResume: {
      async *watch() { yield view([resumed('a')]); throw new Error('stream broke') },
      decide: assert.fail,
    },
    effect: () => {},
    logger: { warn: (message) => warnings.push(message) },
  }
  apply({ inject: (_services, run) => run(scope) }, new Config({}))
  await tick()
  assert.equal(warnings.length, 1)
  t.mock.timers.tick(300_000)
})
