import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finishQueuedImports, importLedger, queueImports, readImportStore } from '../src/agent-session-import/store.js'
import { createImportRunner, registerImportRoutes } from '../src/agent-session-import/index.js'

const ID = '11111111-1111-4111-8111-111111111111'
const ID2 = '22222222-2222-4222-8222-222222222222'
const noOpenCode = async () => { const error = new Error('not installed'); error.code = 'ENOENT'; throw error }
function home(t) {
  const value = mkdtempSync(join(tmpdir(), 'session-import-host-'))
  t.after(() => rmSync(value, { recursive: true, force: true }))
  return value
}
function envFor(home) {
  mkdirSync(join(home, '.config/dsh-linux'), { recursive: true })
  return { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
}
function putClaude(home, id = ID) {
  const dir = join(home, '.claude/projects/project')
  mkdirSync(dir, { recursive: true })
  const rows = [
    { type: 'user', uuid: 'u1', timestamp: '2026-01-01T00:00:00.000Z', cwd: home, message: { role: 'user', content: 'import me' } },
    { type: 'assistant', uuid: 'a1', timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'imported answer' }] } },
  ]
  writeFileSync(join(dir, `${id}.jsonl`), `${rows.map(JSON.stringify).join('\n')}\n`)
}
function persistence() {
  const stored = new Map()
  return {
    stored,
    async stat(id) { const value = stored.get(id); return value ? { header: value.header, revision: '1' } : undefined },
    async create(header) {
      if (stored.has(header.id)) { const error = new Error('exists'); error.name = 'SessionAlreadyExistsError'; throw error }
      const value = { header, events: [] }
      stored.set(header.id, value)
      return { async append(events) { value.events.push(...events) }, async flush() { value.flushed = true }, async close() { value.closed = true } }
    },
    async open(id) {
      const value = stored.get(id)
      return { async read() { return { events: value.events, eventState: 'owned' } }, async close() {} }
    },
  }
}
// dsh's session layer: an agent restored on stored data indexes its title on dispose.
function layer(store) {
  const indexed = []
  return {
    persistence: store,
    sessionData: { async open(id) { return { id } } },
    agents: { async createFromData(data) { return { async dispose() { indexed.push(data.id) } } } },
    indexed,
  }
}
function workspaceRegistry() {
  const workspaces = []
  return {
    workspaces,
    list() { return workspaces },
    async create(cwd) {
      let workspace = workspaces.find((item) => item.cwd === cwd)
      if (!workspace) { workspace = { cwd, sessionIds: [], async attachSession(id) { this.sessionIds.push(id) } }; workspaces.push(workspace) }
      return workspace
    },
  }
}
const post = (selections) => new Request('http://localhost/api/dsh-linux-session-import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selections }) })

test('settings queue and ledger preserve unrelated configuration and finish attempted entries', async (t) => {
  const h = home(t)
  const env = envFor(h)
  writeFileSync(join(h, '.config/dsh-linux/settings.json'), JSON.stringify({ providers: ['deepseek'], sessionImportQueue: [{ source: 'claude-code', id: 'keep' }] }))
  queueImports(env, [{ source: 'claude-code', id: 'a' }, { source: 'claude-code', id: 'a' }, { source: 'opencode', id: 'b' }])
  assert.equal(readImportStore(env).queue.length, 3)
  const ledger = importLedger(env)
  assert.equal(await ledger.has('claude-code', 'a', 'session-a'), false)
  await ledger.record({ source: 'claude-code', id: 'a', sessionId: 'session-a' })
  assert.equal(await ledger.has('claude-code', 'a', 'session-a'), true)
  const result = { imported: [], recovered: [], duplicates: [], failed: [{ source: 'claude-code', id: 'a', error: 'safe diagnostic' }], warnings: [] }
  finishQueuedImports(env, [{ source: 'claude-code', id: 'a' }, { source: 'opencode', id: 'b' }], result)
  const store = readImportStore(env)
  assert.deepEqual(store.queue, [{ source: 'claude-code', id: 'keep' }])
  assert.equal(store.status.failed[0].error, 'safe diagnostic')
  assert.deepEqual(JSON.parse(readFileSync(join(h, '.config/dsh-linux/settings.json'), 'utf8')).providers, ['deepseek'])
})

test('runner discovers, imports and deduplicates through real source selection', async (t) => {
  const h = home(t)
  const env = envFor(h)
  putClaude(h)
  const store = persistence()
  const workspaces = workspaceRegistry()
  const storage = layer(store)
  const runner = createImportRunner({ env, exec: noOpenCode, ...storage, workspaceRegistry: workspaces })
  const snapshot = await runner.snapshot()
  assert.equal(snapshot.sessions[0].id, ID)
  assert.equal(snapshot.active, false)
  const response = await runner.fetch(post([{ source: 'claude-code', id: ID }]))
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.imported.length, 1)
  assert.equal(store.stored.size, 1)
  assert.deepEqual(storage.indexed, [result.imported[0].sessionId])
  assert.equal(workspaces.workspaces[0].sessionIds.length, 1)
  const duplicate = await (await runner.fetch(post([{ source: 'claude-code', id: ID }]))).json()
  assert.equal(duplicate.duplicates.length, 1)
  assert.equal(store.stored.size, 1)
  const stale = await runner.fetch(post([{ source: 'claude-code', id: 'missing' }]))
  assert.equal(stale.status, 400)
  await runner.dispose()
})

