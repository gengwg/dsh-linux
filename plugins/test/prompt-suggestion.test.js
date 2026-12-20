import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_PROMPT_SUGGESTION_SETTINGS, promptSuggestionSettings, promptSuggestionSettingsStatus,
  validatePromptSuggestionSettings, writePromptSuggestionSettings,
} from '../src/settings.js'
import {
  PROMPT_SUGGESTION_MIN_INTERVAL_MS, PROMPT_SUGGESTION_PATH, PROMPT_SUGGESTION_SETTINGS_PATH, apply as applyModule,
  buildPromptSuggestionTranscript, cleanHint, createPromptSuggestionFetch, createPromptSuggestionSettingsFetch,
  generatePromptSuggestion, resolveSuggestionRoute, suggestionSamples, systemInstruction,
} from '../src/prompt-suggestion.js'

const SETTINGS_PATH = PROMPT_SUGGESTION_SETTINGS_PATH
const jsonRequest = (path, body, { method = 'POST', type = 'application/json' } = {}) => new Request(`http://localhost${path}`, {
  method, headers: { 'content-type': type }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
})
const responseJson = async (response) => ({ status: response.status, body: await response.json() })

function home() {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-suggestion-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  return { dir, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

class FakeAssembler {
  constructor() { this.text = ''; this.finish = undefined }
  push(chunk) {
    if (chunk.type === 'text') this.text += chunk.text
    if (chunk.type === 'finish') this.finish = chunk.reason
  }
  blocks() { return [{ type: 'text', text: this.text }] }
}

const seams = {
  createUserMessage: (input) => ({ role: 'user', ...input }),
  BlockAssembler: FakeAssembler,
  extractTextContent: (blocks, { separator = ' ' } = {}) => blocks.map((block) => block.text ?? '').join(separator),
  deadline: (signal, timeoutMs, code) => {
    const timer = new AbortController()
    const id = timeoutMs > 0 ? setTimeout(() => timer.abort(Object.assign(new Error(code), { code })), timeoutMs) : undefined
    return {
      signal: signal === undefined ? timer.signal : AbortSignal.any([signal, timer.signal]),
      [Symbol.dispose]() { clearTimeout(id) },
    }
  },
}

function fakeLlm({ reply = '  - "run the tests"  ', finish = { kind: 'stop' }, beforeYield, fail } = {}) {
  const calls = { prepare: [], stream: [] }
  const llm = {
    async prepareCall(config, signal, configure) {
      calls.prepare.push({ config, signal })
      const controls = configure === undefined ? config : configure({ maxTokens: config.maxTokens }, { reasoning: { efforts: [{ id: 'low' }] } })
      const resolved = {
        provider: config.provider, model: config.model, maxTokens: config.maxTokens,
        ...controls.reasoningEffort === undefined ? {} : { reasoningEffort: controls.reasoningEffort },
      }
      return {
        config: resolved,
        stream(options) {
          calls.stream.push(options)
          return (async function* () {
            if (beforeYield) await beforeYield(options.signal)
            if (fail) throw fail
            if (reply !== '') yield { type: 'text', text: reply }
            yield { type: 'finish', reason: finish }
          })()
        },
      }
    },
  }
  return { calls, llm }
}

const userMessage = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'fix the failing tests' }] }
const assistantMessage = { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'Two tests still fail.' }] }
const toolMessage = { role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: 'TOOL-OUTPUT' }] }
const injectedMessage = { role: 'user', source: { kind: 'system-reminder' }, content: [{ type: 'text', text: 'INJECTED-CONTEXT' }] }
const session = {
  id: 's1',
  header: { cwd: '/work/proj' },
  deriveMessages: () => [userMessage, injectedMessage, toolMessage, assistantMessage],
  requestContext: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
}

