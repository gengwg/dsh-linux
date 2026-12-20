import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { patchOpenRouterModels } from '../../scripts/patch-openrouter-models.mjs'

const repo = resolve(import.meta.dirname, '../..')
const CATALOG = 'node_modules/@earendil-works/pi-ai/dist/providers/data/openrouter.json'
const TARGET = 'chat:deepseek/deepseek-v4.1-flash-1214'

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.openrouter-models-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  const target = join(runtime, CATALOG)
  mkdirSync(dirname(target), { recursive: true })
  const catalog = JSON.parse(readFileSync(join(repo, 'runtime', CATALOG), 'utf8'))
  delete catalog['openai-completions'][TARGET]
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
    cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
  })
})

test('OpenRouter 1214 patch rejects a stale or unrecognized existing entry', (t) => {
  const { runtime, target } = stage(t)
  patchOpenRouterModels(runtime)
  const catalog = JSON.parse(readFileSync(target, 'utf8'))
  catalog['openai-completions'][TARGET].maxTokens = 1
  writeFileSync(target, JSON.stringify(catalog))
  assert.throws(() => patchOpenRouterModels(runtime), /1214.*differs|differs.*1214/)
  assert.equal(entry(target).maxTokens, 1, 'a rejected existing entry is not overwritten')
})

test('OpenRouter 1214 patch validates cloned compatibility metadata', (t) => {
  const { runtime, target } = stage(t)
  patchOpenRouterModels(runtime)
  const catalog = JSON.parse(readFileSync(target, 'utf8'))
  catalog['openai-completions'][TARGET].compat.thinkingFormat = 'stale'
  writeFileSync(target, JSON.stringify(catalog))
  assert.throws(() => patchOpenRouterModels(runtime), /1214.*differs|differs.*1214/)
  assert.equal(entry(target).compat.thinkingFormat, 'stale', 'a rejected compatibility override is not overwritten')
})
