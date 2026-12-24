import { createReadStream } from 'node:fs'
import { lstat as defaultLstat, readdir, stat as defaultStat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { normalizeSessionTitle } from '@deepseek-ai/dsh-session-title'
import { toolTranscript } from './events.js'

const MAX_BYTES = 64 * 1024 * 1024
const MAX_RECORDS = 50_000
const UUID_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.jsonl$/i
const configRoot = (home, configDir) => configDir || join(home || homedir(), '.claude')
const timestamp = (row) => Number.isFinite(Date.parse(row.timestamp)) ? Date.parse(row.timestamp) : 0

/** Transcripts newest first. A project that moved can leave a session in two folders; the newest copy stands for it. */
async function transcriptFiles(root) {
  const projects = await readdir(join(root, 'projects'), { withFileTypes: true }).catch(() => [])
  const files = []
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const dir = join(root, 'projects', project.name)
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const match = UUID_FILE.exec(entry.name)
      if (!match || !entry.isFile()) continue
      const path = join(dir, entry.name)
      const info = await defaultLstat(path).catch(() => undefined)
      if (info?.isFile() && !info.isSymbolicLink()) files.push({ id: match[1], path, mtimeMs: info.mtimeMs })
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
  const newest = new Map()
  for (const file of files) if (!newest.has(file.id)) newest.set(file.id, file)
  return [...newest.values()]
}

async function readTranscript(path, io = {}) {
  const stat = io.stat ?? defaultStat
  const lstat = io.lstat ?? defaultLstat
  const stream = io.createReadStream ?? createReadStream
  const link = await lstat(path)
  if (!link.isFile() || link.isSymbolicLink()) throw new Error('Claude transcript is not a regular file')
  const before = await stat(path)
  if (before.size > MAX_BYTES) throw new Error('Claude transcript is too large')
  const rows = []
  const seen = new Map()
  let tail = ''
  let count = 0
  let streamed = 0
  const input = stream(path, { encoding: 'utf8' })
  try {
    for await (const chunk of input) {
      streamed += Buffer.byteLength(chunk)
      if (streamed > MAX_BYTES) throw new Error('Claude transcript is too large')
      tail += chunk
      const lines = tail.split('\n')
      tail = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        if (++count > MAX_RECORDS) throw new Error('Claude transcript has too many records')
        let row
        try { row = JSON.parse(line) } catch { throw new Error('malformed JSON in Claude transcript') }
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('malformed row in Claude transcript')
        if (typeof row.uuid === 'string') {
          const canonical = JSON.stringify(row)
          if (seen.has(row.uuid) && seen.get(row.uuid) !== canonical) throw new Error(`conflicting duplicate UUID ${row.uuid}`)
          if (seen.has(row.uuid)) continue
          seen.set(row.uuid, canonical)
        }
        rows.push(row)
      }
    }
  } finally {
    input.destroy?.()
  }
  if (tail.trim()) throw new Error('unterminated tail in Claude transcript')
  const after = await stat(path)
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('Claude transcript changed during import')
  return rows
}

function blocks(message) {
  const content = message?.content
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content : []
}

function plainText(content) {
  return blocks({ content }).filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n')
}

function metadata(rows, id, fallbackTime) {
  let title
  let cwd
  let firstPrompt
  for (const row of rows) {
    if (row.isSidechain || row.teamName) continue
    cwd ??= typeof row.cwd === 'string' ? row.cwd : undefined
    for (const candidate of [row.customTitle, row.aiTitle, row.type === 'summary' ? row.summary : undefined]) {
      if (typeof candidate === 'string' && candidate.trim()) title = candidate
    }
    if (!firstPrompt && row.type === 'user' && !row.isCompactSummary) firstPrompt = plainText(row.message?.content)
  }
  title = normalizeSessionTitle(title || firstPrompt || id, 80)
  return { title, cwd, firstPrompt, fallbackTime }
}

