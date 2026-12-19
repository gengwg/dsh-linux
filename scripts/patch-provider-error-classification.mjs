import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-llm-pi-ai'

export const PROVIDER_ERROR_CLASSIFICATION_EDITS = {
  'src/stream.ts': [
    {
      name: 'guardrail failure ordering',
      before: `  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (/\\b(?:401|403)\\b/.test(statusSource)) return 'AUTH'
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE`,
      after: `  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (/\\b401\\b/.test(statusSource)) return 'AUTH'
  if (/\\b403\\b/.test(statusSource) && (isQuotaExceededError(message) || /\\bOrg member budget limit exceeded\\b/i.test(message))) return QUOTA_EXCEEDED_CODE
  if (/\\b403\\b/.test(statusSource) && /request blocked by content filter/i.test(message)) return 'INVALID_REQUEST'
  if (/\\b403\\b/.test(statusSource)) return 'AUTH'
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE`,
    },
  ],
  'lib/index.js': [
    {
      name: 'guardrail failure ordering',
      before: `\tconst statusSource = status === void 0 ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status);
\tif (/\\b(?:401|403)\\b/.test(statusSource)) return "AUTH";
\tif (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE;`,
      after: `\tconst statusSource = status === void 0 ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status);
\tif (/\\b401\\b/.test(statusSource)) return "AUTH";
\tif (/\\b403\\b/.test(statusSource) && (isQuotaExceededError(message) || /\\bOrg member budget limit exceeded\\b/i.test(message))) return QUOTA_EXCEEDED_CODE;
\tif (/\\b403\\b/.test(statusSource) && /request blocked by content filter/i.test(message)) return "INVALID_REQUEST";
\tif (/\\b403\\b/.test(statusSource)) return "AUTH";
\tif (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE;`,
    },
  ],
}

function transform(text, edits, file) {
  for (const edit of edits) {
    const count = text.split(edit.before).length - 1
    if (count === 1) text = text.replace(edit.before, edit.after)
    else if (count === 0 && text.split(edit.after).length - 1 === 1) continue
    else throw new Error(`${file}: provider error classification ${edit.name} anchor did not match exactly once`)
  }
  return text
}

/** Preserve guardrail details instead of presenting every OpenRouter 403 as a bad key. */
export function patchProviderErrorClassification(runtimeRoot, writeFile = writeFileSync) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const updates = new Map()
  const originals = new Map()
  for (const [relative, edits] of Object.entries(PROVIDER_ERROR_CLASSIFICATION_EDITS)) {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    originals.set(path, original)
    const updated = transform(original, edits, relative)
    updates.set(path, updated)
  }
  const written = []
  try {
    for (const [path, text] of updates) {
      writeFile(path, text)
      written.push(path)
    }
  } catch (error) {
    const rollbackErrors = []
    for (const path of written) {
      try { writeFile(path, originals.get(path)) } catch (rollbackError) { rollbackErrors.push({ path, error: rollbackError }) }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError([error, ...rollbackErrors.map(({ error }) => error)], `Provider patch rollback failed for: ${rollbackErrors.map(({ path }) => path).join(', ')}`)
    }
    throw error
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  try {
    patchProviderErrorClassification(runtimeRoot)
    console.log(`Patched provider error classification in ${runtimeRoot}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
