import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commitRuntimeUpdates } from './patch-session-workspace-move.mjs'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-session-title-all-prompts-llm'

function replaceOnce(text, before, after, file) {
  const count = text.split(before).length - 1
  if (count === 1) return text.replace(before, after)
  if (count === 0 && text.includes(after)) return text
  throw new Error(`${file}: session-title patch anchor did not match exactly once`)
}

// Unwrap recognized currentTitle JSON without accepting other JSON as a visible title.
const OUTPUT_TS = [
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
  const line = text.split(/\\r?\\n/u)`,
]

const OUTPUT_JS = [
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
\tconst line = text.split(/\\r?\\n/u)`,
]

// Send the newest prompts that fit maxInputBytes. Upstream sends every prompt,
// and the executor refuses input over the limit, so a long session's title
// stops updating and a bare /rename fails.
const FIT_DOC = `/**
 * The newest messages whose framed input fits maxInputBytes, oldest first.
 * currentTitle carries the earlier topic. A newest message too large on its own
 * keeps its start, which usually states the task.
 */`

const FIT_TS = [
  '${JSON.stringify(messages)}`\n}\n\n/** Asterisk emphasis',
  `\${JSON.stringify(messages)}\`
}

${FIT_DOC}
function fitMessages(
  messages: readonly SessionTitleUserMessage[],
  currentTitle: string | undefined,
  maxInputBytes: number,
): readonly SessionTitleUserMessage[] {
  const fits = (candidate: readonly SessionTitleUserMessage[]): boolean =>
    Buffer.byteLength(frameMessages(candidate, currentTitle), 'utf8') <= maxInputBytes
  const newest = messages.at(-1)
  if (newest === undefined || fits(messages)) return messages
  if (!fits([newest])) {
    const chars = Array.from(newest.text)
    let low = 0
    let high = chars.length
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (fits([{ seq: newest.seq, text: chars.slice(0, mid).join('') }])) low = mid
      else high = mid - 1
    }
    return [{ seq: newest.seq, text: chars.slice(0, low).join('') }]
  }
  let bytes = Buffer.byteLength(frameMessages([], currentTitle), 'utf8') + Buffer.byteLength(JSON.stringify(newest), 'utf8')
  let start = messages.length - 1
  while (start > 0) {
    // Each older element adds its serialized bytes and one array comma.
    const nextBytes = bytes + 1 + Buffer.byteLength(JSON.stringify(messages[start - 1]), 'utf8')
    if (nextBytes > maxInputBytes) break
    bytes = nextBytes
    start -= 1
  }
  return messages.slice(start)
}

/** Asterisk emphasis`,
]

const FIT_JS = [
  '${JSON.stringify(messages)}`;\n}\n/** Asterisk emphasis',
  `\${JSON.stringify(messages)}\`;
}
${FIT_DOC}
function fitMessages(messages, currentTitle, maxInputBytes) {
\tconst fits = (candidate) => Buffer.byteLength(frameMessages(candidate, currentTitle), "utf8") <= maxInputBytes;
\tconst newest = messages.at(-1);
\tif (newest === void 0 || fits(messages)) return messages;
\tif (!fits([newest])) {
\t\tconst chars = Array.from(newest.text);
\t\tlet low = 0;
\t\tlet high = chars.length;
\t\twhile (low < high) {
\t\t\tconst mid = Math.ceil((low + high) / 2);
\t\t\tif (fits([{ seq: newest.seq, text: chars.slice(0, mid).join('') }])) low = mid;
\t\t\telse high = mid - 1;
\t\t}
\t\treturn [{ seq: newest.seq, text: chars.slice(0, low).join('') }];
\t}
\tlet bytes = Buffer.byteLength(frameMessages([], currentTitle), "utf8") + Buffer.byteLength(JSON.stringify(newest), "utf8");
\tlet start = messages.length - 1;
\twhile (start > 0) {
\t\t// Each older element adds its serialized bytes and one array comma.
\t\tconst nextBytes = bytes + 1 + Buffer.byteLength(JSON.stringify(messages[start - 1]), "utf8");
\t\tif (nextBytes > maxInputBytes) break;
\t\tbytes = nextBytes;
\t\tstart -= 1;
\t}
\treturn messages.slice(start);
}
/** Asterisk emphasis`,
]

const GENERATE_TS = [
  `      const messageSeqs = request.messages.map(message => message.seq)
      const anchor = request.currentTitle?.source.kind === 'provider' ? request.currentTitle.title : undefined
      const response = await executeSessionTitleLlm(ctx, resolved, request, name, {
        slot,
        system: systemPrompt(resolved, anchor !== undefined),
        input: frameMessages(request.messages, anchor),`,
  `      const anchor = request.currentTitle?.source.kind === 'provider' ? request.currentTitle.title : undefined
      const messages = fitMessages(request.messages, anchor, resolved.maxInputBytes)
      const messageSeqs = messages.map(message => message.seq)
      const response = await executeSessionTitleLlm(ctx, resolved, request, name, {
        slot,
        system: systemPrompt(resolved, anchor !== undefined),
        input: frameMessages(messages, anchor),`,
]

const GENERATE_JS = [
  `\t\t\tconst messageSeqs = request.messages.map((message) => message.seq);
\t\t\tconst anchor = request.currentTitle?.source.kind === "provider" ? request.currentTitle.title : void 0;
\t\t\tconst response = await executeSessionTitleLlm(ctx, resolved, request, name, {
\t\t\t\tslot,
\t\t\t\tsystem: systemPrompt(resolved, anchor !== void 0),
\t\t\t\tinput: frameMessages(request.messages, anchor),`,
  `\t\t\tconst anchor = request.currentTitle?.source.kind === "provider" ? request.currentTitle.title : void 0;
\t\t\tconst messages = fitMessages(request.messages, anchor, resolved.maxInputBytes);
\t\t\tconst messageSeqs = messages.map((message) => message.seq);
\t\t\tconst response = await executeSessionTitleLlm(ctx, resolved, request, name, {
\t\t\t\tslot,
\t\t\t\tsystem: systemPrompt(resolved, anchor !== void 0),
\t\t\t\tinput: frameMessages(messages, anchor),`,
]

/** [upstream text, patched text] pairs for each file of the provider package. */
export const SESSION_TITLE_EDITS = {
  'src/index.ts': [OUTPUT_TS, FIT_TS, GENERATE_TS],
  'lib/index.js': [OUTPUT_JS, FIT_JS, GENERATE_JS],
}

/** Patch the runtime's all-prompts title provider; edits already applied are left alone. */
export function patchSessionTitle(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const updates = new Map()
  for (const [relative, edits] of Object.entries(SESSION_TITLE_EDITS)) {
    const path = join(packageRoot, relative)
    let text = readFileSync(path, 'utf8')
    for (const [before, after] of edits) text = replaceOnce(text, before, after, relative)
    updates.set(path, text)
  }
  commitRuntimeUpdates(updates)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  patchSessionTitle(runtimeRoot)
  console.log(`Patched session-title provider in ${runtimeRoot}`)
}
