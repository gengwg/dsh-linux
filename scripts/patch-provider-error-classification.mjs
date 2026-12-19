import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-llm-pi-ai'
const OPENROUTER_BUDGET_WORDING = 'Org member budget limit exceeded'
const CONTENT_FILTER_WORDING = 'request blocked by content filter'

export const PROVIDER_ERROR_CLASSIFICATION_EDITS = {
  'src/stream.ts': [
    {
      name: 'guardrail failure ordering',
      before: `  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (/\\b(?:401|403)\\b/.test(statusSource)) return 'AUTH'
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE`,
      after: `  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (/\\b401\\b/.test(statusSource)) return 'AUTH'
  // Only explicit or leading 403s split guardrail failures from genuine AUTH failures.
  // Content-filter rejection stays non-retryable even when its body also mentions authentication.
  const has403 = status === 403 || (status === undefined && LEADING_HTTP_STATUS.exec(message)?.[0] === '403')
  if (has403 && (isQuotaExceededError(message) || /\\b${OPENROUTER_BUDGET_WORDING}\\b/i.test(message))) return QUOTA_EXCEEDED_CODE
  if (has403 && /${CONTENT_FILTER_WORDING}/i.test(message)) return 'INVALID_REQUEST'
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
\t// Only explicit or leading 403s split guardrail failures from genuine AUTH failures.
\t// Content-filter rejection stays non-retryable even when its body also mentions authentication.
\tconst has403 = status === 403 || (status === void 0 && LEADING_HTTP_STATUS.exec(message)?.[0] === "403");
\tif (has403 && (isQuotaExceededError(message) || /\\b${OPENROUTER_BUDGET_WORDING}\\b/i.test(message))) return QUOTA_EXCEEDED_CODE;
\tif (has403 && /${CONTENT_FILTER_WORDING}/i.test(message)) return "INVALID_REQUEST";
\tif (/\\b403\\b/.test(statusSource)) return "AUTH";
\tif (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE;`,
    },
  ],
}

function transform(text, edits, file) {
  for (const edit of edits) {
    const count = text.split(edit.before).length - 1
    const afterCount = text.split(edit.after).length - 1
    if (count === 0 && afterCount === 1) continue
    if (count === 0 && afterCount > 1) throw new Error(`${file}: ${edit.name} replacement matched ${afterCount} times`)
    if (count === 0) throw new Error(`${file}: ${edit.name} anchor not found`)
    if (count > 1) throw new Error(`${file}: ${edit.name} anchor matched ${count} times`)
    text = text.replace(edit.before, edit.after)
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
      written.push(path)
      writeFile(path, text)
    }
  } catch (error) {
    const rollbackErrors = []
    for (const path of written) {
      try { writeFile(path, originals.get(path)) } catch (rollbackError) { rollbackErrors.push({ path, error: rollbackError }) }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError([error, ...rollbackErrors.map(({ error }) => error)], `Provider patch rollback failed for: ${rollbackErrors.map(({ path }) => path).join(', ')}; reinstall the pinned upstream package before re-running dev-install.sh to restore the runtime`)
    }
    throw error
  }
}

const invoked = process.argv[1] ? realpathSync(resolve(process.argv[1])) : ''
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  try {
    patchProviderErrorClassification(runtimeRoot)
    console.log(`Patched provider error classification in ${runtimeRoot}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
