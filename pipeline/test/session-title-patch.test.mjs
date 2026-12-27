import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SESSION_TITLE_EDITS, patchSessionTitle } from '../../scripts/patch-session-title.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PACKAGE = 'node_modules/@deepseek-ai/dsh-session-title-all-prompts-llm'
const MAX_INPUT_BYTES = 4096
let importSeq = 0

// Copy the runtime's provider and undo our edits, so each test starts from upstream's code.
function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.title-patch-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  cpSync(join(repo, 'runtime', PACKAGE), join(runtime, PACKAGE), { recursive: true })
  for (const [file, edits] of Object.entries(SESSION_TITLE_EDITS)) {
    const path = join(runtime, PACKAGE, file)
    let text = readFileSync(path, 'utf8')
    for (const [before, after] of [...edits].reverse()) {
      assert.equal(text.split(after).length - 1, 1, `cannot remove patched code in ${file}`)
      text = text.replace(after, before)
    }
    for (const [before] of edits) assert.equal(text.split(before).length - 1, 1, `cannot restore upstream code in ${file}`)
    writeFileSync(path, text)
  }
  return runtime
}

const DEFAULT_REQUEST = {
  messages: [{ seq: 1, text: 'continue the rejoin' }],
  currentTitle: { title: 'Worker node rejoin', source: { kind: 'provider' } },
}

// Run the provider with a fake model; `sent` records the input and the seqs it logged.
async function generate(runtime, raw, request = DEFAULT_REQUEST, sent = {}, maxInputBytes = MAX_INPUT_BYTES) {
  let provider
  const ctx = {
    // No auxiliary-model service: the title slot follows the session's own model.
    fiber: {},
    get() {},
    inject() {},
    sessionTitle: { register(value) { provider = value } },
    llm: {
      async prepareCall(_route, _signal, select) {
        select({}, {})
        return {
          config: {},
          async *stream(options) {
            const input = options?.messages?.[0]?.content?.[0]?.text
            assert.equal(typeof input, 'string', 'title model request is missing text content')
            sent.input = input
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'text-delta', index: 0, text: raw }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: raw } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      },
    },
  }
  const { apply } = await import(`${pathToFileURL(join(runtime, PACKAGE, 'lib/index.js')).href}?case=${++importSeq}`)
  apply(ctx, { targetWords: 5, targetCjkCharacters: 10, maxInputBytes, maxOutputTokens: 64, timeoutMs: 60000 })
  return provider.generate({
    session: { id: 'title-patch-test', append(type, data) { if (type === 'session/title-llm-request') sent.loggedSeqs = data.messageSeqs } },
    messages: request.messages,
    route: { provider: 'mock', model: 'mock' },
    currentTitle: request.currentTitle,
    signal: new AbortController().signal,
  })
}

// Twelve prompts of about 900 bytes: far more than one title request may carry.
const LONG_SESSION = {
  messages: Array.from({ length: 12 }, (_, i) => ({ seq: 10 + i * 3, text: `PROMPT-${i} ${'step '.repeat(180)}` })),
  currentTitle: { title: 'Worker node rejoin', source: { kind: 'provider' } },
}

function frame(messages, currentTitle) {
  if (currentTitle !== undefined) return `Update the session title from this JSON object:\n${JSON.stringify({ currentTitle, messages })}`
  return `Generate the session title from this JSON array of human messages:\n${JSON.stringify(messages)}`
}

function framedMessages(input) {
  const separator = input.indexOf('\n')
  assert.ok(separator > 0, 'title input has no framing separator')
  const payload = JSON.parse(input.slice(separator + 1))
  return Array.isArray(payload) ? payload : payload.messages
}

test('title provider keeps plain text and unwraps the observed currentTitle object', async (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  assert.equal((await generate(runtime, '**Worker node rejoin**')).title, 'Worker node rejoin')
  assert.equal((await generate(runtime, '[Draft] Migrate DB')).title, '[Draft] Migrate DB')
  assert.equal((await generate(runtime, '{"currentTitle":"Worker node rejoin"}')).title, 'Worker node rejoin')
  assert.equal((await generate(runtime, '{\n  "currentTitle": "Worker node rejoin"\n}')).title, 'Worker node rejoin')
  assert.equal((await generate(runtime, '{"currentTitle":"**Worker node rejoin**"}')).title, 'Worker node rejoin')
  assert.equal((await generate(runtime, '{"currentTitle":"Worker node rejoin\\nextra commentary"}')).title, 'Worker node rejoin')
})

test('title provider rejects malformed and unrecognized JSON-shaped output', async (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  for (const raw of [
    '{"currentTitle":',
    '{"title":"Worker node rejoin"}',
    '{"currentTitle":42}',
    '["Worker node rejoin"]',
    '[1,',
    '[ "unterminated"',
    '[1] Migrate DB',
    '[] Migrate DB',
  ]) {
    await assert.rejects(generate(runtime, raw), /title model produced no text/, raw)
  }
})

test('session-title patch is idempotent', (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  const files = ['src/index.ts', 'lib/index.js']
  const once = Object.fromEntries(files.map(file => [file, readFileSync(join(runtime, PACKAGE, file), 'utf8')]))
  patchSessionTitle(runtime)
  for (const file of files) assert.equal(readFileSync(join(runtime, PACKAGE, file), 'utf8'), once[file])
})

