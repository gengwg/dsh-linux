import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject, runRename } from '../src/rename-command.js'

const session = { id: 's1' }
const agent = { session }
const signal = new AbortController().signal

function titles({ renamed, refreshed, fail } = {}) {
  const calls = []
  return {
    calls,
    rename(target, title) {
      calls.push(['rename', target, title])
      if (fail) throw new Error(fail)
      return { title: renamed ?? title }
    },
    async refresh(target, sig) {
      calls.push(['refresh', target, sig])
      if (fail) throw new Error(fail)
      return refreshed
    },
  }
}

test('the command needs the command registry and the title service', () => {
  assert.deepEqual(inject, ['commands', 'sessionTitle'])
})

test('/rename <title> renames the receiving session with the trimmed title', async () => {
  const t = titles({ renamed: 'release checklist' })
  const result = await runRename(t, { agent, rawInput: '  release checklist \n', signal })
  assert.deepEqual(t.calls, [['rename', session, 'release checklist']])
  assert.deepEqual(result, { kind: 'success', text: 'Renamed to "release checklist".' })
})

test('a bare /rename regenerates the title with the caller signal', async () => {
  const t = titles({ refreshed: { title: 'Generated title' } })
  const result = await runRename(t, { agent, rawInput: ' ', signal })
  assert.deepEqual(t.calls, [['refresh', session, signal]])
  assert.equal(result.kind, 'success')
  assert.match(result.text, /"Generated title"/)
})

test('a bare /rename with nothing to title from says how to name it', async () => {
  const result = await runRename(titles({ refreshed: undefined }), { agent, rawInput: '', signal })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /\/rename <title>/)
})

test('a service failure comes back as a command error, not a throw', async () => {
  const result = await runRename(titles({ fail: 'session title must contain visible characters' }), { agent, rawInput: 'x', signal })
  assert.deepEqual(result, { kind: 'error', text: 'Rename failed: session title must contain visible characters.' })
})

test('a failed regeneration points at the explicit form', async () => {
  const result = await runRename(titles({ fail: 'session-title-llm: input is 5300 bytes, exceeding maxInputBytes 4096' }), { agent, rawInput: '', signal })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /exceeding maxInputBytes 4096\. Use \/rename <title> to set one\.$/)
})

test('apply registers /rename without recording the input twice', async () => {
  const registered = []
  const t = titles()
  const ctx = {
    sessionTitle: t,
    commands: { register(definition) { registered.push(definition); return () => {} } },
    effect(fn) { fn() },
  }
  apply(ctx)
  assert.equal(registered.length, 1)
  const [definition] = registered
  assert.equal(definition.name, 'rename')
  assert.equal(definition.recordInput, false)
  await definition.handler({ agent, rawInput: ' New name', signal })
  assert.deepEqual(t.calls, [['rename', session, 'New name']])
})