test('prompt suggestion settings default off and round-trip without touching other settings', () => {
  const h = home()
  try {
    assert.deepEqual(DEFAULT_PROMPT_SUGGESTION_SETTINGS, { enabled: false })
    assert.deepEqual(promptSuggestionSettings(h.env), { enabled: false })
    assert.deepEqual(promptSuggestionSettingsStatus(h.env), { enabled: false, invalid: false })
    writePromptSuggestionSettings({ enabled: true }, h.env)
    assert.deepEqual(promptSuggestionSettings(h.env), { enabled: true })
    assert.deepEqual(promptSuggestionSettingsStatus(h.env), { enabled: true, invalid: false })
    assert.deepEqual(validatePromptSuggestionSettings({ enabled: false }), { enabled: false })
  } finally { h.cleanup() }
})

test('prompt suggestion settings reject malformed values and fail closed when stored data is invalid', async () => {
  const h = home()
  try {
    for (const invalid of [null, [], {}, { enabled: 'true' }, { enabled: true, extra: 1 }]) {
      assert.throws(() => validatePromptSuggestionSettings(invalid), /prompt suggestion/i)
    }
    writePromptSuggestionSettings({ enabled: true }, h.env)
    const original = promptSuggestionSettings(h.env)
    for (const invalid of [{}, { enabled: 'true' }, { enabled: false, extra: true }]) {
      const fetch = createPromptSuggestionSettingsFetch({ env: h.env })
      const result = await responseJson(await fetch(jsonRequest(SETTINGS_PATH, invalid, { method: 'PUT' })))
      assert.equal(result.status, 400, JSON.stringify(invalid))
      assert.deepEqual(promptSuggestionSettings(h.env), original)
    }
    const warnings = []
    // Write invalid stored JSON through the shared settings file directly.
    const { writeSettings } = await import('../src/settings.js')
    writeSettings({ promptSuggestion: { enabled: 'yes' } }, h.env)
    const status = promptSuggestionSettingsStatus(h.env, { onInvalid: (message) => warnings.push(message) })
    assert.equal(status.enabled, false)
    assert.equal(status.invalid, true)
    assert.match(warnings[0], /invalid prompt suggestion settings/i)
    assert.deepEqual(promptSuggestionSettings(h.env), { enabled: false })
  } finally { h.cleanup() }
})

