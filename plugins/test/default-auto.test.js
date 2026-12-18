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

const agentFor = (origin = 'root', isSeeded) => ({ session: { header: { origin, ...isSeeded === undefined ? {} : { isSeeded } } } })

test('blank root sessions select Auto on creation', async () => {
  const { listeners, selections } = await setup()
  assert.deepEqual([...listeners.keys()], ['agent/created'])
  const absent = agentFor()
  const explicitlyBlank = agentFor('root', false)
  listeners.get('agent/created')({ agent: absent, source: 'startup' })
  listeners.get('agent/created')({ agent: explicitlyBlank, source: 'startup' })
  assert.deepEqual(selections, [[absent.session, 'auto'], [explicitlyBlank.session, 'auto']])
})

test('resume, clear, compaction and subagent creation keep their permission', async () => {
  const { listeners, selections } = await setup()
  const created = listeners.get('agent/created')
  for (const source of ['resume', 'clear', 'compact']) created({ agent: agentFor(), source })
  created({ agent: agentFor('subagent'), source: 'startup' })
  assert.deepEqual(selections, [])
})

test('seeded forks, side conversations and rewinds keep their inherited permission', async () => {
  const { listeners, selections } = await setup()
  const created = listeners.get('agent/created')
  for (const origin of ['root', 'side', 'rewind']) created({ agent: agentFor(origin, true), source: 'startup' })
  assert.deepEqual(selections, [])
})
