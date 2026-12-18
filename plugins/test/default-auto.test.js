import { test } from 'node:test'
import assert from 'node:assert/strict'

async function setup() {
  const { apply, name, inject } = await import('../src/default-auto.js')
  assert.equal(name, 'dsh-linux-default-auto')
  assert.deepEqual(inject, ['permissionPresets'])
  const listeners = new Map()
  const selections = []
  const ctx = {
    permissionPresets: { set: (session, preset) => { selections.push([session, preset]) } },
    on: (event, listener) => { listeners.set(event, listener) },
  }
  apply(ctx)
  return { listeners, selections }
}

const agentFor = (origin = 'root') => ({ session: { header: { origin } } })

test('a fresh root session selects Auto on creation', async () => {
  const { listeners, selections } = await setup()
  assert.deepEqual([...listeners.keys()], ['agent/created'])
  const agent = agentFor()
  listeners.get('agent/created')({ agent, source: 'startup' })
  assert.deepEqual(selections, [[agent.session, 'auto']])
})

test('resume, clear, compaction and subagent creation keep their permission', async () => {
  const { listeners, selections } = await setup()
  const created = listeners.get('agent/created')
  for (const source of ['resume', 'clear', 'compact']) created({ agent: agentFor(), source })
  created({ agent: agentFor('subagent'), source: 'startup' })
  assert.deepEqual(selections, [])
})