test('settings route GET, PUT, method and body validation', async () => {
  const h = home()
  try {
    const fetch = createPromptSuggestionSettingsFetch({ env: h.env })
    assert.deepEqual(await responseJson(await fetch(jsonRequest(SETTINGS_PATH, undefined, { method: 'GET' }))), { status: 200, body: { enabled: false, invalid: false } })
    assert.deepEqual(await responseJson(await fetch(jsonRequest(SETTINGS_PATH, { enabled: true }, { method: 'PUT' }))), {
      status: 200, body: { saved: true, promptSuggestion: { enabled: true } },
    })
    assert.deepEqual(await responseJson(await fetch(jsonRequest(SETTINGS_PATH, undefined, { method: 'GET' }))), { status: 200, body: { enabled: true, invalid: false } })
    assert.equal((await fetch(jsonRequest(SETTINGS_PATH, '{}', { method: 'POST' }))).status, 405)
    assert.equal((await fetch(jsonRequest('/other', { enabled: true }, { method: 'PUT' }))).status, 404)
    assert.equal((await fetch(jsonRequest(SETTINGS_PATH, '{', { method: 'PUT' }))).status, 400)
    assert.equal((await fetch(jsonRequest(SETTINGS_PATH, JSON.stringify({ enabled: true }), { method: 'PUT', type: 'text/plain' }))).status, 415)
    assert.equal((await fetch(new Request(`http://localhost${SETTINGS_PATH}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, padding: 'x'.repeat(70000) }) }))).status, 413)
  } finally { h.cleanup() }
})

test('transcript keeps only recent human and assistant text', () => {
  const messages = [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] },
    { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }, { type: 'text', text: 'reply one' }] },
    { role: 'user', source: { kind: 'notice' }, content: [{ type: 'text', text: 'notice' }] },
    { role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: 'tool out' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'second' }] },
    { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'reply two' }] },
  ]
  assert.deepEqual(suggestionSamples(messages), [
    { role: 'user', text: 'first' }, { role: 'assistant', text: 'reply one' },
    { role: 'user', text: 'second' }, { role: 'assistant', text: 'reply two' },
  ])
  const transcript = buildPromptSuggestionTranscript(messages, { maxTurns: 1, maxInputBytes: 4096 })
  assert.match(transcript, /\[user\] second\n\[assistant\] reply two/)
  assert.doesNotMatch(transcript, /first|tool out|notice/)
  assert.ok(new TextEncoder().encode(buildPromptSuggestionTranscript(messages, { maxTurns: 3, maxInputBytes: 30 })).length <= 30)
  assert.deepEqual(resolveSuggestionRoute(session), { provider: 'deepseek-official', model: 'deepseek-flash' })
  assert.equal(resolveSuggestionRoute({ requestContext: () => undefined }), undefined)
})

test('cleanHint returns one clean line or empty for NONE and non-sendable output', () => {
  assert.equal(cleanHint('  - "run the tests"  '), 'run the tests')
  assert.equal(cleanHint('1) Check the build\nsecond line'), 'Check the build')
  assert.equal(cleanHint('NONE'), '')
  assert.equal(cleanHint('n/a'), '')
  assert.equal(cleanHint(''), '')
  assert.equal(cleanHint('x'.repeat(401)), '')
  assert.equal(cleanHint('abcdefghij', 4), 'abcd')
  assert.match(systemInstruction('/tmp/proj', 120), /NONE/)
  assert.match(systemInstruction('/tmp/proj', 120), /\/tmp\/proj/)
})

test('route suggestion uses the session model and never logs injected or tool text', async () => {
  const h = home()
  try {
    writePromptSuggestionSettings({ enabled: true }, h.env)
    const { calls, llm } = fakeLlm()
    const fetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: (id) => (id === 's1' ? session : undefined) }, llm, seams, logger: { warn() {} } })
    const result = await responseJson(await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' })))
    assert.deepEqual(result, { status: 200, body: { hint: 'run the tests' } })
    assert.deepEqual(calls.prepare[0].config, { provider: 'deepseek-official', model: 'deepseek-flash', maxTokens: 120 })
    const options = calls.stream[0]
    assert.equal(options.provider, 'deepseek-official')
    assert.equal(options.model, 'deepseek-flash')
    assert.equal(options.reasoningEffort, 'low')
    assert.equal(options.maxTokens, 120)
    assert.equal(options.sessionId, 's1')
    assert.equal(options.purpose, 'prompt-suggestion')
    assert.equal(options.tools, undefined)
    assert.match(options.system, /coding-assistant conversation/)
    assert.match(options.system, /\/work\/proj/)
    assert.match(options.system, /NONE/)
    assert.equal(options.messages.length, 1)
    assert.equal(options.messages[0].source.kind, 'dsh-linux-prompt-suggestion')
    const transcript = options.messages[0].content[0].text
    assert.equal(transcript, '[user] fix the failing tests\n[assistant] Two tests still fail.')
    assert.doesNotMatch(transcript, /TOOL-OUTPUT|INJECTED-CONTEXT/)
  } finally { h.cleanup() }
})

test('route is silent and spends no model call when disabled or without usable context', async () => {
  const h = home()
  try {
    const { calls, llm } = fakeLlm()
    const fetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => session }, llm, seams, logger: { warn() {} } })
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)
    assert.equal(calls.prepare.length, 0)

    writePromptSuggestionSettings({ enabled: true }, h.env)
    const noContext = { ...session, requestContext: () => undefined }
    const noContextFetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => noContext }, llm, seams, logger: { warn() {} } })
    assert.equal((await noContextFetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)
    assert.equal(calls.prepare.length, 0)

    const emptySession = { ...session, deriveMessages: () => [toolMessage] }
    const emptyFetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => emptySession }, llm, seams, logger: { warn() {} } })
    assert.equal((await emptyFetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)
    assert.equal(calls.prepare.length, 0)
  } finally { h.cleanup() }
})

test('route validates method, path, body and session before the model call', async () => {
  const h = home()
  try {
    writePromptSuggestionSettings({ enabled: true }, h.env)
    const { calls, llm } = fakeLlm()
    const fetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => undefined }, llm, seams, logger: { warn() {} } })
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, undefined, { method: 'GET' }))).status, 405)
    assert.equal((await fetch(jsonRequest('/other', { sessionId: 's1' }))).status, 404)
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, {}))).status, 400)
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: '' }))).status, 400)
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, '{'))).status, 400)
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, JSON.stringify({ sessionId: 's1' }), { type: 'text/plain' }))).status, 415)
    assert.equal((await fetch(new Request(`http://localhost${PROMPT_SUGGESTION_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 's1', padding: 'x'.repeat(5000) }) }))).status, 413)
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 404)
    assert.equal(calls.prepare.length, 0)
    writePromptSuggestionSettings({ enabled: true }, h.env)
    const okFetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => session }, llm, seams, logger: { warn() {} } })
    assert.equal((await okFetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 200)
    assert.equal(calls.prepare.length, 1)
  } finally { h.cleanup() }
})

test('route failures and unusable model output stay silent and bounded', async () => {
  const h = home()
  try {
    writePromptSuggestionSettings({ enabled: true }, h.env)
    const warnings = []
    const failFetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => session }, llm: fakeLlm({ fail: Object.assign(new Error('provider down'), { code: 'UPSTREAM_DOWN' }) }).llm, seams, logger: { warn: (message) => warnings.push(message) } })
    const failed = await failFetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))
    assert.equal(failed.status, 204)
    assert.match(warnings[0], /UPSTREAM_DOWN/)
    assert.doesNotMatch(warnings[0], /failing tests/)

    const noneFetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => session }, llm: fakeLlm({ reply: 'NONE' }).llm, seams, logger: { warn() {} } })
    assert.equal((await noneFetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)
    const toolFetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => session }, llm: fakeLlm({ reply: 'ignored', finish: { kind: 'tool-calls' } }).llm, seams, logger: { warn() {} } })
    assert.equal((await toolFetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)

    const result = await generatePromptSuggestion({ llm: fakeLlm({ reply: 'x' }).llm, seams }, {
      route: { provider: 'p', model: 'm' }, transcript: '[user] hi', sessionId: 's1', workspace: '', signal: undefined,
      limits: { ...{ maxTurns: 1, maxInputBytes: 4000, maxOutputTokens: 120, maxHintChars: 120, timeoutMs: 50 } },
    })
    assert.deepEqual(result, { ok: true, hint: 'x' })
  } finally { h.cleanup() }
})

