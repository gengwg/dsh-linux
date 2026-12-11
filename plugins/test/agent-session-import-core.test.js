import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { buildSessionEvents, importedSessionId, toolTranscript } from '../src/agent-session-import/events.js'
import { importConversations } from '../src/agent-session-import/importer.js'

let next = 0
const createId = () => `message-${++next}`
const seedEvents = () => buildSessionEvents({ source: 'claude-code', id: 'seed', title: 'seed', cwd: '/tmp/project', turns: [{ time: 1_000, user: 'question', assistant: [{ type: 'text', text: 'answer' }] }], warnings: [] }, { createId })

const conversation = {
  source: 'claude-code', id: '11111111-1111-4111-8111-111111111111', title: '  A useful   title ', cwd: '/tmp/project', updatedAt: 2_000,
  turns: [
    { time: 1_000, user: 'first question', assistant: [{ type: 'text', text: 'first answer' }, { type: 'reasoning', text: 'thinking' }] },
    { time: 900, user: 'second question', assistant: [] },
  ],
  warnings: [],
}

test('native seed events are contiguous, balanced and carry no source model route', () => {
  const events = buildSessionEvents(conversation, { createId })
  assert.deepEqual(events.map((event) => event.seq), events.map((_, index) => index))
  assert.ok(events.every((event, index) => index === 0 || event.time >= events[index - 1].time))
  assert.deepEqual(events.slice(0, 4).map((event) => event.type), ['turn/start', 'step/start', 'system/message', 'user/message'])
  assert.deepEqual(events[2].data.message.content, [])
  assert.equal(events[2].data.message.source.kind, 'system-prompt')
  const assistant = events.find((event) => event.type === 'assistant/message')
  assert.deepEqual(assistant.data.message.content, [{ type: 'text', text: 'first answer' }, { type: 'reasoning', text: 'thinking' }])
  assert.deepEqual(assistant.data.message.source, { kind: 'model', provider: 'dsh-linux-import', model: 'dsh-linux-import' })
  assert.deepEqual(assistant.data.stream, [])
  assert.ok(!events.some((event) => event.type === 'request/header' || event.type === 'session/end-seed'))
  assert.equal(events.at(-1).type, 'turn/end')
  assert.equal(events.at(-1).data.reason.kind, 'error')
  assert.equal(events.at(-1).data.reason.error.code, 'DSH_LINUX_IMPORT_NO_REPLY')
  const title = events.find((event) => event.type === 'session/title')
  assert.equal(title.data.title, 'A useful title')
  assert.deepEqual(title.data.source, { kind: 'user' })
  assert.ok(!events.some((event) => event.type === 'session/end-seed'))
})

test('the generated seed passes DSH validation', () => {
  const events = buildSessionEvents({ ...conversation, turns: [conversation.turns[0]] }, { createId })
  const id = importedSessionId(conversation.source, conversation.id)
  assert.doesNotThrow(() => validateSessionLog({ version: SESSION_FORMAT_VERSION, id, createdAt: events[0].time, cwd: conversation.cwd, isSeeded: false }, events))
})

test('a conversation with no user turns is refused', () => {
  assert.throws(() => buildSessionEvents({ ...conversation, turns: [] }, { createId }), /no user turns/)
})

test('tool transcripts are read-only text and disclose byte truncation', () => {
  const block = toolTranscript({ source: 'claude-code', name: 'bash', input: 'x'.repeat(32_789), output: 'done', status: 'completed' })
  assert.equal(block.type, 'text')
  assert.match(block.text, /Imported tool activity from claude-code: bash/)
  assert.match(block.text, /\[truncated at 32768 bytes\]/)
  assert.match(block.text, /done/)
  assert.ok(!('id' in block) && !('name' in block))
})

