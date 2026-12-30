import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

async function loadClient({ fetchImpl } = {}) {
  let factory
  const context = {
    document: { baseURI: 'http://localhost/', head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    URL,
    console: { ...console, error: console.error },
    setTimeout, clearTimeout, TextDecoder,
    window: { __ModuleLoader__: { load(definition) { factory = definition.factory } } },
    fetch: fetchImpl ?? (async () => new Response(JSON.stringify({ saved: true }), { status: 200 })),
    __DSH_TRANSPORT__: fetchImpl === undefined ? undefined : { fetch: fetchImpl },
  }
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), context)
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
  }
  const primitives = new Proxy({}, { get: () => () => {} })
  return factory((id) => {
    if (id === 'react') return React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected module ${id}`)
  })
}

test('client manifest depends on the approval UI for its factory slot', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-approval'))
})

test('client registers a composer chain entry that owns tool approvals', async () => {
  const module = await loadClient()
  const registrations = []
  const locales = []
  const ctx = {
    logger: { warn() {} },
    locale: { register: (name, dictionaries) => { locales.push({ name, dictionaries }) } },
    remote: { workspaceFiles: { readBytes: async () => ({ ok: false, error: { message: 'unused' } }) } },
    slots: {
      inject(_name, callback) { return callback() },
      register(config, component) { registrations.push({ config, component }); return () => {} },
    },
    sessions: { async refresh() {}, list: { getSnapshot: () => ({ byId: {} }) } },
  }
  await module.apply(ctx)
  const entry = registrations.find(({ config }) => config.name === 'conversation.composer')
  assert.ok(entry)
  assert.equal(entry.config.priority, 0)
  assert.equal(entry.config.locale, module._APPROVAL_SESSION_NS)
  assert.equal(entry.component, module._SessionApprovalPanel)
  assert.ok(locales.some(({ name, dictionaries }) => name === module._APPROVAL_SESSION_NS && dictionaries.zh && dictionaries.en))
  const approval = { kind: 'approval', answer() {} }
  const question = { kind: 'question', answer() {} }
  assert.equal(entry.config.select({ pendingInteraction: approval }), approval)
  assert.equal(entry.config.select({ pendingInteraction: question }), null)
  assert.equal(entry.config.select({}), null)
  const injected = entry.config.inject('session-1')
  assert.equal(typeof injected.resolveText, 'function')
  assert.equal(typeof injected.rememberSession, 'function')
})

test('approval card remembers an allow or reject choice for the session and still answers once', async () => {
  const module = await loadClient()
  const answers = []
  const remembered = []
  const approval = {
    key: 'approval:1', kind: 'approval', toolName: 'mcp__notion__notion-update-page',
    reason: 'Connector "notion" wants to run notion-update-page', callId: 'call-1', answerable: true,
    answer: async (outcome) => { answers.push(outcome) },
  }
  const props = {
    matched: approval,
    resolveText: (entry) => entry.en,
    t: (key, params) => key === 'escalation' ? `Tool ${params.toolName} requests privileged execution` : `${key}`,
    renderFactorySlot: (name, input) => ({ name, input }),
    rememberSession: async (...args) => { remembered.push(args) },
  }
  const rendered = module._SessionApprovalPanel(props)
  assert.equal(rendered.name, 'conversation.approval.card')
  const input = rendered.input
  assert.equal(input.requestKey, 'approval:1')
  assert.equal(input.title, approval.reason)
  assert.equal(input.description, 'remember.tool')
  assert.equal(input.callId, 'call-1')
  assert.equal(input.canAnswer(), true)
  await input.onAllow()
  assert.deepEqual(answers, ['allowed-once'])
  await input.remember.onAllow()
  assert.deepEqual(remembered.at(-1), [approval.toolName, approval.reason, 'call-1', 'allow'])
  assert.deepEqual(answers, ['allowed-once', 'allowed-once'])
  await input.remember.onReject()
  assert.deepEqual(remembered.at(-1), [approval.toolName, approval.reason, 'call-1', 'reject'])
  assert.deepEqual(answers, ['allowed-once', 'allowed-once', 'rejected'])

  // Non-connector tools use call-scoped copy, displayReason wins for the title,
  // and a failed save leaves the card open instead of answering.
  const shell = { ...approval, toolName: 'bash', reason: 'kubectl-guard: could not parse', displayReason: { en: 'localized' } }
  const shellInput = module._SessionApprovalPanel({
    ...props, matched: shell, resolveText: () => 'LOCALIZED',
    rememberSession: async () => { throw new Error('route down') },
  }).input
  assert.equal(shellInput.title, 'LOCALIZED')
  assert.equal(shellInput.description, 'remember.call')
  const before = answers.length
  await assert.rejects(shellInput.remember.onAllow(), /route down/)
  assert.equal(answers.length, before, 'a failed remember must leave the card open instead of answering')

  // A non-MCP approval with no reason or no call id cannot be scoped safely, so
  // the one-shot card (no remember checkbox or remember copy) is used.
  const reasonless = { ...approval, toolName: 'bash', reason: undefined }
  const reasonlessInput = module._SessionApprovalPanel({ ...props, matched: reasonless }).input
  assert.equal(reasonlessInput.remember, undefined)
  assert.equal(reasonlessInput.description, undefined)
  assert.equal(reasonlessInput.title, 'Tool bash requests privileged execution')
  assert.equal(module._SessionApprovalPanel({ ...props, matched: { ...shell, callId: undefined } }).input.remember, undefined)
  for (const toolName of ['github_push', 'github_create_pull_request']) {
    const handoff = module._SessionApprovalPanel({ ...props, matched: { ...shell, toolName } }).input
    assert.equal(handoff.remember, undefined, toolName)
    assert.equal(handoff.description, undefined, toolName)
  }
})

test('session allow API posts the chosen decision to the host route', async () => {
  const calls = []
  const module = await loadClient({
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return new Response(JSON.stringify({ saved: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  await module._createSessionAllowApi().remember('s1', 'mcp__notion__notion-update-page', 'preview', 'call-1', 'allow')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `http://localhost${module._APPROVAL_SESSION_PATH}`)
  assert.equal(calls[0].options.method, 'POST')
  assert.equal(calls[0].options.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    sessionId: 's1', toolName: 'mcp__notion__notion-update-page', reason: 'preview', callId: 'call-1', decision: 'allow',
  })

  const malformed = await loadClient({
    fetchImpl: async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  await assert.rejects(malformed._createSessionAllowApi().remember('s1', 'mcp__notion__notion-update-page', 'preview', 'call-1', 'allow'), /not saved/)
})