test('one in-flight suggestion per session prevents duplicate auxiliary calls', async () => {
  const h = home()
  try {
    writePromptSuggestionSettings({ enabled: true }, h.env)
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const started = []
    let first = true
    const { calls, llm } = fakeLlm({
      beforeYield: async () => { started.push(1); if (first) { first = false; await gate } },
    })
    const fetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => session }, llm, seams, logger: { warn() {} } })
    const one = fetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))
    while (started.length === 0) await new Promise((resolve) => setTimeout(resolve, 1))
    const second = await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))
    assert.equal(second.status, 204)
    assert.equal(calls.prepare.length, 1)
    release()
    const firstResponse = await one
    assert.equal(firstResponse.status, 200)
    assert.deepEqual(await firstResponse.json(), { hint: 'run the tests' })
  } finally { h.cleanup() }
})

test('route drops a suggestion when the session or turn changes during generation', async () => {
  const h = home()
  try {
    writePromptSuggestionSettings({ enabled: true }, h.env)
    const list = [userMessage, assistantMessage]
    const mutable = { ...session, deriveMessages: () => list.slice() }
    const newTurn = fakeLlm({
      beforeYield: async () => {
        list.push({ id: 'm-new', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'new prompt' }] })
      },
    })
    const newTurnFetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => mutable }, agents: { get: () => ({ status: 'idle' }) }, llm: newTurn.llm, seams, logger: { warn() {} } })
    assert.equal((await newTurnFetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)

    let status = 'idle'
    const turnedRunning = fakeLlm({ beforeYield: async () => { status = 'running' } })
    const runningFetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => mutable }, agents: { get: () => ({ status }) }, llm: turnedRunning.llm, seams, logger: { warn() {} } })
    assert.equal((await runningFetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)

    let live = mutable
    const unloaded = fakeLlm({ beforeYield: async () => { live = undefined } })
    const unloadedFetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => live }, agents: { get: () => ({ status: 'idle' }) }, llm: unloaded.llm, seams, logger: { warn() {} } })
    assert.equal((await unloadedFetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)

    const runningBefore = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => mutable }, agents: { get: () => ({ status: 'running' }) }, llm: fakeLlm().llm, seams, logger: { warn() {} } })
    assert.equal((await runningBefore(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)
  } finally { h.cleanup() }
})

