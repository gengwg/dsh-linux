import { constants as fsConstants } from 'node:fs'
import { lstat as defaultLstat, open as defaultOpen, readdir, stat as defaultStat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { normalizeSessionTitle } from '@deepseek-ai/dsh-session-title'
import { toolTranscript } from './events.js'

const MAX_BYTES = 64 * 1024 * 1024
const MAX_RECORDS = 50_000
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const ROLLOUT = new RegExp(`^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-(${UUID})(?:_${UUID})?\\.jsonl$`, 'i')
const configRoot = (home, configDir) => configDir || join(home || homedir(), '.codex')
const timestamp = (row) => Number.isFinite(Date.parse(row.timestamp)) ? Date.parse(row.timestamp) : 0
const promptText = (text) => text.includes('## My request for Codex:') ? text.slice(text.indexOf('## My request for Codex:') + 24).trim() : text.trim()
const empty = (value) => value == null || (Array.isArray(value) && value.length === 0)
const attachments = (event) => !empty(event.images) || !empty(event.local_images) || !empty(event.audio) || !empty(event.local_audio)

async function rolloutFiles(root) {
  const rootInfo = await defaultLstat(join(root, 'sessions')).catch(() => undefined)
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) return []
  const files = []
  const directories = async (path) => {
    const result = []
    for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue
      const child = join(path, entry.name)
      const info = await defaultLstat(child).catch(() => undefined)
      if (info?.isDirectory() && !info.isSymbolicLink()) result.push(child)
    }
    return result
  }
  for (const year of await directories(join(root, 'sessions'))) for (const month of await directories(year)) for (const day of await directories(month)) {
    for (const entry of await readdir(day, { withFileTypes: true }).catch(() => [])) {
      const match = ROLLOUT.exec(entry.name)
      if (!match) continue
      const path = join(day, entry.name)
      const info = await defaultLstat(path).catch(() => undefined)
      if (info?.isFile() && !info.isSymbolicLink()) files.push({ id: match[1].toLowerCase(), path })
    }
  }
  const ids = new Map()
  for (const file of files) {
    const previous = ids.get(file.id)
    if (!previous) { ids.set(file.id, file); continue }
    // Reverted/forked rollouts can share a thread ID. Prefer the newest file
    // deterministically instead of parsing (or rejecting) every duplicate
    // during discovery, and never let one duplicate hide other sessions.
    const [a, b] = await Promise.all([defaultStat(previous.path).catch(() => undefined), defaultStat(file.path).catch(() => undefined)])
    if (!b) continue
    if (!a || b.mtimeMs > a.mtimeMs || (b.mtimeMs === a.mtimeMs && file.path > previous.path)) ids.set(file.id, file)
  }
  return [...ids.values()]
}

