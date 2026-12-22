import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-llm-pi-ai'
const regexEscape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// OpenRouter wording observed on 0.3.0-rc.4; re-verify both phrases on upstream upgrades.
const OPENROUTER_BUDGET_WORDING = regexEscape('Org member budget limit exceeded')
// OpenRouter names the exhausted budget in metadata, so new scopes (workspace, ...) need no new wording.
const OPENROUTER_BUDGET_SOURCE = '"limit_source"\\s*:\\s*"openrouter_\\w*budget"'
const BUDGET_SOURCE_TEST = ` || /${OPENROUTER_BUDGET_SOURCE}/.test(message)`
const CONTENT_FILTER_WORDING = regexEscape('request blocked by content filter')

export const PROVIDER_ERROR_CLASSIFICATION_EDITS = {
  'src/stream.ts': [
    {
      name: 'guardrail failure ordering',
      before: `  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (/\\b(?:401|403)\\b/.test(statusSource)) return 'AUTH'
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE`,
      after: `  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (/\\b401\\b/.test(statusSource)) return 'AUTH'
  // Only explicit, leading, or structured-code 403s split guardrail failures from genuine AUTH failures.
  // Content-filter rejection stays non-retryable even when its body also mentions authentication.
  const has403 = status === 403 || (status === undefined && (LEADING_HTTP_STATUS.exec(message)?.[0] === '403' || /"(?:code|status)"\\s*:\\s*403\\b/.test(message)))
  if (has403 && /${CONTENT_FILTER_WORDING}/i.test(message)) return 'INVALID_REQUEST'
  if (has403 && (isQuotaExceededError(message) || /\\b${OPENROUTER_BUDGET_WORDING}\\b/i.test(message)${BUDGET_SOURCE_TEST})) return QUOTA_EXCEEDED_CODE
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
\t// Only explicit, leading, or structured-code 403s split guardrail failures from genuine AUTH failures.
\t// Content-filter rejection stays non-retryable even when its body also mentions authentication.
\tconst has403 = status === 403 || (status === void 0 && (LEADING_HTTP_STATUS.exec(message)?.[0] === "403" || /"(?:code|status)"\\s*:\\s*403\\b/.test(message)));
\tif (has403 && /${CONTENT_FILTER_WORDING}/i.test(message)) return "INVALID_REQUEST";
\tif (has403 && (isQuotaExceededError(message) || /\\b${OPENROUTER_BUDGET_WORDING}\\b/i.test(message)${BUDGET_SOURCE_TEST})) return QUOTA_EXCEEDED_CODE;
\tif (/\\b403\\b/.test(statusSource)) return "AUTH";
\tif (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE;`,
    },
  ],
}

// #135 shipped without the budget-source test; upgrade runtimes that still hold that version.
for (const edit of Object.values(PROVIDER_ERROR_CLASSIFICATION_EDITS).flat()) {
  edit.previous = [edit.after.replace(BUDGET_SOURCE_TEST, '')]
}

function transform(text, edits, file, version) {
  for (const edit of edits) {
    const replaceable = [edit.before, ...edit.previous].filter((block) => text.includes(block))
    const count = replaceable.reduce((sum, block) => sum + text.split(block).length - 1, 0)
    const afterCount = text.split(edit.after).length - 1
    if (count === 1 && afterCount === 0) {
      text = text.replace(replaceable[0], edit.after)
      continue
    }
    if (count === 0 && afterCount === 1) continue
    if (count === 0 && afterCount > 1) throw new Error(`${file}: ${edit.name} replacement matched ${afterCount} times (${version})`)
    if (count === 0) throw new Error(`${file}: ${edit.name} anchor not found (${version})`)
    if (count > 1 && afterCount === 0) throw new Error(`${file}: ${edit.name} anchor matched ${count} times (${version})`)
    throw new Error(`${file}: ${edit.name} mixed pristine and replacement blocks (${version})`)
  }
  return text
}

/** Preserve guardrail details instead of presenting every OpenRouter 403 as a bad key. */
export function patchProviderErrorClassification(runtimeRoot, writeFile = writeFileSync) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const version = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).version
  const updates = new Map()
  const originals = new Map()
  for (const [relative, edits] of Object.entries(PROVIDER_ERROR_CLASSIFICATION_EDITS)) {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    originals.set(path, original)
    const updated = transform(original, edits, relative, version)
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