test('non-disposable deadline seam fails loudly', async () => {
  await assert.rejects(() => generatePromptSuggestion({
    llm: fakeLlm().llm,
    seams: { ...seams, deadline: () => ({ signal: new AbortController().signal }) },
  }, {
    route: { provider: 'p', model: 'm' }, transcript: '[user] hi', sessionId: 's1', workspace: '', signal: undefined,
  }), /non-disposable/)
})

test('per-session cooldown bounds repeated suggestion requests', async () => {
  const h = home()
  try {
    writePromptSuggestionSettings({ enabled: true }, h.env)
    let clock = 10_000
    const { calls, llm } = fakeLlm()
    const fetch = createPromptSuggestionFetch({ env: h.env, sessions: { get: () => session }, llm, seams, now: () => clock, logger: { warn() {} } })
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 200)
    clock += PROMPT_SUGGESTION_MIN_INTERVAL_MS - 1
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 204)
    assert.equal(calls.prepare.length, 1)
    clock += 1
    assert.equal((await fetch(jsonRequest(PROMPT_SUGGESTION_PATH, { sessionId: 's1' }))).status, 200)
    assert.equal(calls.prepare.length, 2)
  } finally { h.cleanup() }
})

test('apply registers and disposes both prompt suggestion routes', () => {
  const registrations = []
  const disposers = []
  const disposed = []
  const ctx = {
    logger: { warn() {} },
    llm: {},
    sessions: {},
    get() { return undefined },
    effect(setup) {
      const dispose = setup()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    connection: { fetch: { register(value) { registrations.push(value); return () => { disposed.push(value.path) } } } },
  }
  applyModule(ctx)
  const settingsRoute = registrations.find((route) => route.path === SETTINGS_PATH)
  const suggestionRoute = registrations.find((route) => route.path === PROMPT_SUGGESTION_PATH)
  assert.ok(settingsRoute && suggestionRoute)
  assert.deepEqual(settingsRoute.methods, ['GET', 'PUT'])
  assert.deepEqual(suggestionRoute.methods, ['POST'])
  assert.equal(settingsRoute.requestBody, 'buffered')
  assert.equal(suggestionRoute.requestBody, 'buffered')
  assert.equal(typeof settingsRoute.fetch, 'function')
  assert.equal(typeof suggestionRoute.fetch, 'function')
  for (const dispose of disposers) dispose()
  assert.deepEqual(disposed.sort(), [PROMPT_SUGGESTION_PATH, SETTINGS_PATH].sort())
})
