import { test } from 'node:test'
import assert from 'node:assert/strict'

async function setup(preset = 'teamwork') {
  const { apply, name, inject } = await import('../src/teamwork.js')
  assert.equal(name, 'dsh-linux-teamwork')
  assert.deepEqual(inject, ['agentTeams', 'agents', 'agentPresets'])
  const calls = []
  const listeners = new Map()
  const agentFor = (origin = 'root') => ({ id: 'session-1', session: { header: { origin } }, ctx: {} })
  const ctx = {
    agentTeams: { setEnabled: async (...args) => { calls.push(args) } },
    agentPresets: { presetForSession: () => preset },
    agents: { get: (sessionId) => {
      assert.equal(sessionId, 'session-1')
      return agentFor(preset === 'subagent' ? 'subagent' : 'root')
    } },
    on: (event, listener) => { listeners.set(event, listener) },
  }
  apply(ctx)
  assert.ok(listeners.has('agent-preset/selected'))
  assert.ok(listeners.has('agent/created'))
  return {
    calls,
    async select(preset) {
      listeners.get('agent-preset/selected')('session-1', preset)
      await new Promise((resolve) => setImmediate(resolve))
    },
    async create({ source = 'startup', origin = 'root', signal } = {}) {
      await listeners.get('agent/created')({ agent: agentFor(origin), source, signal })
    },
  }
}

test('Teamwork selection enables Team mode after the selection event', async () => {
  const { calls, select } = await setup()
  const selected = select('teamwork')
  assert.equal(calls.length, 0, 'persistence waits until after the selection event')
  await selected
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0].session.header.origin, 'root')
  assert.deepEqual(calls[0].slice(1), [true])
})

test('switching a plugin-enabled Teamwork session back to Build disables Team mode', async () => {
  const { calls, select } = await setup()
  await select('teamwork')
  await select('standard')
  assert.deepEqual(calls.map((call) => call[1]), [true, false])
})

test('a session created with Teamwork in its header enables Team mode at startup', async () => {
  const { calls, create } = await setup()
  const signal = { aborted: false }
  await create({ signal })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0].session.header.origin, 'root')
  assert.deepEqual(calls[0].slice(1), [true, signal])
})

test('Teamwork does not activate for Build creation or subagents', async () => {
  const build = await setup('standard')
  await build.create()
  assert.deepEqual(build.calls, [])
  const child = await setup('subagent')
  await child.create({ origin: 'subagent' })
  assert.deepEqual(child.calls, [])
})

test('Teamwork does not activate or disable for an ordinary Build selection', async () => {
  const { calls, select } = await setup('standard')
  await select('standard')
  assert.deepEqual(calls, [])
})