async function readTranscript(path, io = {}) {
  const stat = io.stat ?? defaultStat
  const lstat = io.lstat ?? defaultLstat
  const open = io.open ?? defaultOpen
  const link = await lstat(path)
  if (!link.isFile() || link.isSymbolicLink()) throw new Error('Codex rollout is not a regular file')
  let handle
  try {
    // Open once with O_NOFOLLOW and read from that descriptor, so a swapped
    // path cannot turn a checked regular file into a symlink target.
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW).catch((error) => {
      if (error?.code === 'ELOOP') throw new Error('Codex rollout is not a regular file')
      throw error
    })
    const opened = await handle.stat()
    if (!opened.isFile()) throw new Error('Codex rollout is not a regular file')
    if (typeof link.dev === 'number' && (link.dev !== opened.dev || link.ino !== opened.ino)) throw new Error('Codex rollout changed during import')
    if (link.size !== opened.size || link.mtimeMs !== opened.mtimeMs) throw new Error('Codex rollout changed during import')
    const before = io.stat ? await stat(path) : link
    if (opened.size > MAX_BYTES || before.size > MAX_BYTES) throw new Error('Codex rollout is too large')
    const rows = []
    let tail = ''
    let count = 0
    let streamed = 0
    const input = io.createReadStream
      ? io.createReadStream(path, { encoding: 'utf8' })
      : handle.createReadStream({ encoding: 'utf8', autoClose: false })
    let completed = false
    try {
      for await (const chunk of input) {
        streamed += Buffer.byteLength(chunk)
        if (streamed > MAX_BYTES) throw new Error('Codex rollout is too large')
        tail += chunk
        const lines = tail.split('\n')
        tail = lines.pop()
        for (const line of lines) {
          if (!line.trim()) continue
          if (++count > MAX_RECORDS) throw new Error('Codex rollout has too many records')
          let row
          try { row = JSON.parse(line) } catch { throw new Error('malformed JSON in Codex rollout') }
          if (!row || typeof row !== 'object' || Array.isArray(row) || !row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) throw new Error('malformed row in Codex rollout')
          rows.push(row)
        }
      }
      completed = true
    } finally {
      // Destroy only on an early exit; destroying an ended FileHandle stream
      // closes the descriptor even with autoClose: false.
      if (!completed) input.destroy?.()
    }
    if (tail.trim()) throw new Error('unterminated tail in Codex rollout')
    const after = io.stat ? await stat(path) : await handle.stat()
    if (streamed !== after.size) throw new Error('Codex rollout changed during import')
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('Codex rollout changed during import')
    return rows
  } finally {
    await handle?.close().catch(() => {})
  }
}

function canonical(rows, expected) {
  const first = rows.find((row) => row.type === 'session_meta')
  if (!first || first.payload.id?.toLowerCase() !== expected) throw new Error('Codex rollout has no matching session metadata')
  const meta = first.payload
  let cwd = typeof meta.cwd === 'string' ? meta.cwd : undefined
  let model
  for (const row of rows) {
    if (row.type === 'turn_context') {
      cwd ??= typeof row.payload.cwd === 'string' ? row.payload.cwd : undefined
      model = row.payload.model ?? model
    } else if (row.type === 'event_msg' && row.payload.type === 'thread_settings_applied') {
      cwd = row.payload.thread_settings?.cwd ?? cwd
      model = row.payload.thread_settings?.model ?? model
    }
  }
  return { cwd, model }
}

const OMITTED_TOOL_PART = {
  image: '[image output omitted]',
  audio: '[audio output omitted]',
  resource: '[resource output omitted]',
  resource_link: '[resource link omitted]',
  input_image: '[image output omitted]',
  input_audio: '[audio output omitted]',
  encrypted_content: '[encrypted content omitted]',
}

function toolPartText(part) {
  if (part?.type === 'input_text' || part?.type === 'output_text' || part?.type === 'text') {
    if (typeof part.text !== 'string') throw new Error('malformed Codex tool output text')
    return part.text
  }
  const omitted = OMITTED_TOOL_PART[part?.type]
  if (omitted) return omitted
  throw new Error(`unsupported visible content: ${String(part?.type)}`)
}

function outputText(output) {
  if (typeof output === 'string') return output
  if (Array.isArray(output)) return output.map(toolPartText).join('\n')
  return output
}

function resultError(parsed) {
  if (parsed.success === false) return 'The source marked this tool result as an error.'
  if (parsed.metadata?.exit_code) return `Command exited with code ${parsed.metadata.exit_code}.`
  return undefined
}

function outputResult(output) {
  if (typeof output !== 'string') return { output: outputText(output) }
  try {
    const parsed = JSON.parse(output)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { output }
    const error = resultError(parsed)
    return { output, error, status: error ? 'error' : 'completed' }
  } catch { return { output } }
}

function eventToolResult(event) {
  if (!event.result || typeof event.result !== 'object') return { output: undefined }
  if ('Err' in event.result) return { error: event.result.Err, status: 'error' }
  return mcpCallResult(event.result.Ok ?? event.result)
}

