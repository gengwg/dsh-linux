import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SESSION_ALLOW_PATH, grantKey, createSessionAllowStore, createSessionAllowFetch, apply,
} from '../src/session-allow.js'

const jsonRequest = (body, { method = 'POST', type = 'application/json' } = {}) => new Request(`http://localhost${SESSION_ALLOW_PATH}`, {
  method,
  headers: { 'content-type': type },
  body: typeof body === 'string' ? body : JSON.stringify(body),
})
const responseJson = async (response) => ({ status: response.status, body: await response.json() })

test('grantKey: connector tools are scoped to the tool, other tools include the ask reason', () => {
  assert.equal(grantKey('mcp__notion__notion-update-page', 'preview 1'), 'tool:mcp__notion__notion-update-page')
  assert.equal(grantKey('mcp__notion__notion-update-page', 'preview 2'), 'tool:mcp__notion__notion-update-page')
  assert.notEqual(grantKey('bash', 'kubectl-guard: reason A'), grantKey('bash', 'kubectl-guard: reason B'))
  assert.notEqual(grantKey('bash', 'same'), grantKey('pwsh', 'same'))
  assert.equal(grantKey('bash', undefined), 'reason:bash\u0000')
})

test('store: grants are session-scoped, reversible, and support allow or reject', () => {
  const store = createSessionAllowStore()
  const a = { id: 'a' }
  const b = { id: 'b' }
  assert.equal(store.decisionFor(a, 'mcp__notion__notion-update-page', 'one'), undefined)
  store.remember(a, 'mcp__notion__notion-update-page', 'one', 'allow')
  assert.equal(store.decisionFor(a, 'mcp__notion__notion-update-page', 'different preview'), 'allow')
  assert.equal(store.decisionFor(a, 'mcp__notion__notion-create-pages', 'different preview'), undefined)
  assert.equal(store.decisionFor(b, 'mcp__notion__notion-update-page', 'one'), undefined)
  // A later opposite choice replaces the earlier one for the same key.
  store.remember(a, 'mcp__notion__notion-update-page', 'two', 'reject')
  assert.equal(store.decisionFor(a, 'mcp__notion__notion-update-page', 'another'), 'reject')
  // Non-MCP tools match the ask reason exactly.
  store.remember(a, 'bash', 'kubectl-guard: could not parse', 'allow')
  assert.equal(store.decisionFor(a, 'bash', 'kubectl-guard: could not parse'), 'allow')
  assert.equal(store.decisionFor(a, 'bash', 'kubectl-guard: writes to ctx#1'), undefined)
  store.forget(a)
  assert.equal(store.decisionFor(a, 'mcp__notion__notion-update-page', 'two'), undefined)
})

