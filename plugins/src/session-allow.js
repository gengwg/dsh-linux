// Remember an approval choice for the rest of one Session. Connector writes
// are remembered per tool because their preview changes with every call;
// other tools are remembered per identical call, because one ask reason can
// cover many commands and must never become blanket permission for a shell.
import { HttpError, json, readJsonValue } from './agent-session-import/protocol.js'

export const name = 'dsh-linux-session-allow'
export const inject = {
  sessions: { required: true },
  connection: { required: true },
  approval: { required: false },
  workingDirectory: { required: true },
}
export const SESSION_ALLOW_PATH = '/api/dsh-linux-session-allow'
export const MCP_TOOL_PREFIX = 'mcp__'

const text = (error) => error instanceof Error ? error.message : String(error)
const isMcpTool = (toolName) => toolName.startsWith(MCP_TOOL_PREFIX)
// These Host-side GitHub mutations always need a fresh, visible approval.
// Mirrored in client.js, which cannot import this Host module.
const ONE_SHOT_TOOLS = new Set(['github_push', 'github_create_pull_request'])
const rememberableTool = (toolName) => !ONE_SHOT_TOOLS.has(toolName)

/** Key one decision: a connector tool by name, any other tool by ask reason and call. No call, no key. */
export function grantKey(toolName, reason, call) {
  if (!rememberableTool(toolName)) return undefined
  if (isMcpTool(toolName)) return `tool:${toolName}`
  return call && `call:${JSON.stringify([toolName, reason, call])}`
}

// A model's own call is logged as the JSON text it wrote, a nested one as the
// value. Read the text as dsh does before it runs the tool, so both compare.
// Text that does not parse stays as it is, and still has to match exactly.
function loggedArguments({ type, data }) {
  if (type !== 'tool/call') return data.arguments
  try { return data.arguments ? JSON.parse(data.arguments) : {} } catch { return data.arguments }
}

/**
 * The call behind an approval: its arguments as the Session logged them, and
 * where it runs. Undefined unless exactly one logged call has the id.
 */
export async function pendingCall(session, callId, workingDirectory) {
  if (callId === undefined) return undefined
  const calls = (await session.readEvents()).filter(({ type, data }) =>
    (type === 'tool/call' && data.callId === callId) || (type === 'tool/ptc-dispatch-start' && data.subCallId === callId))
  if (calls.length !== 1) return undefined
  return { arguments: loggedArguments(calls[0]), cwd: workingDirectory.get(session), host: workingDirectory.host(session) }
}

/**
 * Session-owned grants live in memory only. Keying the WeakMap by the live
 * Session object means a disposed Session's grants disappear with it, and a
 * resumed Session never inherits a grant from an earlier process.
 */
export function createSessionAllowStore() {
  const grants = new WeakMap()
  const entryOf = (session) => {
    let entry = grants.get(session)
    if (entry === undefined) {
      entry = { allow: new Set(), deny: new Set() }
      grants.set(session, entry)
    }
    return entry
  }
  return {
    remember(session, toolName, reason, decision, call) {
      const entry = entryOf(session)
      const key = grantKey(toolName, reason, call)
      if (key === undefined) return
      entry.allow.delete(key)
      entry.deny.delete(key)
      ;(decision === 'allow' ? entry.allow : entry.deny).add(key)
    },
    decisionFor(session, toolName, reason, call) {
      const entry = grants.get(session)
      const key = grantKey(toolName, reason, call)
      if (entry === undefined || key === undefined) return undefined
      if (entry.allow.has(key)) return 'allow'
      if (entry.deny.has(key)) return 'reject'
      return undefined
    },
    has: (session) => grants.has(session),
    forget(session) {
      grants.delete(session)
    },
  }
}

