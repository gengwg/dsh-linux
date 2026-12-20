import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { patchOpenRouterModels } from '../../scripts/patch-openrouter-models.mjs'

const CATALOG = 'node_modules/@earendil-works/pi-ai/dist/providers/data/openrouter.json'
const SOURCE = 'chat:deepseek/deepseek-v4.1-flash-1017'
const TARGET = 'chat:deepseek/deepseek-v4.1-flash-1214'
const MESSAGE = /existing chat:deepseek\/deepseek-v4\.1-flash-1214 entry differs from the expected 1214 metadata/

// A minimal catalog, so the test needs no installed runtime.
const FIXTURE = {
  'openai-completions': {
    [SOURCE]: {
      id: 'deepseek/deepseek-v4.1-flash-1017',
      name: 'DeepSeek: DeepSeek V4.1 Flash 1017',
      api: 'openai-completions',
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      reasoning: true,
      input: ['text', 'image'],
      cost: { input: 0.1, output: 0.4, cacheRead: 0.002, cacheWrite: 0 },
      contextWindow: 1048576,
      maxTokens: 65536,
      compat: { thinkingFormat: 'deepseek' },
    },
  },
}

function stage(t, catalog = FIXTURE) {
  const runtime = mkdtempSync(join(tmpdir(), 'openrouter-models-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  const target = join(runtime, CATALOG)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify(catalog))
  return { runtime, target }
}

function entry(path) {
  return JSON.parse(readFileSync(path, 'utf8'))['openai-completions'][TARGET]
}

test('OpenRouter 1214 patch writes exact metadata and is idempotent', (t) => {
  const { runtime, target } = stage(t)
  patchOpenRouterModels(runtime)
  const once = readFileSync(target, 'utf8')
  patchOpenRouterModels(runtime)
  assert.equal(readFileSync(target, 'utf8'), once)
  const model = entry(target)
  assert.deepEqual({
    id: model.id,
    name: model.name,
    api: model.api,
    baseUrl: model.baseUrl,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    input: model.input,
    reasoning: model.reasoning,
    compat: model.compat,
    cost: model.cost,
  }, {
    id: 'deepseek/deepseek-v4.1-flash-1214',
    name: 'DeepSeek: DeepSeek V4.1 Flash 1214',
    api: 'openai-completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    contextWindow: 1048576,
    maxTokens: 393216,
    input: ['text', 'image'],
    reasoning: true,
    compat: FIXTURE['openai-completions'][SOURCE].compat,
    cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
  })
})

test('OpenRouter 1214 patch rejects a stale or unrecognized existing entry', (t) => {
  const { runtime, target } = stage(t)
  patchOpenRouterModels(runtime)
  const catalog = JSON.parse(readFileSync(target, 'utf8'))
  catalog['openai-completions'][TARGET].maxTokens = 1
  writeFileSync(target, JSON.stringify(catalog))
  assert.throws(() => patchOpenRouterModels(runtime), MESSAGE)
  assert.equal(entry(target).maxTokens, 1, 'a rejected existing entry is not overwritten')
})

test('OpenRouter 1214 patch validates cloned compatibility metadata', (t) => {
  const { runtime, target } = stage(t)
  patchOpenRouterModels(runtime)
  const catalog = JSON.parse(readFileSync(target, 'utf8'))
  catalog['openai-completions'][TARGET].compat.thinkingFormat = 'stale'
  writeFileSync(target, JSON.stringify(catalog))
  assert.throws(() => patchOpenRouterModels(runtime), MESSAGE)
  assert.equal(entry(target).compat.thinkingFormat, 'stale', 'a rejected compatibility override is not overwritten')
})

test('OpenRouter 1214 patch rejects a source entry of an unexpected shape', (t) => {
  const broken = structuredClone(FIXTURE)
  delete broken['openai-completions'][SOURCE].input
  const { runtime } = stage(t, broken)
  assert.throws(() => patchOpenRouterModels(runtime), /source entry has an unexpected shape/)
})

test('OpenRouter 1214 patch names the catalog when it is missing', (t) => {
  const runtime = mkdtempSync(join(tmpdir(), 'openrouter-models-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  assert.throws(() => patchOpenRouterModels(runtime), /cannot read the pi-ai OpenRouter catalog \(ENOENT\)/)
})