test('route: saves a grant for a live session and refuses invalid requests', async () => {
  const store = createSessionAllowStore()
  const session = { id: 's1' }
  const sessions = { get: (id) => (id === 's1' ? session : undefined) }
  const fetch = createSessionAllowFetch({ sessions, store })

  const saved = await responseJson(await fetch(jsonRequest({
    sessionId: 's1', toolName: 'mcp__notion__notion-update-page', reason: 'preview', decision: 'allow',
  })))
  assert.deepEqual(saved, { status: 200, body: { saved: true, decision: 'allow', scope: 'tool' } })
  assert.equal(store.decisionFor(session, 'mcp__notion__notion-update-page', 'other'), 'allow')

  const reasoned = await responseJson(await fetch(jsonRequest({
    sessionId: 's1', toolName: 'bash', reason: 'kubectl-guard: could not parse', decision: 'reject',
  })))
  assert.deepEqual(reasoned, { status: 200, body: { saved: true, decision: 'reject', scope: 'reason' } })
  assert.equal(store.decisionFor(session, 'bash', 'kubectl-guard: could not parse'), 'reject')

  assert.equal((await fetch(new Request(`http://localhost${SESSION_ALLOW_PATH}`))).status, 405)
  assert.equal((await fetch(new Request('http://localhost/api/dsh-linux-other', { method: 'POST' }))).status, 404)
  assert.equal((await fetch(jsonRequest({ sessionId: 'missing', toolName: 'mcp__notion__notion-update-page', decision: 'allow' }))).status, 404)
  assert.equal((await fetch(jsonRequest({ sessionId: 's1', toolName: '', decision: 'allow' }))).status, 400)
  assert.equal((await fetch(jsonRequest({ sessionId: 's1', toolName: 'bash', decision: 'allow' }))).status, 400)
  assert.equal((await fetch(jsonRequest({ sessionId: 's1', toolName: 'bash', reason: '   ', decision: 'allow' }))).status, 400)
  assert.equal((await fetch(jsonRequest({ sessionId: 's1', toolName: 'mcp__notion__notion-update-page', reason: '', decision: 'allow' }))).status, 200)
  assert.equal((await fetch(jsonRequest({ sessionId: 's1', toolName: 'bash', decision: 'maybe' }))).status, 400)
  assert.equal((await fetch(jsonRequest({ sessionId: 's1', toolName: 'bash', decision: 'allow', reason: 'x'.repeat(10_001) }))).status, 400)
  assert.equal((await fetch(jsonRequest({ sessionId: 's1', toolName: 'bash', decision: 'allow' }, { type: 'text/plain' }))).status, 415)
  assert.equal((await fetch(jsonRequest('{'))).status, 400)

  const unavailable = createSessionAllowFetch({ sessions, store, hasApproval: () => false })
  assert.deepEqual(await responseJson(await unavailable(jsonRequest({
    sessionId: 's1', toolName: 'mcp__notion__notion-update-page', decision: 'allow',
  }))), { status: 503, body: { error: 'approval service is unavailable' } })
})

test('apply: remembers both decisions for the matching session before the remote answerer runs', async () => {
  const session = { id: 's1' }
  const other = { id: 's2' }
  const routes = []
  let listener
  let listenerOptions
  let policy = 'ask'
  const events = new Map()
  const ctx = {
    sessions: { get: (id) => (id === 's1' ? session : id === 's2' ? other : undefined) },
    connection: { fetch: { register: (options) => { routes.push(options); return () => {} } } },
    approval: { effectivePolicy: () => policy },
    effect: (effect) => effect(),
    on: (event, fn, options) => {
      if (event === 'approval/request') { listener = fn; listenerOptions = options; return () => { listener = undefined } }
      events.set(event, fn)
      return () => {}
    },
  }
  apply(ctx)
  assert.equal(listenerOptions.prepend, true)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, SESSION_ALLOW_PATH)

  const next = async () => 'remote-answerer'
  assert.equal(await listener({ agent: { session }, toolName: 'mcp__notion__notion-update-page', reason: 'one' }, next), 'remote-answerer')
  await routes[0].fetch(jsonRequest({
    sessionId: 's1', toolName: 'mcp__notion__notion-update-page', reason: 'one', decision: 'allow',
  }))
  assert.equal(await listener({ agent: { session }, toolName: 'mcp__notion__notion-update-page', reason: 'two' }, next), 'allowed-once')
  assert.equal(await listener({ agent: { session: other }, toolName: 'mcp__notion__notion-update-page', reason: 'one' }, next), 'remote-answerer')
  assert.equal(await listener({ toolName: 'mcp__notion__notion-update-page' }, next), 'remote-answerer')
  policy = 'never'
  assert.equal(await listener({ agent: { session }, toolName: 'mcp__notion__notion-update-page', reason: 'two' }, next), 'remote-answerer')
  const approval = ctx.approval
  delete ctx.approval
  assert.equal(await listener({ agent: { session }, toolName: 'mcp__notion__notion-update-page', reason: 'two' }, next), 'remote-answerer')
  ctx.approval = approval
  policy = 'ask'

  await routes[0].fetch(jsonRequest({
    sessionId: 's1', toolName: 'mcp__notion__notion-update-page', reason: 'two', decision: 'reject',
  }))
  assert.equal(await listener({ agent: { session }, toolName: 'mcp__notion__notion-update-page', reason: 'three' }, next), 'rejected')

  // Session disposal drops its grants; another live Session still consults the answerer.
  events.get('session/disposed')(session)
  assert.equal(await listener({ agent: { session }, toolName: 'mcp__notion__notion-update-page', reason: 'three' }, next), 'remote-answerer')
})