test('source identity is deterministic, namespaced and UUID v5 shaped', () => {
  const a = importedSessionId('claude-code', 'abc')
  assert.equal(a, importedSessionId('claude-code', 'abc'))
  assert.notEqual(a, importedSessionId('opencode', 'abc'))
  assert.notEqual(a, importedSessionId('claude-code', 'def'))
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

function harness({ existing = [], ledgered = [], loadConversation } = {}) {
  const stored = new Map(existing.map((entry) => [entry.header.id, entry]))
  const ledger = new Set(ledgered)
  const workspaces = []
  const operations = []
  const key = (source, id) => `${source}:${id}`
  const persistence = {
    async stat(id) { const entry = stored.get(id); return entry ? { header: entry.header, revision: '1' } : undefined },
    async create(header) {
      if (stored.has(header.id)) {
        const error = new Error('already exists')
        error.name = 'SessionAlreadyExistsError'
        throw error
      }
      const entry = { header, events: [], flushed: false, closed: false }
      stored.set(header.id, entry)
      return {
        async append(events) { entry.events.push(...events); operations.push(`append:${header.id}`) },
        async flush() { entry.flushed = true; operations.push(`flush:${header.id}`) },
        async close() { entry.closed = true; operations.push(`close:${header.id}`) },
      }
    },
    async open(id) {
      const entry = stored.get(id)
      return { async read() { return { events: entry.events, eventState: 'owned' } }, async close() {} }
    },
  }
  const workspaceRegistry = {
    list() { return workspaces },
    async create(cwd) {
      let workspace = workspaces.find((item) => item.cwd === cwd)
      if (!workspace) {
        workspace = { cwd, sessionIds: [], async attachSession(id) { this.sessionIds.push(id); operations.push(`attach:${id}`) } }
        workspaces.push(workspace)
      }
      return workspace
    },
  }
  // dsh's session layer: restoring an agent on stored data and disposing it
  // writes the session list's title row.
  const sessionData = { async open(id) { return { id, events: stored.get(id).events.length } } }
  const agents = {
    async createFromData(data, { mode }) {
      assert.equal(mode, 'restore')
      return { async dispose() { operations.push(`index:${data.id}:${data.events}`) } }
    },
  }
  return {
    stored, workspaces, operations,
    deps: {
      env: {}, persistence, sessionData, agents, workspaceRegistry,
      loadConversation: loadConversation ?? (async ({ source, id }) => ({ ...conversation, source, id, cwd: `/tmp/${id}`, turns: [conversation.turns[0]] })),
      ledger: {
        async has(source, id) { return ledger.has(key(source, id)) },
        async record({ source, id, sessionId }) { ledger.add(key(source, id)); operations.push(`ledger:${sessionId}`) },
      },
    },
  }
}

test('cold writes flush and close before attachment and ledger, and failures do not stop later sessions', async () => {
  const h = harness({
    loadConversation: async ({ source, id }) => {
      if (id === 'bad') throw new Error('broken transcript')
      return { ...conversation, source, id, cwd: `/tmp/${id}`, turns: [conversation.turns[0]] }
    },
  })
  const selections = [{ source: 'claude-code', id: 'a' }, { source: 'claude-code', id: 'bad' }, { source: 'opencode', id: 'b' }]
  const result = await importConversations(h.deps, selections)
  assert.deepEqual(result.imported.map((entry) => entry.id), ['a', 'b'])
  assert.deepEqual(result.failed, [{ source: 'claude-code', id: 'bad', error: 'broken transcript' }])
  assert.equal(h.stored.size, 2)
  for (const entry of result.imported) {
    const stored = h.stored.get(entry.sessionId)
    assert.equal(stored.flushed, true)
    assert.equal(stored.closed, true)
    assert.equal(stored.header.cwd, `/tmp/${entry.id}`)
    assert.deepEqual(Object.keys(stored.header).sort(), ['createdAt', 'cwd', 'id', 'isSeeded', 'version'])
    const id = entry.sessionId
    assert.ok(h.operations.indexOf(`flush:${id}`) < h.operations.indexOf(`attach:${id}`))
    assert.ok(h.operations.indexOf(`attach:${id}`) < h.operations.indexOf(`ledger:${id}`))
    const index = h.operations.findIndex((line) => line.startsWith(`index:${id}:`))
    assert.ok(h.operations.indexOf(`close:${id}`) < index, 'the title is indexed only after the whole history is stored')
    assert.notEqual(h.operations[index], `index:${id}:0`)
    assert.ok(index < h.operations.indexOf(`attach:${id}`))
  }
})

test('an abort while indexing the title stops the import before the ledger, keeping the stored history for recovery', async () => {
  const h = harness()
  const controller = new AbortController()
  h.deps.agents.createFromData = async () => { controller.abort(new Error('app quitting')); throw new Error('aborted') }
  await assert.rejects(importConversations(h.deps, [{ source: 'claude-code', id: 'quit' }], { signal: controller.signal }), /app quitting/)
  const id = importedSessionId('claude-code', 'quit')
  assert.equal(h.stored.get(id).flushed, true)
  assert.equal(await h.deps.ledger.has('claude-code', 'quit', id), false)
})

test('a failed title index still imports the stored history, with a warning', async () => {
  const h = harness()
  h.deps.agents.createFromData = async () => { throw new Error('no agent factory') }
  const result = await importConversations(h.deps, [{ source: 'claude-code', id: 'untitled' }])
  const id = importedSessionId('claude-code', 'untitled')
  assert.deepEqual(result.imported, [{ source: 'claude-code', id: 'untitled', sessionId: id }])
  assert.equal(h.stored.get(id).flushed, true)
  assert.ok(h.stored.get(id).events.length > 0)
  assert.equal(await h.deps.ledger.has('claude-code', 'untitled', id), true)
  assert.match(result.warnings[0].warning, /without a title.*no agent factory/)
})

test('an existing unledgered session is recovered without rewriting its events', async () => {
  const id = importedSessionId('claude-code', 'recover')
  const header = { version: SESSION_FORMAT_VERSION, id, createdAt: 1_000, cwd: '/tmp/recover', isSeeded: false }
  const events = seedEvents()
  const h = harness({ existing: [{ header, events }] })
  const result = await importConversations(h.deps, [{ source: 'claude-code', id: 'recover' }])
  assert.deepEqual(result.recovered, [{ source: 'claude-code', id: 'recover', sessionId: id }])
  assert.deepEqual(h.stored.get(id).events, events)
  assert.deepEqual(h.workspaces[0].sessionIds, [id])
  assert.ok(!h.operations.some((line) => line.startsWith('append:')))
  assert.ok(h.operations.includes(`index:${id}:${events.length}`), 'a recovered session gets its title row too')
})

test('an empty partial write is rejected instead of recovered and ledgered', async () => {
  const id = importedSessionId('claude-code', 'partial')
  const header = { version: SESSION_FORMAT_VERSION, id, createdAt: 1_000, cwd: '/tmp/partial', isSeeded: false }
  const h = harness({ existing: [{ header, events: [] }] })
  const result = await importConversations(h.deps, [{ source: 'claude-code', id: 'partial' }])
  assert.equal(result.recovered.length, 0)
  assert.equal(result.duplicates.length, 0)
  assert.match(result.failed[0].error, /complete imported history/)
  assert.equal(await h.deps.ledger.has('claude-code', 'partial', id), false)
  assert.equal(h.workspaces.length, 0)
})

test('a ledgered duplicate is reported without attachment or another write', async () => {
  const id = importedSessionId('claude-code', 'done')
  const header = { version: SESSION_FORMAT_VERSION, id, createdAt: 1_000, cwd: '/tmp/done', isSeeded: false }
  const h = harness({ existing: [{ header, events: seedEvents() }], ledgered: ['claude-code:done'] })
  const result = await importConversations(h.deps, [{ source: 'claude-code', id: 'done' }])
  assert.deepEqual(result.duplicates, [{ source: 'claude-code', id: 'done', sessionId: id }])
  assert.equal(h.workspaces.length, 0)
  assert.equal(h.operations.length, 0)
})

test('an already-exists race between stat and create enters recovery', async () => {
  const id = importedSessionId('claude-code', 'race')
  const header = { version: SESSION_FORMAT_VERSION, id, createdAt: 1_000, cwd: '/tmp/race', isSeeded: false }
  const h = harness({ existing: [{ header, events: seedEvents() }] })
  let checks = 0
  h.deps.persistence.stat = async () => ++checks === 1 ? undefined : { header, revision: '1' }
  h.deps.persistence.create = async () => {
    const error = new Error('another writer won')
    error.name = 'SessionAlreadyExistsError'
    throw error
  }
  const result = await importConversations(h.deps, [{ source: 'claude-code', id: 'race' }])
  assert.deepEqual(result.recovered, [{ source: 'claude-code', id: 'race', sessionId: id }])
  assert.deepEqual(result.failed, [])
})

test('a failed flush still closes the handle and is reported per session', async () => {
  const h = harness()
  const originalCreate = h.deps.persistence.create
  h.deps.persistence.create = async (header) => {
    const handle = await originalCreate(header)
    return { ...handle, async flush() { throw new Error('disk full') } }
  }
  const result = await importConversations(h.deps, [{ source: 'claude-code', id: 'flush-fails' }])
  assert.deepEqual(result.failed, [{ source: 'claude-code', id: 'flush-fails', error: 'disk full' }])
  const id = importedSessionId('claude-code', 'flush-fails')
  assert.equal(h.stored.get(id).closed, true)
  assert.equal(h.workspaces.length, 0)
})
