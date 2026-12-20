import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const CATALOG = 'node_modules/@earendil-works/pi-ai/dist/providers/data/openrouter.json'
const SOURCE = 'chat:deepseek/deepseek-v4.1-flash-1017'
const TARGET = 'chat:deepseek/deepseek-v4.1-flash-1214'

/**
 * Add DeepSeek 1214 with its OpenRouter base rates; pi-ai cannot represent time-of-day pricing.
 * Rates are the openrouter.ai listing for deepseek/deepseek-v4.1-flash-1214 (USD per million
 * tokens), taken on 2026-12-18; refresh them here when OpenRouter reprices.
 */
export function patchOpenRouterModels(runtimeRoot) {
  const path = join(runtimeRoot, CATALOG)
  let raw
  try { raw = readFileSync(path, 'utf8') } catch (error) {
    throw new Error(`${path}: cannot read the pi-ai OpenRouter catalog (${error.code ?? error.message}); reinstall the runtime`)
  }
  const catalog = JSON.parse(raw)
  const models = catalog['openai-completions']
  if (!models || typeof models !== 'object' || Array.isArray(models)) throw new Error(`${CATALOG}: openai-completions catalog is missing`)
  const source = models[SOURCE]
  if (!source || typeof source !== 'object') throw new Error(`${CATALOG}: ${SOURCE} source entry is missing`)
  const valid = typeof source.api === 'string' && typeof source.baseUrl === 'string' && Number.isFinite(source.contextWindow)
    && Array.isArray(source.input) && typeof source.reasoning === 'boolean'
    && (source.compat === undefined || (source.compat !== null && typeof source.compat === 'object'))
  if (!valid) throw new Error(`${CATALOG}: ${SOURCE} source entry has an unexpected shape`)
  const expected = {
    ...structuredClone(source),
    id: TARGET.slice('chat:'.length),
    name: 'DeepSeek: DeepSeek V4.1 Flash 1214',
    cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
    maxTokens: 393216,
  }
  // Never silently retain a stale local patch or overwrite an unrecognized upstream entry.
  if (Object.hasOwn(models, TARGET)) {
    if (!isDeepStrictEqual(models[TARGET], expected)) {
      throw new Error(`${CATALOG}: existing ${TARGET} entry differs from the expected 1214 metadata`)
    }
    return
  }
  models[TARGET] = expected
  // Rename so a failed write cannot leave the shared catalog truncated.
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(catalog), { flush: true })
    renameSync(tmp, path)
  } catch (error) {
    let leftover = ''
    try { unlinkSync(tmp) } catch (cleanup) { if (cleanup.code !== 'ENOENT') leftover = `; could not remove ${tmp}` }
    throw new Error(`${path}: cannot write the patched catalog (${error.code ?? error.message})${leftover}; reinstall the runtime`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  patchOpenRouterModels(runtimeRoot)
  console.log(`Patched OpenRouter models in ${runtimeRoot}`)
}