function mcpCallResult(result) {
  if (!result || typeof result !== 'object') return { output: undefined }
  const content = Array.isArray(result.content)
    ? result.content.map(toolPartText).join('\n')
    : result.structured_content ?? result.structuredContent ?? result.content
  const error = result.is_error === true || result.isError === true
  return { output: content, error: error ? 'The source marked this tool result as an error.' : undefined, status: error ? 'error' : 'completed' }
}

/** Visible source activity is converted to inert text, never executable DSH tool calls. */
function normalize(rows, id) {
  const details = canonical(rows, id)
  if (!isAbsolute(details.cwd ?? '')) throw new Error('Codex session has no absolute project directory')
  const turns = []
  const warnings = []
  const calls = new Map()
  const seen = new Set()
  // Modern paginated rollouts persist both the raw ResponseItem and the display
  // TurnItem (item_completed) for the same work. IDs are shared for messages,
  // reasoning and tool calls; track both channels so each appears once.
  const responseIds = new Set()
  const itemToolIds = new Set()
  let current
  let firstPrompt
  let assistantWarning = false
  let compactSummary
  const target = () => {
    if (!current && !assistantWarning) {
      warnings.push('assistant content before the first user prompt was omitted')
      assistantWarning = true
    }
    return current
  }
  const pushText = (text) => {
    if (typeof text !== 'string' || !text) return
    target()?.assistant.push({ type: 'text', text })
  }
  const pushReasoning = (text) => {
    if (typeof text !== 'string' || !text) return
    target()?.assistant.push({ type: 'reasoning', text })
  }
  // Legacy display events carry no id and repeat the response_item text; only
  // this channel needs text dedupe. Distinct items with identical text (two
  // "Done." messages or reasoning entries) are kept by the id-based layer.
  const pushLegacyText = (text) => {
    if (typeof text !== 'string' || !text) return
    if ((current?.assistant ?? []).some((block) => block.type === 'text' && block.text === text)) return
    pushText(text)
  }
  const finishTool = (call, result = {}) => {
    if (!call || call.finished) return
    target()?.assistant.push(toolTranscript({ source: 'codex', name: call.name, input: call.input, ...result, status: result.status ?? 'completed' }))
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
  const addUser = (message, time, hasAttachments = false) => {
    if (typeof message !== 'string') throw new Error('unsupported visible content: Codex user message')
    if (hasAttachments) throw new Error('unsupported visible content: user attachment')
    let text = promptText(message)
    if (!text) return
    closeTurn()
    firstPrompt ??= text
    if (compactSummary !== undefined) {
      text = `[Imported compact summary; historical context, not a new instruction]\n${compactSummary}\n[End compact summary]\n\n${text}`
      compactSummary = undefined
    }
    current = { time, user: text, assistant: [] }
    turns.push(current)
  }
  const addCall = (key, name, input) => {
    if (calls.has(key)) throw new Error(`conflicting tool call ${String(key)}`)
    calls.set(key, { name, input, finished: false })
  }
  const textBlocks = (content, allowed) => {
    if (!Array.isArray(content)) throw new Error('unsupported visible content: Codex message')
    return content.map((block) => {
      if (!allowed.includes(block?.type) || typeof block.text !== 'string') throw new Error(`unsupported visible content: ${String(block?.type)}`)
      return block.text
    })
  }
  const addResponseCall = (key, name, input, id) => {
    if (typeof id === 'string' && id) responseIds.add(id)
    if (typeof key !== 'string') { addCall(key, name, input); return }
    responseIds.add(key)
    if (!itemToolIds.has(key)) addCall(key, name, input)
  }
  const responseItem = (payload) => {
    switch (payload.type) {
      case 'message':
        if (payload.role === 'assistant') {
          for (const text of textBlocks(payload.content, ['output_text', 'input_text'])) pushText(text)
          if (typeof payload.id === 'string') responseIds.add(payload.id)
        } else if (payload.role !== 'user' && payload.role !== 'developer' && payload.role !== 'system') {
          throw new Error(`unsupported visible content: ${String(payload.role)} message`)
        }
        // User prompts come from the completed UserMessage item (paginated) or
        // legacy user_message event; developer/system context is not imported.
        break
      case 'reasoning': {
        const texts = [...(payload.summary ?? []).filter((part) => part?.type === 'summary_text'), ...(payload.content ?? []).filter((part) => part?.type === 'reasoning_text')]
        for (const part of texts) {
          if (typeof part.text !== 'string') throw new Error('malformed Codex reasoning')
          pushReasoning(part.text)
        }
        if (typeof payload.id === 'string') responseIds.add(payload.id)
        break
      }
      case 'function_call':
        addResponseCall(payload.call_id, [payload.namespace, payload.name].filter(Boolean).join('.'), payload.arguments, payload.id)
        break
      case 'custom_tool_call':
        addResponseCall(payload.call_id, [payload.namespace, payload.name].filter(Boolean).join('.'), payload.input, payload.id)
        break
      case 'local_shell_call':
        addResponseCall(payload.call_id ?? payload.id, 'local_shell', payload.action, payload.id)
        break
      case 'web_search_call':
        if (typeof payload.id === 'string') responseIds.add(payload.id)
        target()?.assistant.push(toolTranscript({ source: 'codex', name: 'web_search', input: payload.action, status: payload.status ?? 'completed' }))
        break
      case 'tool_search_call':
        addResponseCall(payload.call_id ?? payload.id, 'tool_search', payload.arguments, payload.id)
        break
      case 'function_call_output':
      case 'custom_tool_call_output': {
        if (typeof payload.call_id === 'string' && itemToolIds.has(payload.call_id)) break
        const call = calls.get(payload.call_id)
        if (!call) {
          warnings.push(`tool result ${String(payload.call_id)} had no matching call`)
          break
        }
        finishTool(call, outputResult(payload.output))
        break
      }
      case 'tool_search_output':
        finishTool(calls.get(payload.call_id ?? payload.id), { output: payload.tools, status: payload.status })
        break
      case 'additional_tools':
      case 'configuration_update':
      case 'image_generation_call':
      case 'compaction':
      case 'compaction_summary':
      case 'context_compaction':
      case 'other':
        break
      case 'agent_message':
        for (const part of payload.content ?? []) {
          if (part?.type === 'input_text' && typeof part.text === 'string') pushText(part.text)
          else if (part?.type === 'encrypted_content') continue
          else throw new Error(`unsupported visible content: ${String(part?.type)}`)
        }
        break
      default:
        throw new Error(`unsupported visible content: ${String(payload.type)}`)
    }
  }
  const completedItem = (item, time) => {
    if (!item || typeof item.type !== 'string') throw new Error('unsupported visible content: Codex completed item')
    if (seen.has(item.id)) return
    if (item.id) seen.add(item.id)
    const coveredByResponse = typeof item.id === 'string' && (responseIds.has(item.id) || calls.has(item.id))
    const recordItemTool = () => { if (typeof item.id === 'string') itemToolIds.add(item.id) }
    switch (item.type) {
      case 'UserMessage': {
        if (!Array.isArray(item.content)) throw new Error('unsupported visible content: Codex user message')
        const texts = []
        for (const part of item.content) {
          if (part?.type === 'text' && typeof part.text === 'string') texts.push(part.text)
          else if (!['skill', 'mention'].includes(part?.type)) throw new Error('unsupported visible content: user attachment')
        }
        addUser(texts.join(''), time)
        break
      }
      case 'AgentMessage': {
        if (coveredByResponse) break
        for (const part of item.content ?? []) {
          if (part?.type !== 'text' || typeof part.text !== 'string') throw new Error(`unsupported visible content: ${String(part?.type)}`)
          pushText(part.text)
        }
        break
      }
      case 'Reasoning': {
        if (coveredByResponse) break
        for (const text of [...(item.summary_text ?? []), ...(item.raw_content ?? [])]) pushReasoning(text)
        break
      }
      case 'CommandExecution':
        if (coveredByResponse) break
        recordItemTool()
        target()?.assistant.push(toolTranscript({ source: 'codex', name: 'shell', input: { command: item.command, cwd: item.cwd }, output: item.aggregated_output, error: item.status === 'failed' || item.status === 'declined' ? `Command ${item.status}.` : undefined, status: item.status }))
        break
      case 'FileChange': {
        if (coveredByResponse) break
        recordItemTool()
        const patchStatus = item.status ?? 'completed'
        target()?.assistant.push(toolTranscript({
          source: 'codex', name: 'apply_patch', input: item.changes,
          output: item.stdout,
          error: item.stderr ?? (String(patchStatus).includes('fail') ? 'Patch failed.' : undefined),
          status: patchStatus,
        }))
        break
      }
      case 'DynamicToolCall':
        if (coveredByResponse) break
        recordItemTool()
        target()?.assistant.push(toolTranscript({ source: 'codex', name: [item.namespace, item.tool].filter(Boolean).join('.'), input: item.arguments, output: outputText(item.content_items), error: item.error, status: item.status }))
        break
      case 'McpToolCall': {
        if (coveredByResponse) break
        recordItemTool()
        const result = item.result !== undefined
          ? mcpCallResult(item.result)
          : item.error !== undefined
            ? { error: item.error?.message ?? String(item.error), status: 'error' }
            : {}
        target()?.assistant.push(toolTranscript({ source: 'codex', name: `${item.server}.${item.tool}`, input: item.arguments, ...result, status: item.status }))
        break
      }
      case 'WebSearch':
        if (coveredByResponse) break
        recordItemTool()
        target()?.assistant.push(toolTranscript({ source: 'codex', name: 'web_search', input: { query: item.query, action: item.action }, status: 'completed' }))
        break
      case 'Plan':
      case 'ContextCompaction':
      case 'SubAgentActivity':
      case 'ImageView':
      case 'ImageGeneration':
      case 'EnteredReviewMode':
      case 'ExitedReviewMode':
      case 'FunctionCallOutput':
      case 'HookPrompt':
      case 'CollabAgentToolCall':
      case 'Extension':
        break
      default:
        throw new Error(`unsupported visible content: ${String(item.type)}`)
    }
  }
  const eventMessage = (event, time) => {
    switch (event.type) {
      case 'user_message': addUser(event.message, time, attachments(event)); break
      case 'agent_message': pushLegacyText(event.message); break
      case 'agent_reasoning':
      case 'agent_reasoning_raw_content':
        // Legacy display events repeat the lossless response_item in real rollouts.
        if (!rows.some((row) => row.type === 'response_item' && row.payload.type === 'reasoning')) pushReasoning(event.text)
        break
      case 'mcp_tool_call_begin':
        if (typeof event.call_id === 'string' && responseIds.has(event.call_id)) break
        addCall(event.call_id, `${event.invocation?.server}.${event.invocation?.tool}`, event.invocation?.arguments)
        break
      case 'mcp_tool_call_end':
        if (typeof event.call_id === 'string' && responseIds.has(event.call_id)) break
        finishTool(calls.get(event.call_id), eventToolResult(event))
        break
      case 'web_search_end':
        if (typeof event.call_id === 'string' && responseIds.has(event.call_id)) break
        target()?.assistant.push(toolTranscript({ source: 'codex', name: 'web_search', input: { query: event.query, action: event.action } }))
        break
      case 'patch_apply_end':
        if (typeof event.call_id === 'string' && (responseIds.has(event.call_id) || calls.has(event.call_id))) break
        target()?.assistant.push(toolTranscript({ source: 'codex', name: 'apply_patch', input: undefined, output: event.stdout, error: event.stderr, status: event.success === false ? 'error' : 'completed' }))
        break
      case 'item_completed': completedItem(event.item, time); break
      case 'image_generation_end':
      case 'context_compacted':
      case 'exited_review_mode':
      case 'entered_review_mode':
      case 'raw_response_completed':
      case 'token_count':
      case 'thread_goal_updated':
      case 'thread_rolled_back':
      case 'turn_aborted':
      case 'task_started':
      case 'turn_started':
      case 'task_complete':
      case 'turn_complete':
      case 'thread_settings_applied':
      case 'subagent_activity':
        break
      default:
        throw new Error(`unsupported visible content: ${String(event.type)}`)
    }
  }
  for (const row of rows) {
    if (row.type === 'response_item') responseItem(row.payload)
    else if (row.type === 'event_msg') eventMessage(row.payload, timestamp(row))
    else if (row.type === 'compacted') {
      // Keep the compaction summary as historical context on the next prompt,
      // matching the Claude Code import; the encrypted replacement history
      // cannot be read.
      if (typeof row.payload?.message === 'string' && row.payload.message.trim()) compactSummary = row.payload.message.trim()
    } else if (!['session_meta', 'turn_context', 'token_usage_record', 'world_state', 'security_risk_score', 'dynamic_tools_updated', 'retained_context', 'inter_agent_communication', 'inter_agent_communication_metadata', 'realtime_item'].includes(row.type)) {
      throw new Error(`unsupported Codex rollout record: ${String(row.type)}`)
    }
  }
  closeTurn()
  if (compactSummary !== undefined) warnings.push('trailing compact summary was omitted because no later prompt exists')
  if (turns.length === 0) throw new Error('conversation has no user turns')
  return { source: 'codex', id, title: normalizeSessionTitle(firstPrompt || id, 80), cwd: details.cwd, updatedAt: Math.max(0, ...rows.map(timestamp)), turns, warnings }
}

function discovery(rows, id, mtime) {
  const details = canonical(rows, id)
  if (!isAbsolute(details.cwd ?? '')) throw new Error('Codex session has no absolute project directory')
  let title
  for (const row of rows) {
    if (title) break
    const event = row.type === 'event_msg' ? row.payload : undefined
    if (event?.type === 'user_message') {
      if (attachments(event)) throw new Error('unsupported visible content: user attachment')
      title = promptText(event.message)
    } else if (event?.type === 'item_completed' && event.item?.type === 'UserMessage') {
      const text = (event.item.content ?? []).filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('')
      title = promptText(text)
    }
  }
  if (!title) return undefined
  return { source: 'codex', id, title: normalizeSessionTitle(title, 80), cwd: details.cwd, updatedAt: mtime }
}

export async function listCodexSessions({ home, configDir, limit = 50 } = {}) {
  const candidates = []
  for (const file of await rolloutFiles(configRoot(home, configDir))) {
    const info = await defaultStat(file.path).catch(() => undefined)
    if (info?.isFile()) candidates.push({ file, mtimeMs: info.mtimeMs })
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.path.localeCompare(b.file.path))
  const found = []
  for (const { file, mtimeMs } of candidates) {
    if (found.length >= limit) break
    try {
      const rows = await readTranscript(file.path)
      const session = discovery(rows, file.id, mtimeMs)
      if (session) found.push(session)
    } catch {
      // A damaged candidate is omitted without hiding healthy sessions.
    }
  }
  return found
}

export async function readCodexSession({ home, configDir, id, io } = {}) {
  if (typeof id !== 'string' || !new RegExp(`^${UUID}$`, 'i').test(id)) throw new Error('invalid Codex session id')
  const file = (await rolloutFiles(configRoot(home, configDir))).find((candidate) => candidate.id === id.toLowerCase())
  if (!file) throw new Error('Codex session is no longer available')
  return normalize(await readTranscript(file.path, io), file.id)
}