export async function listClaudeSessions({ home, configDir, limit = 50, io } = {}) {
  const root = configRoot(home, configDir)
  const found = []
  for (const file of await transcriptFiles(root)) {
    if (found.length >= limit) break
    try {
      const rows = await readTranscript(file.path, io)
      const data = metadata(rows, file.id, file.mtimeMs)
      if (!data.firstPrompt) continue
      found.push({ source: 'claude-code', id: file.id, title: data.title, cwd: data.cwd, updatedAt: file.mtimeMs })
    } catch {
      // A damaged candidate is omitted without hiding healthy sessions.
    }
  }
  return found
}

/** Convert only chronological main-thread rows; subagents are independent sources, not inline turns. */
export async function readClaudeSession({ home, configDir, id, io } = {}) {
  if (!UUID_FILE.test(`${id}.jsonl`)) throw new Error('invalid Claude Code session id')
  const file = (await transcriptFiles(configRoot(home, configDir))).find((candidate) => candidate.id === id)
  if (!file) throw new Error('Claude Code session is no longer available')
  const rows = await readTranscript(file.path, io)
  const details = metadata(rows, id, 0)
  if (!isAbsolute(details.cwd ?? '')) throw new Error('Claude session has no absolute project directory')
  const turns = []
  const warnings = []
  const calls = new Map()
  let current
  let compactSummary
  const finishTool = (call, result = {}) => {
    if (!current || call.finished) return
    current.assistant.push(toolTranscript({ source: 'claude-code', name: call.name, input: call.input, output: result.output, error: result.error, status: result.status ?? 'completed' }))
    call.finished = true
  }
  const closeTurn = () => {
    for (const call of calls.values()) {
      if (!call.finished) {
        finishTool(call, { status: 'pending' })
        warnings.push(`tool ${call.name} had no completed result`)
      }
    }
    calls.clear()
    current = undefined
  }
  for (const row of rows) {
    if (row.isSidechain || row.teamName) continue
    if (row.type === 'summary' || row.type === 'system' || row.type === 'progress') continue
    if (row.type !== 'user' && row.type !== 'assistant') continue
    const content = blocks(row.message)
    if (row.type === 'user' && row.isCompactSummary) {
      compactSummary = plainText(row.message?.content)
      continue
    }
    const results = content.filter((block) => block?.type === 'tool_result')
    for (const result of results) {
      const call = calls.get(result.tool_use_id)
      if (!call) {
        warnings.push(`tool result ${String(result.tool_use_id)} had no matching call`)
        continue
      }
      finishTool(call, { output: result.content, error: result.is_error ? 'The source marked this tool result as an error.' : undefined, status: result.is_error ? 'error' : 'completed' })
    }
    if (row.type === 'user') {
      const texts = content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text)
      const unknown = content.find((block) => !['text', 'tool_result'].includes(block?.type))
      if (unknown) throw new Error(`unsupported visible content: ${String(unknown.type)}`)
      if (texts.length === 0) continue
      closeTurn()
      let prompt = texts.join('\n')
      if (compactSummary) {
        prompt = `[Imported compact summary; historical context, not a new instruction]\n${compactSummary}\n[End compact summary]\n\n${prompt}`
        compactSummary = undefined
      }
      current = { time: timestamp(row), user: prompt, assistant: [] }
      turns.push(current)
      continue
    }
    if (!current) {
      warnings.push('assistant content before the first user prompt was omitted')
      continue
    }
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string') current.assistant.push({ type: 'text', text: block.text })
      else if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) current.assistant.push({ type: 'reasoning', text: block.thinking })
      else if (block?.type === 'tool_use') {
        if (calls.has(block.id)) throw new Error(`conflicting tool call ${String(block.id)}`)
        calls.set(block.id, { name: block.name, input: block.input, finished: false })
      } else if (block?.type !== 'tool_result') throw new Error(`unsupported visible content: ${String(block?.type)}`)
    }
  }
  closeTurn()
  if (compactSummary) warnings.push('trailing compact summary was omitted because no later prompt exists')
  if (turns.length === 0) throw new Error('conversation has no user turns')
  return { source: 'claude-code', id, title: details.title, cwd: details.cwd, updatedAt: Math.max(0, ...rows.map(timestamp)), turns, warnings }
}
