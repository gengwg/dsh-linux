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
    for (const [before, after] of edits) text = text.replace(after, before)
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
async function generate(runtime, raw, request = DEFAULT_REQUEST, sent = {}) {
  let provider
  const ctx = {
    sessionTitle: { register(value) { provider = value } },
    llm: {
      async prepareCall(_route, _signal, select) {
        select({}, {})
        return {
          config: {},
          async *stream(options) {
            sent.input = options.messages[0].content[0].text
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
  apply(ctx, { targetWords: 5, targetCjkCharacters: 10, maxInputBytes: MAX_INPUT_BYTES, maxOutputTokens: 64, timeoutMs: 60000 })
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
  const bytes = Buffer.byteLength(sent.input, 'utf8')
  assert.ok(bytes <= MAX_INPUT_BYTES, `input is ${bytes} bytes`)
  assert.ok(bytes > MAX_INPUT_BYTES - 1000, `input is only ${bytes} bytes: an older prompt would have fit`)
  const seqs = LONG_SESSION.messages.map((message) => message.seq)
  const kept = seqs.slice(seqs.length - result.messageSeqs.length)
  assert.ok(kept.length >= 2 && kept.length < seqs.length, `kept ${kept.length} prompts`)
  assert.deepEqual(result.messageSeqs, kept)
  assert.deepEqual(sent.loggedSeqs, kept)
  assert.ok(sent.input.includes('PROMPT-11 ') && !sent.input.includes('PROMPT-0 '))
  assert.ok(sent.input.includes('"currentTitle":"Worker node rejoin"'))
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
    assert.ok(bytes <= MAX_INPUT_BYTES && bytes > MAX_INPUT_BYTES - 3, `input is ${bytes} bytes`)
    assert.ok(sent.input.includes('START log') && !sent.input.includes(' END') && !sent.input.includes('earlier prompt'))
  }
})

test('standalone build prepares the runtime before packaging', async () => {
  const { readFile } = await import('node:fs/promises')
  const root = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8'))
  assert.equal(root.scripts.prebuild, 'scripts/dev-install.sh')
})
