// Remember an approval choice for the rest of one Session. Connector writes
// are remembered per tool because their preview changes with every call;
// other tools are remembered per exact ask reason so a checked "remember"
// never turns into blanket permission for a shell.
import { HttpError, json, readJsonValue } from './agent-session-import/protocol.js'

export const name = 'dsh-linux-session-allow'
export const inject = {
  sessions: { required: true },
  connection: { required: true },
  approval: { required: false },
}
export const SESSION_ALLOW_PATH = '/api/dsh-linux-session-allow'
export const MCP_TOOL_PREFIX = 'mcp__'

const text = (error) => error instanceof Error ? error.message : String(error)
const isMcpTool = (toolName) => toolName.startsWith(MCP_TOOL_PREFIX)

/** Key one decision; connector tool names are the scope, other tools include the ask reason. */
export function grantKey(toolName, reason) {
  return isMcpTool(toolName)
    ? `tool:${toolName}`
    : `reason:${toolName}\u0000${reason ?? ''}`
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
    remember(session, toolName, reason, decision) {
      const entry = entryOf(session)
      const key = grantKey(toolName, reason)
      entry.allow.delete(key)
      entry.deny.delete(key)
      ;(decision === 'allow' ? entry.allow : entry.deny).add(key)
    },
    decisionFor(session, toolName, reason) {
      const entry = grants.get(session)
      if (entry === undefined) return undefined
      const key = grantKey(toolName, reason)
      if (entry.allow.has(key)) return 'allow'
      if (entry.deny.has(key)) return 'reject'
      return undefined
    },
    forget(session) {
      grants.delete(session)
    },
  }
}

function parseInput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'body must be an object')
  const { sessionId, toolName, reason = '', decision } = value
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 200) {
    throw new HttpError(400, 'sessionId must be a non-empty string')
  }
  if (typeof toolName !== 'string' || toolName.length === 0 || toolName.length > 300 || toolName.includes('\u0000')) {
    throw new HttpError(400, 'toolName must be a non-empty string')
  }
  if (typeof reason !== 'string' || reason.length > 10_000) throw new HttpError(400, 'reason must be a string')
  if (!isMcpTool(toolName) && reason.trim() === '') {
    throw new HttpError(400, 'reason is required to remember a non-MCP approval')
  }
  if (decision !== 'allow' && decision !== 'reject') throw new HttpError(400, 'decision must be allow or reject')
  return { sessionId, toolName, reason, decision }
}

export function createSessionAllowFetch({ sessions, store, hasApproval = () => true }) {
  return async (request) => {
    try {
      const path = new URL(request.url).pathname
      if (path !== SESSION_ALLOW_PATH) return json({ error: 'not found' }, 404)
      if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405)
      if (!hasApproval()) return json({ error: 'approval service is unavailable' }, 503)
      const input = parseInput(await readJsonValue(request))
      const session = sessions.get(input.sessionId)
      if (session === undefined) return json({ error: 'session is not active' }, 404)
      store.remember(session, input.toolName, input.reason, input.decision)
      return json({ saved: true, decision: input.decision, scope: isMcpTool(input.toolName) ? 'tool' : 'reason' })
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
    const decision = store.decisionFor(session, request.toolName, request.reason ?? '')
    if (decision === 'allow') return 'allowed-once'
    if (decision === 'reject') return 'rejected'
    return next()
  }, { prepend: true })
  ctx.on('session/disposed', (session) => { store.forget(session) })
}
