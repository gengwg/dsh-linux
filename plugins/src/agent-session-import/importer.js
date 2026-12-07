import { isAbsolute } from 'node:path'
import { Session, SESSION_FORMAT_VERSION, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { buildSessionEvents, importedSessionId } from './events.js'

const errorText = (error) => error instanceof Error ? error.message : String(error)

async function attach(deps, cwd, sessionId) {
  const registry = deps.workspaceRegistry
  if (!registry) return
  if (registry.list().some((workspace) => workspace.sessionIds.includes(sessionId))) return
  const workspace = await registry.create(cwd)
  if (!workspace.sessionIds.includes(sessionId)) await workspace.attachSession(sessionId)
}

async function validateExistingSession(deps, snapshot, signal) {
  try {
    const handle = await deps.persistence.open(snapshot.header.id, 'read', { signal })
    let events
    try {
      ;({ events } = await handle.read(0, undefined, { signal }))
    } finally {
      await handle.close()
    }
    const endSeed = events.findIndex((event) => event.type === 'session/end-seed')
    const seed = endSeed < 0 ? events : events.slice(0, endSeed)
    if (seed.length === 0 || !seed.some((event) => event.type === 'turn/end')) throw new Error('stored log has no complete turn')
    Session.create(snapshot.header.id, seed, snapshot.header)
  } catch (error) {
    throw new Error(`existing session has no complete imported history: ${errorText(error)}`, { cause: error })
  }
}

async function recover(deps, selection, snapshot, result) {
  const { source, id } = selection
  const sessionId = importedSessionId(source, id)
  await attach(deps, snapshot.header.cwd, sessionId)
  await deps.ledger.record({ source, id, sessionId })
  result.recovered.push({ source, id, sessionId })
}

/** Import each selection independently; existing native history is append-never. */
export async function importConversations(deps, selections, { signal, onProgress } = {}) {
  const result = { imported: [], recovered: [], duplicates: [], failed: [], warnings: [] }
  let done = 0
  const progress = (selection, status) => {
    done++
    onProgress?.({ done, total: selections.length, source: selection.source, id: selection.id, status })
  }
  for (const selection of selections) {
    const { source, id } = selection
    const sessionId = importedSessionId(source, id)
    try {
      signal?.throwIfAborted()
      let snapshot = await deps.persistence.stat(sessionId, { signal })
      if (snapshot) await validateExistingSession(deps, snapshot, signal)
      const ledgered = await deps.ledger.has(source, id, sessionId)
      if (snapshot && ledgered) {
        result.duplicates.push({ source, id, sessionId })
        progress(selection, 'duplicate')
        continue
      }
      if (snapshot) {
        await recover(deps, selection, snapshot, result)
        progress(selection, 'recovered')
        continue
      }
      const conversation = await deps.loadConversation(selection)
      const events = buildSessionEvents(conversation)
      if (!isAbsolute(conversation.cwd ?? '')) throw new Error('source session has no absolute project directory')
      const header = { version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: events[0].time, cwd: conversation.cwd, isSeeded: false }
      Session.create(sessionId, events, header)
      let handle
      try {
        handle = await deps.persistence.create(header, { signal })
      } catch (error) {
        if (error?.name !== 'SessionAlreadyExistsError') throw error
        snapshot = await deps.persistence.stat(sessionId, { signal })
        if (!snapshot) throw error
        await validateExistingSession(deps, snapshot, signal)
        await recover(deps, selection, snapshot, result)
        progress(selection, 'recovered')
        continue
      }
      try {
        await handle.append(events, { signal })
        await handle.flush({ signal })
      } finally {
        await handle.close()
      }
      deps.projectionCache?.coldSnapshot(header, SessionLogOffset(0), events)
      await attach(deps, conversation.cwd, sessionId)
      await deps.ledger.record({ source, id, sessionId })
      result.imported.push({ source, id, sessionId })
      for (const warning of conversation.warnings ?? []) result.warnings.push({ source, id, warning })
      progress(selection, 'imported')
    } catch (error) {
      signal?.throwIfAborted()
      result.failed.push({ source, id, error: errorText(error) })
      progress(selection, 'failed')
    }
  }
  return result
}
