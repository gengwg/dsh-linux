import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { normalizeSessionTitle } from '@deepseek-ai/dsh-session-title'
import { toolTranscript } from './events.js'

const execFileAsync = promisify(execFile)
const MAX_DISCOVERY_BYTES = 10 * 1024 * 1024
const MAX_EXPORT_BYTES = 64 * 1024 * 1024
const unknownOperation = (error) => /unknown (command|subcommand)|unrecognized (command|subcommand)/i.test(`${error?.message ?? error}`)
const timeOf = (value, fallback = 0) => Number.isSafeInteger(value) && value >= 0 ? value : fallback

async function run(args, { env = process.env, timeout = 15_000, maxBuffer = MAX_EXPORT_BYTES } = {}) {
  return execFileAsync('opencode', args, { env: { ...process.env, ...env }, timeout, maxBuffer, encoding: 'utf8', windowsHide: true })
}

function summaries(rows, limit) {
  return rows.filter((row) => row && typeof row.id === 'string' && !row.parentID).map((row) => ({
    source: 'opencode', id: row.id,
    title: normalizeSessionTitle(row.title || row.id, 80),
    cwd: row.location?.directory ?? row.directory,
    updatedAt: timeOf(row.time?.updated ?? row.updated, timeOf(row.time?.created ?? row.created)),
  })).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
}

async function legacyIndex(env, limit) {
  const home = env.HOME || homedir()
  const base = join(env.XDG_DATA_HOME || join(home, '.local/share'), 'opencode', 'storage', 'session')
  const projects = await readdir(base, { withFileTypes: true }).catch(() => [])
  const rows = []
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const dir = join(base, project.name)
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        const value = JSON.parse(await (await import('node:fs/promises')).readFile(join(dir, entry.name), 'utf8'))
        const row = value.info ?? value
        if (row && typeof row === 'object') rows.push(row)
      } catch {}
    }
  }
  return summaries(rows, limit)
}

export async function listOpenCodeSessions({ env = process.env, limit = 50, exec = run } = {}) {
  try {
    const { stdout } = await exec(['--standalone', 'api', 'get', '/api/session', '--param', `limit=${limit}`, '--param', 'parentID=null'], { env, timeout: 15_000, maxBuffer: MAX_DISCOVERY_BYTES })
    if (Buffer.byteLength(stdout) > MAX_DISCOVERY_BYTES) throw new Error('OpenCode discovery output is too large')
    const parsed = JSON.parse(stdout)
    const rows = Array.isArray(parsed) ? parsed : parsed?.data
    if (!Array.isArray(rows)) throw new Error('unsupported OpenCode discovery response')
    return summaries(rows, limit)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    if (unknownOperation(error)) return legacyIndex(env, limit)
    throw error
  }
}

function v2Tool(block, warnings) {
  const state = block.state ?? {}
  const status = state.status ?? 'unknown'
  if (['pending', 'running', 'streaming'].includes(status)) warnings.push(`unfinished tool ${block.name} had status ${status}`)
  const output = (status === 'completed' || status === 'error') ? (state.content ?? []).map((part) => {
    if (part?.type === 'text') return part.text
    return `[unimported ${String(part?.type ?? 'unknown')} tool content]`
  }).join('\n') : undefined
  const error = status === 'error' ? state.error : undefined
  return toolTranscript({ source: 'opencode', name: block.name, input: state.input, output, error, status })
}

function normalizeV2(document, fallback, warnings) {
  const turns = []
  for (const message of document.messages) {
    if (message.type === 'user') {
      if (message.files?.length || message.agents?.length || message.skills?.length) throw new Error('unsupported visible content: OpenCode user attachment')
      if (typeof message.text !== 'string') throw new Error('unsupported visible content: OpenCode user message')
      turns.push({ time: timeOf(message.time?.created, document.info.time?.created ?? 0), user: message.text, assistant: [] })
      continue
    }
    if (['synthetic', 'system', 'skill', 'shell', 'compaction', 'idle', 'agent-switched', 'model-switched', 'location-switched'].includes(message.type)) continue
    if (message.type !== 'assistant') throw new Error(`unsupported OpenCode export message: ${String(message.type)}`)
    if (!Array.isArray(message.content)) throw new Error('unsupported OpenCode assistant content')
    const current = turns.at(-1)
    if (!current) {
      warnings.push('assistant content before the first user prompt was omitted')
      continue
    }
    for (const block of message.content) {
      if ((block?.type === 'text' || block?.type === 'reasoning') && typeof block.text === 'string') current.assistant.push({ type: block.type, text: block.text })
      else if (block?.type === 'tool') current.assistant.push(v2Tool(block, warnings))
      else throw new Error(`unsupported visible content: ${String(block?.type)}`)
    }
  }
  return turns
}

