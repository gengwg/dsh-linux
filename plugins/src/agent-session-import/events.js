import { createHash, randomUUID } from 'node:crypto'
import { MessageId } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { normalizeSessionTitle } from '@deepseek-ai/dsh-session-title'

const IMPORT_SOURCE = { provider: 'dsh-linux-import', model: 'dsh-linux-import' }
const TOOL_TEXT_LIMIT = 32 * 1024

/** Stable identity makes retries idempotent, including after a crashed ledger write. */
export function importedSessionId(source, id) {
  const bytes = createHash('sha256').update(`dsh-linux-session-import\0${source}\0${id}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return SessionId(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`)
}

function text(value) {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try { return JSON.stringify(value, null, 2) } catch { return String(value) }
}

function bounded(value, limit = TOOL_TEXT_LIMIT) {
  const raw = text(value)
  const bytes = Buffer.from(raw)
  if (bytes.length <= limit) return raw
  return `${bytes.subarray(0, limit).toString('utf8')}\n[truncated at ${limit} bytes]`
}

/** Historical tool activity is context, never an executable DSH call. */
export function toolTranscript({ source, name, input, output, error, status = 'completed' }) {
  const sections = [`[Imported tool activity from ${source}: ${String(name)}; status: ${String(status)}]`]
  if (input !== undefined) sections.push(`Input:\n${bounded(input)}`)
  if (output !== undefined) sections.push(`Output:\n${bounded(output)}`)
  if (error !== undefined) sections.push(`Error:\n${bounded(error)}`)
  return { type: 'text', text: sections.join('\n\n') }
}

/** Build a complete native seed without source provider, model or preset state. */
export function buildSessionEvents(conversation, { createId = randomUUID, maxTitleBytes = 80 } = {}) {
  if (!Array.isArray(conversation?.turns) || conversation.turns.length === 0) throw new Error('conversation has no user turns')
  const events = []
  let time = 0
  const at = (value) => {
    if (Number.isSafeInteger(value) && value >= 0) time = Math.max(time, value)
    return time
  }
  const add = (type, data, extra = {}) => {
    const seq = SessionSeq(events.length)
    events.push({ type, data, seq, time, ...extra })
  }
  for (const [index, imported] of conversation.turns.entries()) {
    const turn = index + 1
    const step = 1
    at(imported.time)
    add('turn/start', { turn })
    add('step/start', { turn, step })
    if (turn === 1) {
      const message = { id: MessageId(createId()), role: 'system', content: [], source: { kind: 'system-prompt' } }
      add('system/message', { turn, step, message }, { surfaceOp: 'append' })
    }
    const user = { id: MessageId(createId()), role: 'user', content: [{ type: 'text', text: String(imported.user ?? '') }], source: { kind: 'user' } }
    add('user/message', user, { surfaceOp: 'append' })
    const content = (imported.assistant ?? []).filter((block) => (block?.type === 'text' || block?.type === 'reasoning') && typeof block.text === 'string' && block.text.length > 0)
      .map((block) => ({ type: block.type, text: block.text }))
    if (content.length > 0) {
      const message = { id: MessageId(createId()), role: 'assistant', content, source: { kind: 'model', ...IMPORT_SOURCE } }
      add('assistant/message', { turn, step, message, stream: [] }, { surfaceOp: 'append' })
    }
    add('step/end', { turn, step })
    add('turn/end', {
      turn,
      reason: content.length > 0 ? { kind: 'completed' } : { kind: 'error', error: { code: 'DSH_LINUX_IMPORT_NO_REPLY', message: 'The source conversation has no importable reply to this message.' } },
    })
    if (turn === 1 && typeof conversation.title === 'string') {
      const title = normalizeSessionTitle(conversation.title, maxTitleBytes)
      if (title) add('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
    }
  }
  return events
}
