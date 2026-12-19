import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-llm-pi-ai'
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

export const PROVIDER_ERROR_CLASSIFICATION_EDITS = {
  'src/stream.ts': [
    {
      name: 'guardrail failure ordering',
      before: `  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (/\\b(?:401|403)\\b/.test(statusSource)) return 'AUTH'
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE`,
      after: `  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (isQuotaExceededError(message) || /\\bbudget limit exceeded\\b/i.test(message)) return QUOTA_EXCEEDED_CODE
  if (/\\b403\\b/.test(statusSource) && /request blocked by content filter/i.test(message)) return 'INVALID_REQUEST'
  if (/\\b(?:401|403)\\b/.test(statusSource)) return 'AUTH'`,
    },
  ],
  'lib/index.js': [
    {
      name: 'guardrail failure ordering',
      before: `\tconst statusSource = status === void 0 ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status);
\tif (/\\b(?:401|403)\\b/.test(statusSource)) return "AUTH";
\tif (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE;`,
      after: `\tconst statusSource = status === void 0 ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status);
\tif (isQuotaExceededError(message) || /\\bbudget limit exceeded\\b/i.test(message)) return QUOTA_EXCEEDED_CODE;
\tif (/\\b403\\b/.test(statusSource) && /request blocked by content filter/i.test(message)) return "INVALID_REQUEST";
\tif (/\\b(?:401|403)\\b/.test(statusSource)) return "AUTH";`,
    },
  ],
}

const EXPECTED = {
  'src/stream.ts': {
    pristine: 'c9227c1ac41305c315303866a38ef4b974d1a2cfd5bb713be49a880cea3743e8',
    patched: '2e591860552573860ef4a7670eddd232b2ed8ff11d4d631ae55084d0b35cfa4b',
  },
  'lib/index.js': {
    pristine: 'ed9e91ce1ee502cf9838a6ccd9dc718fe9ec46b49d99eeb3134135e14b19e83d',
    patched: 'a7e9f8cca7c300515ab41b0b89e4e58bc3ddafa1d2e242073236340b452cc917',
  },
}

function transform(text, edits, file) {
  for (const edit of edits) {
    const count = text.split(edit.before).length - 1
    if (count === 1) text = text.replace(edit.before, edit.after)
    else if (count === 0 && text.includes(edit.after)) continue
    else throw new Error(`${file}: provider error classification ${edit.name} anchor did not match exactly once`)
  }
  return text
}

/** Preserve guardrail details instead of presenting every OpenRouter 403 as a bad key. */
export function patchProviderErrorClassification(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const updates = new Map()
  for (const [relative, edits] of Object.entries(PROVIDER_ERROR_CLASSIFICATION_EDITS)) {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    const beforeHash = sha256(original)
    const expected = EXPECTED[relative]
    if (beforeHash === expected.patched) {
      updates.set(path, original)
      continue
    }
    if (beforeHash !== expected.pristine) throw new Error(`${relative}: provider error classification content anchor is unrecognized`)
    const updated = transform(original, edits, relative)
    if (sha256(updated) !== expected.patched) throw new Error(`${relative}: provider error classification patched content hash mismatch`)
    updates.set(path, updated)
  }
  for (const [path, text] of updates) writeFileSync(path, text)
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
