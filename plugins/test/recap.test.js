import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import { deadline } from '@deepseek-ai/dsh-timeout'
import {
  apply, buildRecapTranscript, createRecapFetch, extractRecapTurns, generateRecap,
  inject, name, normalizeRecap, readRecapContext, RECAP_LIMITS, RECAP_PATH, runRecapCommand,
} from '../src/recap.js'

const userEvent = (seq, text, source = { kind: 'user' }) => ({
  seq, type: 'user/message', data: { content: [{ type: 'text', text }], source },
})
const assistantEvent = (seq, content) => ({
  seq, type: 'assistant/message', data: { message: { content } },
})
const turnEnd = (seq, turn = 1) => ({
  seq, type: 'turn/end', data: { turn, reason: { kind: 'completed' } },
})
const sessionWith = (events, { id = 's1', route = { provider: 'mock', model: 'mock-model' } } = {}) => ({
  id,
  seq: events.reduce((max, event) => Math.max(max, event.seq ?? -1), -1) + 1,
  async readEvents() { return events },
  requestContext: () => route,
})

function fakeLlm(text = 'recap from model', seen = []) {
  return {
    async prepareCall(config, signal, configure) {
      const controls = configure
        ? configure(config, { reasoning: { efforts: [{ id: 'low' }] } })
        : config
      return {
        config: { ...config, ...controls },
        async *stream(options) {
          seen.push(options)
          if (text !== null) yield { type: 'text-delta', index: 0, text }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
}

function jsonRequest(body, method = 'POST', path = RECAP_PATH, signal) {
  return new Request(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    ...(signal === undefined ? {} : { signal }),
  })
}

test('the plugin declares its host services and path', () => {
  assert.equal(name, 'dsh-linux-recap')
  assert.deepEqual(inject, ['commands', 'connection', 'llm', 'sessions'])
  assert.equal(RECAP_PATH, '/api/dsh-linux-recap')
})

test('the transcript keeps human and assistant turns, tool names and the checkpoint', () => {
  const events = [
    userEvent(0, 'first question'),
    userEvent(1, 'injected context', { kind: 'context', form: 'notice', summary: 'ctx' }),
    assistantEvent(2, [
      { type: 'text', text: 'first answer' },
      { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' },
    ]),
    userEvent(3, 'older checkpoint', { kind: 'compact-checkpoint', compactionId: 'x' }),
    turnEnd(4, 1),
  ]
  const { turns } = extractRecapTurns(events)
  assert.deepEqual(turns.map((turn) => turn.role), ['User', 'Assistant', 'Earlier summary'])
  assert.match(turns[1].text, /first answer/)
  assert.match(turns[1].text, /\[Tool calls: bash\]/)
  const { transcript } = buildRecapTranscript(events)
  assert.match(transcript, /User: first question/)
  assert.doesNotMatch(transcript, /injected context/)
})

test('bounded transcripts keep recent turns and the first task', () => {
  const events = []
  let seq = 0
  for (let turn = 1; turn <= 8; turn += 1) {
    events.push(userEvent(seq++, `question ${turn} ${'x'.repeat(60)}`))
    events.push(assistantEvent(seq++, [{ type: 'text', text: `answer ${turn}` }]))
    events.push(turnEnd(seq++, turn))
  }
  const { transcript } = buildRecapTranscript(events, { ...RECAP_LIMITS, maxTranscriptChars: 180 })
  assert.match(transcript, /^Task: question 1/)
  assert.match(transcript, /answer 8/)
  assert.ok(transcript.length <= 260)
})

test('recap output is one normalized line capped at a word boundary', () => {
  assert.equal(normalizeRecap(' **recap:** "We are testing the build." '), 'We are testing the build.')
  assert.equal(normalizeRecap('```\nSummary: done\n```'), 'done')
  assert.equal(normalizeRecap('  multiple\n\nlines  '), 'multiple lines')
  assert.equal(normalizeRecap('回顾：我们正在测试。'), '我们正在测试。')
  assert.equal(normalizeRecap(null), '')
  const long = Array.from({ length: 80 }, (_, index) => `word${index}`).join(' ')
  const capped = normalizeRecap(long, 40)
  assert.ok(capped.length <= 40)
  assert.ok(capped.endsWith('word') || /word\d+$/u.test(capped), capped)
  assert.ok(!capped.endsWith(' '))
})

test('recency marker uses the latest completed turn, not later commands', async () => {
  const events = [
    userEvent(0, 'question'),
    assistantEvent(1, [{ type: 'text', text: 'answer' }]),
    turnEnd(5, 1),
    { seq: 9, type: 'command/run', data: { commandId: 'c', name: 'recap' } },
  ]
  const context = await readRecapContext(sessionWith(events))
  assert.equal(context.marker, 5)
})

test('a session without a completed turn has no marker', async () => {
  const context = await readRecapContext(sessionWith([
    userEvent(0, 'question'),
    assistantEvent(1, [{ type: 'text', text: 'answer' }]),
  ]))
  assert.equal(context.marker, null)
})

test('generateRecap disposes its deadline budget and the real deadline is disposable', async () => {
  let disposed = 0
  const seams = {
    BlockAssembler,
    createUserMessage,
    extractTextContent,
    deadline: () => ({
      signal: new AbortController().signal,
      [Symbol.dispose]() { disposed += 1 },
    }),
  }
  const result = await generateRecap({ llm: fakeLlm('Ready.'), seams }, {
    route: { provider: 'mock', model: 'mock-model' },
    transcript: 'User: hello',
    sessionId: 's1',
    signal: new AbortController().signal,
  })
  assert.deepEqual(result, { ok: true, recap: 'Ready.' })
  assert.equal(disposed, 1)
  const budget = deadline(undefined, 50, 'TEST_TIMEOUT')
  assert.equal(typeof budget[Symbol.dispose], 'function')
  budget[Symbol.dispose]()
})

test('generateRecap runs an auxiliary request on the session route', async () => {
  const seen = []
  const llm = fakeLlm('We are shipping the release.', seen)
  const result = await generateRecap({ llm }, {
    route: { provider: 'mock', model: 'mock-model' },
    transcript: 'User: do the thing',
    sessionId: 's1',
    signal: new AbortController().signal,
  })
  assert.deepEqual(result, { ok: true, recap: 'We are shipping the release.' })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].purpose, 'recap')
  assert.equal(seen[0].reasoningEffort, 'low')
  assert.equal(seen[0].maxTokens, RECAP_LIMITS.maxOutputTokens)
  assert.match(seen[0].messages[0].content[0].text, /Write a one-line recap/)
  assert.match(seen[0].messages[0].content[0].text, /User: do the thing/)
  assert.match(seen[0].system, /one-line recap/)
})

test('generateRecap reports provider and terminal failures without throwing', async () => {
  const failing = { async prepareCall() { throw new Error('boom') } }
  assert.deepEqual(await generateRecap({ llm: failing }, {
    route: { provider: 'mock', model: 'm' }, transcript: 't', sessionId: 's1', signal: new AbortController().signal,
  }), { ok: false, reason: 'error' })

  const empty = fakeLlm(null)
  assert.deepEqual(await generateRecap({ llm: empty }, {
    route: { provider: 'mock', model: 'm' }, transcript: 't', sessionId: 's1', signal: new AbortController().signal,
  }), { ok: false, reason: 'empty' })
})

test('/recap returns one line and rejects arguments or empty sessions', async () => {
  const invoked = []
  const ctx = { llm: fakeLlm('We are checking the result.') }
  const session = sessionWith([
    userEvent(0, 'check it'),
    assistantEvent(1, [{ type: 'text', text: 'checked' }]),
    turnEnd(2),
  ])
  const invocation = {
    agent: { session, model: { current: () => ({ provider: 'mock', model: 'mock-model' }) } },
    rawInput: '',
    signal: new AbortController().signal,
  }
  assert.deepEqual(await runRecapCommand(ctx, invocation), { kind: 'success', text: 'We are checking the result.' })
  assert.deepEqual(await runRecapCommand(ctx, { ...invocation, rawInput: ' now' }), {
    kind: 'error', text: 'Usage: /recap (no arguments)',
  })
  const empty = sessionWith([])
  assert.deepEqual(await runRecapCommand(ctx, {
    ...invocation,
    agent: { session: empty, model: { current: () => ({ provider: 'mock', model: 'mock-model' }) } },
  }), { kind: 'error', text: 'Nothing to recap yet.' })
  const noRoute = {
    ...sessionWith([
      userEvent(0, 'check it'), assistantEvent(1, [{ type: 'text', text: 'checked' }]), turnEnd(2),
    ]),
    requestContext: () => undefined,
  }
  invoked.push(await runRecapCommand(ctx, {
    ...invocation,
    agent: { session: noRoute, model: { current: () => undefined } },
    rawInput: '',
  }))
  assert.match(invoked[0].text, /no model is selected/i)
})

test('the automatic recap route dedupes markers, caches reads, and validates input', async () => {
  const llmCalls = []
  const events = [
    userEvent(0, 'one'), assistantEvent(1, [{ type: 'text', text: 'ok' }]), turnEnd(2),
  ]
  const base = sessionWith(events, { id: 'one' })
  let reads = 0
  const oneTurn = { ...base, async readEvents() { reads += 1; return events } }
  const sessions = new Map([['one', oneTurn]])
  const fetch = createRecapFetch({
    sessions: { get: (id) => sessions.get(id) },
    llm: {
      async prepareCall(config, signal, configure) {
        llmCalls.push('prepare')
        return fakeLlm('One turn summarized.').prepareCall(config, signal, configure)
      },
    },
    logger: { warn() {} },
  })

  const ok = await fetch(jsonRequest({ sessionId: 'one', auto: true }))
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { recap: 'One turn summarized.', marker: 2 })
  assert.equal(llmCalls.length, 1)
  assert.equal(reads, 1)

  const duplicate = await fetch(jsonRequest({ sessionId: 'one', auto: true, lastMarker: 2 }))
  assert.equal(duplicate.status, 204)
  assert.equal(llmCalls.length, 1)
  assert.equal(reads, 1)

  const cached = await fetch(jsonRequest({ sessionId: 'one', auto: true, lastMarker: 999 }))
  assert.equal(cached.status, 200)
  assert.deepEqual(await cached.json(), { recap: 'One turn summarized.', marker: 2 })
  assert.equal(llmCalls.length, 1)
  assert.equal(reads, 1)

  assert.equal((await fetch(jsonRequest({ sessionId: 'missing', auto: true }))).status, 404)
  assert.equal((await fetch(jsonRequest({ auto: true }))).status, 400)
  assert.equal((await fetch(jsonRequest({ sessionId: 'one' }, 'GET'))).status, 405)
  assert.equal((await fetch(jsonRequest({ sessionId: 'one' }, 'POST', '/other'))).status, 404)
})

test('a newer marker waits for an in-flight recap and then refreshes', async () => {
  let events = [
    userEvent(0, 'one'), assistantEvent(1, [{ type: 'text', text: 'ok' }]), turnEnd(2),
  ]
  const session = {
    id: 'one',
    get seq() { return events.reduce((max, event) => Math.max(max, event.seq ?? -1), -1) + 1 },
    async readEvents() { return [...events] },
    requestContext: () => ({ provider: 'mock', model: 'mock-model' }),
  }
  const gates = []
  const started = []
  let calls = 0
  const fetch = createRecapFetch({
    sessions: { get: () => session },
    llm: {
      async prepareCall(config) {
        const index = calls++
        const gate = new Promise((resolve) => { gates.push({ release: resolve }) })
        return {
          config,
          async *stream() {
            started[index]?.()
            await gate
            yield { type: 'text-delta', index: 0, text: index === 0 ? 'First recap.' : 'Second recap.' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      },
    },
    logger: { warn() {} },
  })
  const firstStarted = new Promise((resolve) => { started[0] = resolve })
  let secondStartedResolve
  const secondStarted = new Promise((resolve) => { secondStartedResolve = resolve })
  started[1] = secondStartedResolve

  const first = fetch(jsonRequest({ sessionId: 'one', auto: true }))
  await firstStarted
  events = [
    ...events,
    userEvent(3, 'two'),
    assistantEvent(4, [{ type: 'text', text: 'ok' }]),
    turnEnd(5, 2),
  ]
  const second = fetch(jsonRequest({ sessionId: 'one', auto: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  gates[0].release()
  const firstResponse = await first
  assert.equal(firstResponse.status, 200)
  assert.deepEqual(await firstResponse.json(), { recap: 'First recap.', marker: 2 })
  await secondStarted
  gates[1].release()
  const secondResponse = await second
  assert.equal(secondResponse.status, 200)
  assert.deepEqual(await secondResponse.json(), { recap: 'Second recap.', marker: 5 })
  assert.equal(calls, 2)
})

test('aborting one caller does not cancel a shared recap', async () => {
  const session = sessionWith([
    userEvent(0, 'one'), assistantEvent(1, [{ type: 'text', text: 'ok' }]), turnEnd(2),
  ], { id: 'one' })
  let release
  let started
  const startedPromise = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  const fetch = createRecapFetch({
    sessions: { get: () => session },
    llm: {
      async prepareCall(config) {
        calls += 1
        return {
          config,
          async *stream() {
            started()
            await gate
            yield { type: 'text-delta', index: 0, text: 'Shared recap.' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      },
    },
    logger: { warn() {} },
  })
  const abort = new AbortController()
  const first = fetch(jsonRequest({ sessionId: 'one', auto: true }, 'POST', RECAP_PATH, abort.signal))
  await startedPromise
  const second = fetch(jsonRequest({ sessionId: 'one', auto: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  abort.abort()
  const firstResponse = await first
  assert.equal(firstResponse.status, 204)
  release()
  const secondResponse = await second
  assert.equal(secondResponse.status, 200)
  assert.deepEqual(await secondResponse.json(), { recap: 'Shared recap.', marker: 2 })
  assert.equal(calls, 1)
})

test('concurrent automatic requests share one model call', async () => {
  const session = sessionWith([
    userEvent(0, 'one'), assistantEvent(1, [{ type: 'text', text: 'ok' }]), turnEnd(2),
  ], { id: 'one' })
  let calls = 0
  let release
  let started
  const startedPromise = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  const fetch = createRecapFetch({
    sessions: { get: () => session },
    llm: {
      async prepareCall(config) {
        calls += 1
        return {
          config,
          async *stream() {
            started()
            await gate
            yield { type: 'text-delta', index: 0, text: 'Shared recap.' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      },
    },
    logger: { warn() {} },
  })
  const first = fetch(jsonRequest({ sessionId: 'one', auto: true }))
  const second = fetch(jsonRequest({ sessionId: 'one', auto: true }))
  await startedPromise
  await new Promise((resolve) => setImmediate(resolve))
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  assert.deepEqual(await a.json(), { recap: 'Shared recap.', marker: 2 })
  assert.deepEqual(await b.json(), { recap: 'Shared recap.', marker: 2 })
  assert.equal(calls, 1)
})

test('apply registers /recap and the buffered recap route', () => {
  const commands = []
  const routes = []
  const ctx = {
    commands: { register(definition) { commands.push(definition); return () => {} } },
    connection: { fetch: { register(route) { routes.push(route); return () => {} } } },
    effect(fn) { fn() },
    sessions: { get() {} },
    llm: {},
    logger: {},
  }
  apply(ctx)
  assert.equal(commands.length, 1)
  assert.equal(commands[0].name, 'recap')
  assert.equal(commands[0].recordInput, false)
  assert.equal(typeof commands[0].handler, 'function')
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, RECAP_PATH)
  assert.deepEqual(routes[0].methods, ['POST'])
  assert.equal(routes[0].requestBody, 'buffered')
  assert.equal(typeof routes[0].fetch, 'function')
})