test('session-title patch rejects an upstream source it no longer recognizes', (t) => {
  const runtime = stage(t)
  const source = join(runtime, PACKAGE, 'src/index.ts')
  writeFileSync(source, readFileSync(source, 'utf8').replace('function titleFromOutput', 'function changedTitleFromOutput'))
  assert.throws(() => patchSessionTitle(runtime), /session-title patch anchor/)
})

test('upstream provider refuses a session whose prompts exceed maxInputBytes', async (t) => {
  const runtime = stage(t)
  await assert.rejects(generate(runtime, 'Worker node rejoin', LONG_SESSION), /exceeding maxInputBytes 4096/)
})

test('title provider sends the newest prompts that fit maxInputBytes', async (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  const sent = {}
  const result = await generate(runtime, 'Worker node rejoin', LONG_SESSION, sent)
  assert.equal(result.title, 'Worker node rejoin')
  const currentTitle = LONG_SESSION.currentTitle.title
  const expectedMessages = LONG_SESSION.messages.slice(-4)
  const expectedSeqs = [34, 37, 40, 43]
  assert.deepEqual(expectedMessages.map((message) => message.seq), expectedSeqs)
  assert.deepEqual(result.messageSeqs, expectedSeqs)
  assert.deepEqual(sent.loggedSeqs, expectedSeqs)
  assert.equal(sent.input, frame(expectedMessages, currentTitle))
  assert.ok(Buffer.byteLength(sent.input, 'utf8') <= MAX_INPUT_BYTES)
  assert.ok(Buffer.byteLength(frame(LONG_SESSION.messages.slice(-5), currentTitle), 'utf8') > MAX_INPUT_BYTES, 'the next older prompt would also fit')
})

test('title provider stops before the first prompt that exceeds the byte budget', async (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  const messages = ['aa', 'bb', 'cc'].map((text, i) => ({ seq: i + 1, text }))
  assert.equal(Buffer.byteLength(frame(messages), 'utf8'), 134)
  assert.equal(Buffer.byteLength(frame(messages.slice(1)), 'utf8'), 112)
  assert.equal(Buffer.byteLength(frame(messages.slice(2)), 'utf8'), 90)
  for (const [maxInputBytes, expectedMessages] of [[112, messages.slice(1)], [111, messages.slice(2)]]) {
    const sent = {}
    const result = await generate(runtime, 'Worker node rejoin', { messages }, sent, maxInputBytes)
    assert.deepEqual(result.messageSeqs, expectedMessages.map((message) => message.seq))
    assert.equal(sent.input, frame(expectedMessages))
  }
})

test('title provider truncates an oversized prompt at a code-point boundary', async (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  const messages = [{ seq: 7, text: '🙂'.repeat(20) }]
  const expectedMessages = [{ seq: 7, text: '🙂'.repeat(2) }]
  const expectedInput = frame(expectedMessages)
  assert.equal(Buffer.byteLength(expectedInput, 'utf8'), 96)
  const sent = {}
  const result = await generate(runtime, 'Worker node rejoin', { messages }, sent, 96)
  assert.deepEqual(result.messageSeqs, [7])
  assert.equal(sent.input, expectedInput)
  assert.ok(!/[\uD800-\uDBFF]$/.test(framedMessages(sent.input)[0].text), 'the prefix ends in a lone high surrogate')
})

test('title provider keeps every prompt of a session that fits', async (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  const sent = {}
  const messages = [{ seq: 1, text: 'rejoin the worker' }, { seq: 4, text: 'now check the logs' }]
  const result = await generate(runtime, 'Worker node rejoin', { messages }, sent)
  assert.deepEqual(result.messageSeqs, [1, 4])
  assert.equal(sent.input, `Generate the session title from this JSON array of human messages:\n${JSON.stringify(messages)}`)
})

test('title provider cuts a newest prompt too large on its own, keeping its start', async (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  // Quotes and backslashes take two bytes once JSON-escaped, CJK three in UTF-8.
  const text = `START ${'log "line" \\ 标题 '.repeat(800)} END`
  for (const messages of [[{ seq: 7, text }], [{ seq: 2, text: 'earlier prompt' }, { seq: 7, text }]]) {
    const sent = {}
    const result = await generate(runtime, 'Worker node rejoin', { messages }, sent)
    assert.deepEqual(result.messageSeqs, [7])
    const bytes = Buffer.byteLength(sent.input, 'utf8')
    assert.ok(bytes <= MAX_INPUT_BYTES, `input is ${bytes} bytes`)
    const keptText = framedMessages(sent.input)[0].text
    assert.ok(keptText.length > 0 && keptText.length < text.length, 'the prompt was not strictly truncated')
    assert.equal(keptText, text.slice(0, keptText.length), 'the result is not a prefix of the original prompt')
    assert.ok(!/[\uD800-\uDBFF]$/.test(keptText), 'the prefix ends in a lone high surrogate')
    const nextCodePoint = Array.from(text.slice(keptText.length))[0]
    assert.ok(Buffer.byteLength(frame([{ seq: 7, text: keptText + nextCodePoint }]), 'utf8') > MAX_INPUT_BYTES, 'the next code point would also fit')
  }
})

test('standalone build prepares the runtime before packaging', async () => {
  const { readFile } = await import('node:fs/promises')
  const root = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8'))
  assert.equal(root.scripts.prebuild, 'scripts/dev-install.sh')
})
