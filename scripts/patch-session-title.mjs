import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-session-title-all-prompts-llm'

function replaceOnce(text, before, after, file) {
  const count = text.split(before).length - 1
  if (count === 1) return text.replace(before, after)
  if (count === 0 && text.includes(after)) return text
  throw new Error(`${file}: session-title output anchor did not match exactly once`)
}

/** Unwrap recognized currentTitle JSON without accepting other JSON as a visible title. */
export function patchSessionTitle(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const updates = new Map()
  const edit = (relative, transform) => {
    const path = join(packageRoot, relative)
    updates.set(path, transform(readFileSync(path, 'utf8'), relative))
  }

  edit('src/index.ts', (text, file) => replaceOnce(text,
    'function titleFromOutput(text: string): string {\n  const line = text.split(/\\r?\\n/u)',
    `function titleFromOutput(text: string): string {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    let output: { currentTitle?: unknown } | null
    try { output = JSON.parse(trimmed) } catch { return '' }
    if (output !== null && typeof output === 'object' && !Array.isArray(output) && Object.keys(output).length === 1 && typeof output.currentTitle === 'string') {
      return titleFromOutput(output.currentTitle)
    }
    return ''
  }
  if (trimmed.startsWith('[')) {
    try { JSON.parse(trimmed); return '' } catch (error) {
      if (!/^\\[[A-Za-z][A-Za-z0-9 _-]*\\]\\s+\\S/u.test(trimmed)) return ''
    }
  }
  const line = text.split(/\\r?\\n/u)`, file))

  edit('lib/index.js', (text, file) => replaceOnce(text,
    'function titleFromOutput(text) {\n\tconst line = text.split(/\\r?\\n/u)',
    `function titleFromOutput(text) {
\tconst trimmed = text.trim()
\tif (trimmed.startsWith('{')) {
\t\tlet output
\t\ttry { output = JSON.parse(trimmed) } catch { return "" }
\t\tif (output !== null && typeof output === "object" && !Array.isArray(output) && Object.keys(output).length === 1 && typeof output.currentTitle === "string") {
\t\t\treturn titleFromOutput(output.currentTitle)
\t\t}
\t\treturn ""
\t}
\tif (trimmed.startsWith('[')) {
\t\ttry { JSON.parse(trimmed); return "" } catch (error) {
\t\t\tif (!/^\\[[A-Za-z][A-Za-z0-9 _-]*\\]\\s+\\S/u.test(trimmed)) return ""
\t\t}
\t}
\tconst line = text.split(/\\r?\\n/u)`, file))

  for (const [path, text] of updates) writeFileSync(path, text)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  patchSessionTitle(runtimeRoot)
  console.log(`Patched session-title provider in ${runtimeRoot}`)
}
