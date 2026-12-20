import { test } from 'node:test'
import assert from 'node:assert/strict'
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

function jsonRequest(body, method = 'POST', path = RECAP_PATH) {
  return new Request(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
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
  const { turns, humanTurns } = extractRecapTurns(events)
  assert.equal(humanTurns, 1)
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
  const { transcript, humanTurns } = buildRecapTranscript(events, { ...RECAP_LIMITS, maxTranscriptChars: 180 })
  assert.equal(humanTurns, 8)
  assert.match(transcript, /^Task: question 1/)
  assert.match(transcript, /answer 8/)
  assert.ok(transcript.length <= 260)
})

test('recap output is one normalized line capped at a word boundary', () => {
  assert.equal(normalizeRecap(' **recap:** "We are testing the build." '), 'We are testing the build.')
  assert.equal(normalizeRecap('```\nSummary: done\n```'), 'done')
  assert.equal(normalizeRecap('  multiple\n\nlines  '), 'multiple lines')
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
  assert.equal(context.humanTurns, 1)
  assert.equal(context.marker, 5)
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

test('the away recap route enforces minimum turns, dedupes markers and validates input', async () => {
  const llmCalls = []
  const oneTurn = sessionWith([
    userEvent(0, 'one'), assistantEvent(1, [{ type: 'text', text: 'ok' }]), turnEnd(2),
  ], { id: 'one' })
  const threeTurns = sessionWith([
    userEvent(0, 'one'), assistantEvent(1, [{ type: 'text', text: 'first' }]), turnEnd(2, 1),
    userEvent(3, 'two'), assistantEvent(4, [{ type: 'text', text: 'second' }]), turnEnd(5, 2),
    userEvent(6, 'three'), assistantEvent(7, [{ type: 'text', text: 'third' }]), turnEnd(8, 3),
  ], { id: 'three' })
  const sessions = new Map([['one', oneTurn], ['three', threeTurns]])
  const fetch = createRecapFetch({
    sessions: { get: (id) => sessions.get(id) },
    llm: {
      async prepareCall(config, signal, configure) {
        llmCalls.push('prepare')
        return fakeLlm('Three turns summarized.').prepareCall(config, signal, configure)
      },
    },
    logger: { warn() {} },
  })

  const tooFew = await fetch(jsonRequest({ sessionId: 'one', auto: true }))
  assert.equal(tooFew.status, 204)
  assert.equal(llmCalls.length, 0)

  const ok = await fetch(jsonRequest({ sessionId: 'three', auto: true }))
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { recap: 'Three turns summarized.', marker: 8 })
  assert.equal(llmCalls.length, 1)

  const duplicate = await fetch(jsonRequest({ sessionId: 'three', auto: true, lastMarker: 8 }))
  assert.equal(duplicate.status, 204)
  assert.equal(llmCalls.length, 1)

  assert.equal((await fetch(jsonRequest({ sessionId: 'missing', auto: true }))).status, 404)
  assert.equal((await fetch(jsonRequest({ auto: true }))).status, 400)
  assert.equal((await fetch(jsonRequest({ sessionId: 'three' }, 'GET'))).status, 405)
  assert.equal((await fetch(jsonRequest({ sessionId: 'three' }, 'POST', '/other'))).status, 404)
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