test('route rejects malformed and oversized requests before discovery or import', async (t) => {
  const h = home(t)
  const runner = createImportRunner({ env: envFor(h), exec: noOpenCode, ...layer(persistence()) })
  const malformed = await runner.fetch(new Request('http://localhost/api/dsh-linux-session-import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' }))
  assert.equal(malformed.status, 400)
  const oversized = await runner.fetch(new Request('http://localhost/api/dsh-linux-session-import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: `{"selections":"${'x'.repeat(65_537)}"}` }))
  assert.equal(oversized.status, 413)
  const limits = await runner.fetch(new Request('http://localhost/api/dsh-linux-session-import/limits'))
  assert.equal(limits.status, 200)
  assert.equal((await limits.json()).maxSelection, 100)
  await runner.dispose()
})

test('one import slot returns busy without starting a second conversion', async (t) => {
  const h = home(t)
  const env = envFor(h)
  putClaude(h)
  let release
  const waiting = new Promise((resolve) => { release = resolve })
  const runner = createImportRunner({
    env, exec: noOpenCode, ...layer(persistence()),
    load: async () => { await waiting; return { source: 'claude-code', id: ID, title: 'held', cwd: h, turns: [{ time: 1, user: 'q', assistant: [{ type: 'text', text: 'a' }] }], warnings: [] } },
  })
  const first = runner.fetch(post([{ source: 'claude-code', id: ID }]))
  await new Promise((resolve) => setImmediate(resolve))
  const second = await runner.fetch(post([{ source: 'claude-code', id: ID }]))
  assert.equal(second.status, 409)
  release()
  assert.equal((await first).status, 200)
  await runner.dispose()
})

test('failed queued attempts are cleared and reported rather than retried forever', async (t) => {
  const h = home(t)
  const env = envFor(h)
  queueImports(env, [{ source: 'claude-code', id: 'gone' }])
  const runner = createImportRunner({ env, exec: noOpenCode, ...layer(persistence()) })
  await runner.start()
  const store = readImportStore(env)
  assert.deepEqual(store.queue, [])
  assert.match(store.status.failed[0].error, /no longer available/)
  await runner.dispose()
})

test('a queue is resolved with one discovery and reports each missing entry', async (t) => {
  const h = home(t)
  const env = envFor(h)
  putClaude(h, ID)
  putClaude(h, ID2)
  const gone = '33333333-3333-4333-8333-333333333333'
  const queue = [ID, gone, ID2].map((id) => ({ source: 'claude-code', id }))
  queueImports(env, queue)
  let discoveries = 0
  const runner = createImportRunner({ env, exec: () => { discoveries++; return noOpenCode() }, ...layer(persistence()) })
  const result = await runner.run(queue, { queued: true })
  assert.deepEqual(result.imported.map((entry) => entry.id), [ID, ID2])
  assert.deepEqual(result.failed.map((entry) => entry.id), [gone])
  assert.equal(discoveries, 1)
})

test('late workspace activation attaches sessions imported before the service existed', async (t) => {
  const h = home(t)
  const env = envFor(h)
  putClaude(h)
  const runner = createImportRunner({ env, exec: noOpenCode, ...layer(persistence()) })
  const response = await runner.fetch(post([{ source: 'claude-code', id: ID }]))
  assert.equal(response.status, 200)
  const imported = (await response.json()).imported[0]
  const workspaces = workspaceRegistry()
  await runner.setWorkspaceRegistry(workspaces)
  assert.deepEqual(workspaces.workspaces[0].sessionIds, [imported.sessionId])
  await runner.dispose()
})

test('shutdown preserves queued selections that were not completed', async (t) => {
  const h = home(t)
  const env = envFor(h)
  putClaude(h)
  putClaude(h, ID2)
  queueImports(env, [{ source: 'claude-code', id: ID }, { source: 'claude-code', id: ID2 }])
  const runner = createImportRunner({
    env, exec: noOpenCode, ...layer(persistence()),
    load: async ({ source, id }) => {
      await new Promise((resolve) => setTimeout(resolve, 25))
      return { source, id, title: id, cwd: h, turns: [{ time: 1, user: 'q', assistant: [{ type: 'text', text: 'a' }] }], warnings: [] }
    },
  })
  const starting = runner.start()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await runner.dispose()
  await starting
  assert.deepEqual(readImportStore(env).queue.map((entry) => entry.id), [ID, ID2])
})

test('an already-active workspace service still backfills a headless import', async (t) => {
  const h = home(t)
  const env = envFor(h)
  putClaude(h)
  const store = persistence()
  const first = createImportRunner({ env, exec: noOpenCode, ...layer(store) })
  const response = await first.fetch(post([{ source: 'claude-code', id: ID }]))
  const imported = (await response.json()).imported[0]
  await first.dispose()
  const workspaces = workspaceRegistry()
  const second = createImportRunner({ env, exec: noOpenCode, ...layer(store), workspaceRegistry: workspaces })
  await second.setWorkspaceRegistry(workspaces)
  assert.deepEqual(workspaces.workspaces[0].sessionIds, [imported.sessionId])
  await second.dispose()
})

test('recovery isolates a bad entry and continues with later sessions', async (t) => {
  const h = home(t)
  const env = envFor(h)
  putClaude(h)
  putClaude(h, ID2)
  const store = persistence()
  const runner = createImportRunner({ env, exec: noOpenCode, ...layer(store) })
  const result = await (await runner.fetch(post([{ source: 'claude-code', id: ID }, { source: 'claude-code', id: ID2 }]))).json()
  const [bad, good] = result.imported
  store.stored.get(bad.sessionId).header.cwd = '/missing'
  const workspaces = workspaceRegistry()
  const originalCreate = workspaces.create
  workspaces.create = async (cwd) => { if (cwd === '/missing') throw new Error('directory removed'); return originalCreate(cwd) }
  await runner.setWorkspaceRegistry(workspaces)
  assert.deepEqual(workspaces.workspaces.flatMap((workspace) => workspace.sessionIds), [good.sessionId])
  await runner.dispose()
})

test('route registration uses the exact owner-only connection surface', async () => {
  const registrations = []
  const runner = createImportRunner({ env: {}, exec: noOpenCode, ...layer(persistence()) })
  const ctx = { effect(callback) { return callback() }, connection: { fetch: { register(route) { registrations.push(route); return () => {} } } } }
  registerImportRoutes(ctx, runner)
  assert.deepEqual(registrations.map((route) => [route.path, route.methods, route.requestBody]), [
    ['/api/dsh-linux-session-import/limits', ['GET'], 'buffered'],
    ['/api/dsh-linux-session-import', ['GET', 'POST'], 'buffered'],
  ])
  await runner.dispose()
})