function normalizeV1(document, fallback, warnings) {
  const turns = []
  for (const { info, parts } of document.messages) {
    if (!info || !Array.isArray(parts)) throw new Error('unsupported OpenCode V1 message')
    if (info.role === 'user') {
      const texts = []
      for (const part of parts) {
        if (part?.type === 'text' && typeof part.text === 'string') texts.push(part.text)
        else if (!['step-start', 'step-finish'].includes(part?.type)) throw new Error(`unsupported visible content: ${String(part?.type)}`)
      }
      if (texts.length) turns.push({ time: timeOf(info.time?.created, document.info.time?.created ?? 0), user: texts.join('\n'), assistant: [] })
      continue
    }
    if (info.role !== 'assistant') continue
    const current = turns.at(-1)
    if (!current) {
      warnings.push('assistant content before the first user prompt was omitted')
      continue
    }
    for (const part of parts) {
      if ((part?.type === 'text' || part?.type === 'reasoning') && typeof part.text === 'string') current.assistant.push({ type: part.type, text: part.text })
      else if (part?.type === 'tool') {
        const state = part.state ?? {}
        const status = state.status ?? 'unknown'
        if (['pending', 'running'].includes(status)) warnings.push(`unfinished tool ${part.tool} had status ${status}`)
        current.assistant.push(toolTranscript({ source: 'opencode', name: part.tool, input: state.input, output: state.output, error: state.error, status }))
      } else if (!['step-start', 'step-finish', 'snapshot', 'patch', 'agent', 'retry', 'compaction', 'subtask'].includes(part?.type)) throw new Error(`unsupported visible content: ${String(part?.type)}`)
    }
  }
  return turns
}

export function parseOpenCodeExport(document, fallback = {}) {
  if (!document || typeof document !== 'object' || !document.info || !Array.isArray(document.messages)) throw new Error('unsupported OpenCode export')
  const v1 = document.messages.every((message) => message && typeof message === 'object' && 'info' in message && 'parts' in message)
    || (document.messages.length === 0 && typeof document.info.directory === 'string')
  const v2 = document.messages.every((message) => message && typeof message === 'object' && typeof message.type === 'string')
    || (document.messages.length === 0 && typeof document.info.location?.directory === 'string')
  if (!v1 && !v2) throw new Error('unsupported OpenCode export message shapes')
  if (v1 && v2 && document.messages.length > 0) throw new Error('ambiguous OpenCode export')
  const cwd = document.info.location?.directory ?? document.info.directory ?? fallback.cwd
  if (!isAbsolute(cwd ?? '')) throw new Error('OpenCode session has no absolute project directory')
  const id = document.info.id ?? fallback.id
  if (typeof id !== 'string' || !id) throw new Error('OpenCode export has no session id')
  const warnings = []
  const turns = v1 ? normalizeV1(document, fallback, warnings) : normalizeV2(document, fallback, warnings)
  if (turns.length === 0) throw new Error('conversation has no user turns')
  return {
    source: 'opencode', id,
    title: normalizeSessionTitle(document.info.title || fallback.title || id, 80), cwd,
    updatedAt: timeOf(document.info.time?.updated ?? document.info.updated, 0), turns, warnings,
  }
}

export async function readOpenCodeSession({ env = process.env, id, exec = run } = {}) {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new Error('invalid OpenCode session id')
  let legacy = false
  try {
    await exec(['session', 'export', '--help'], { env, timeout: 5_000, maxBuffer: 1024 * 1024 })
  } catch (error) {
    if (!unknownOperation(error)) throw error
    legacy = true
  }
  const args = legacy ? ['export', id] : ['session', 'export', id]
  const { stdout } = await exec(args, { env, timeout: 30_000, maxBuffer: MAX_EXPORT_BYTES })
  if (Buffer.byteLength(stdout) > MAX_EXPORT_BYTES) throw new Error('OpenCode export is too large')
  let document
  try { document = JSON.parse(stdout) } catch { throw new Error('OpenCode export is not valid JSON') }
  return parseOpenCodeExport(document, { id })
}
