import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { patchSessionTitle } from '../../scripts/patch-session-title.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PACKAGE = 'node_modules/@deepseek-ai/dsh-session-title-all-prompts-llm'
let importSeq = 0

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.title-patch-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  cpSync(join(repo, 'runtime', PACKAGE), join(runtime, PACKAGE), { recursive: true })
  return runtime
}

async function generate(runtime, raw) {
  let provider
  const ctx = {
    sessionTitle: { register(value) { provider = value } },
    llm: {
      async prepareCall(_route, _signal, select) {
        select({}, {})
        return {
          config: {},
          async *stream() {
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
  apply(ctx, { targetWords: 5, targetCjkCharacters: 10, maxInputBytes: 4096, maxOutputTokens: 64, timeoutMs: 60000 })
  return provider.generate({
    session: { id: 'title-patch-test', append() {} },
    messages: [{ seq: 1, text: 'continue the rejoin' }],
    route: { provider: 'mock', model: 'mock' },
    currentTitle: { title: 'Worker node rejoin', source: { kind: 'provider' } },
    signal: new AbortController().signal,
  })
}

test('title provider keeps plain text and unwraps the observed currentTitle object', async (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  assert.equal((await generate(runtime, '**Worker node rejoin**')).title, 'Worker node rejoin')
  assert.equal((await generate(runtime, '{"currentTitle":"Worker node rejoin"}')).title, 'Worker node rejoin')
  assert.equal((await generate(runtime, '{\n  "currentTitle": "Worker node rejoin"\n}')).title, 'Worker node rejoin')
})

test('title provider rejects malformed and unrecognized JSON-shaped output', async (t) => {
  const runtime = stage(t)
  patchSessionTitle(runtime)
  for (const raw of [
    '{"currentTitle":',
    '{"title":"Worker node rejoin"}',
    '{"currentTitle":42}',
    '["Worker node rejoin"]',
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
  assert.throws(() => patchSessionTitle(runtime), /title output anchor/)
})