function parseInput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'body must be an object')
  const { sessionId, toolName, reason = '', callId, decision } = value
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 200) {
    throw new HttpError(400, 'sessionId must be a non-empty string')
  }
  if (typeof toolName !== 'string' || toolName.length === 0 || toolName.length > 300 || toolName.includes('\u0000')) {
    throw new HttpError(400, 'toolName must be a non-empty string')
  }
  if (!rememberableTool(toolName)) throw new HttpError(400, 'this tool requires a fresh approval every time')
  if (typeof reason !== 'string' || reason.length > 10_000) throw new HttpError(400, 'reason must be a string')
  if (!isMcpTool(toolName) && reason.trim() === '') {
    throw new HttpError(400, 'reason is required to remember a non-MCP approval')
  }
  if (callId !== undefined && typeof callId !== 'string') throw new HttpError(400, 'callId must be a string')
  if (decision !== 'allow' && decision !== 'reject') throw new HttpError(400, 'decision must be allow or reject')
  return { sessionId, toolName, reason, callId, decision }
}

export function createSessionAllowFetch({ sessions, store, workingDirectory, hasApproval = () => true }) {
  return async (request) => {
    try {
      const path = new URL(request.url).pathname
      if (path !== SESSION_ALLOW_PATH) return json({ error: 'not found' }, 404)
      if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405)
      if (!hasApproval()) return json({ error: 'approval service is unavailable' }, 503)
      const input = parseInput(await readJsonValue(request))
      const session = sessions.get(input.sessionId)
      if (session === undefined) return json({ error: 'session is not active' }, 404)
      const mcp = isMcpTool(input.toolName)
      const call = mcp ? undefined : await pendingCall(session, input.callId, workingDirectory)
      if (!mcp && call === undefined) return json({ error: 'the call behind this approval was not found' }, 409)
      store.remember(session, input.toolName, input.reason, input.decision, call)
      return json({ saved: true, decision: input.decision, scope: mcp ? 'tool' : 'call' })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error('dsh-linux session allow route failed', error)
      return json({ error: status === 500 ? 'Unable to remember this choice. Try again.' : text(error) }, status)
    }
  }
}

export function apply(ctx) {
  const store = createSessionAllowStore()
  const fetch = createSessionAllowFetch({
    sessions: ctx.sessions,
    store,
    workingDirectory: ctx.workingDirectory,
    hasApproval: () => ctx.approval !== undefined,
  })
  if (ctx.approval === undefined) {
    ctx.logger?.warn?.('dsh-linux session allow: approval service unavailable; remembered grants disabled')
  }
  // The shared connection enforces Host/Origin checks, credentials, and
  // owner-only peers; the session id is then checked against the live store.
  ctx.effect(() => ctx.connection.fetch.register({
    path: SESSION_ALLOW_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch,
  }), 'dsh-linux session allow route')
  // Run before the remote approval answerer so a remembered choice resolves
  // the request without showing the card again. The approval service still
  // writes approval/asked and approval/decided, and keeps its "never" policy
  // check, cancellation race, and all guards in front of dispatch.
  ctx.on('approval/request', async (request, next) => {
    const session = request?.agent?.session
    if (session === undefined) return next()
    if (ctx.approval === undefined) return next()
    // Fail closed: only the approval service's "ask" policy may resolve a
    // remembered grant without showing the card. The service already rejects
    // "never" before dispatching this waterfall, but keep this check correct
    // on its own if the listener is ever reached another way.
    if (ctx.approval.effectivePolicy?.(session) !== 'ask') return next()
    // Finding the call reads the whole Session log. Not finding it only means asking.
    if (!store.has(session)) return next()
    const call = isMcpTool(request.toolName) ? undefined
      : await pendingCall(session, request.callId, ctx.workingDirectory).catch(() => undefined)
    const decision = store.decisionFor(session, request.toolName, request.reason ?? '', call)
    if (decision === 'allow') return 'allowed-once'
    if (decision === 'reject') return 'rejected'
    return next()
  }, { prepend: true })
  ctx.on('session/disposed', (session) => { store.forget(session) })
}
