import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import { importConversations } from './importer.js'
import { discoverSessions, loadConversation, resolveSelections } from './sources.js'
import { finishQueuedImports, importLedger, queueImports, readImportStore, recordImportStatus } from './store.js'
import { HttpError, IMPORT_LIMITS_PATH, IMPORT_PATH, json, readJsonBody } from './protocol.js'

export const name = 'dsh-linux-agent-session-import'
export const inject = ['sessionPersistence']

const errorText = (error) => error instanceof Error ? error.message : String(error)
const busy = () => new HttpError(409, 'another session import is running')

export function createImportRunner({ env = process.env, exec, persistence, workspaceRegistry, projectionCache, load, logger } = {}) {
  const shutdown = new AbortController()
  const ledger = importLedger(env)
  const dependencies = {
    env, persistence, workspaceRegistry, projectionCache, ledger,
    loadConversation: load ?? ((selection) => loadConversation({ env, selection, exec })),
  }
  let active
  let started
  const run = (selections, { queued = false, signal: callerSignal } = {}) => {
    if (active) throw busy()
    const controller = new AbortController()
    const signal = AbortSignal.any(callerSignal ? [shutdown.signal, controller.signal, callerSignal] : [shutdown.signal, controller.signal])
    active = { controller, done: undefined }
    const promise = (async () => {
      try {
        let resolved
        const invalid = []
        if (queued) {
          const attempts = await Promise.allSettled(selections.map((selection) => resolveSelections({ env, selections: [selection], exec })))
          resolved = []
          for (const [index, attempt] of attempts.entries()) {
            if (attempt.status === 'fulfilled') resolved.push(...attempt.value)
            else invalid.push({ ...selections[index], error: errorText(attempt.reason) })
          }
        } else {
          try { resolved = await resolveSelections({ env, selections, exec }) } catch (error) { throw new HttpError(400, errorText(error)) }
        }
        const result = await importConversations(dependencies, resolved, { signal })
        result.failed.push(...invalid)
        if (queued) finishQueuedImports(env, selections, result)
        else recordImportStatus(env, result)
        return result
      } catch (error) {
        if (queued) {
          // Aborts and unexpected failures leave every uncompleted selection for
          // the next start. Completed ledger entries become duplicates then.
          recordImportStatus(env, { imported: [], recovered: [], duplicates: [], failed: [], warnings: [], error: errorText(error) })
        }
        throw error
      } finally {
        if (active?.done === promise) active = undefined
      }
    })()
    active.done = promise
    return promise
  }
  const snapshot = async () => {
    const [discovery, store] = await Promise.all([discoverSessions({ env, exec }), Promise.resolve(readImportStore(env))])
    return { sessions: discovery.sessions, errors: discovery.errors, imports: store.imports, active: active !== undefined, status: store.status }
  }
  const fetch = async (request) => {
    try {
      const path = new URL(request.url).pathname
      if (path === IMPORT_LIMITS_PATH && request.method === 'GET') return json({ maxSessions: 50, maxSelection: 100 })
      if (path !== IMPORT_PATH) return json({ error: 'not found' }, 404)
      if (request.method === 'GET') return json(await snapshot())
      if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405)
      const selections = await readJsonBody(request)
      return json(await run(selections, { signal: request.signal }))
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      return json({ error: errorText(error) }, status)
    }
  }
  return {
    run, snapshot, fetch,
    start() {
      if (!started) {
        started = Promise.resolve().then(async () => {
          const queue = readImportStore(env).queue
          if (queue.length) await run(queue, { queued: true }).catch((error) => { logger?.error?.(`session import queue failed: ${errorText(error)}`) })
        })
      }
      return started
    },
    async setProjectionCache(cache) {
      dependencies.projectionCache = cache
      await active?.done.catch(() => {})
      for (const entry of readImportStore(env).imports) {
        try {
          const snapshot = await persistence.stat(entry.sessionId)
          if (!snapshot) continue
          const handle = await persistence.open(entry.sessionId, 'read')
          try {
            const { events } = await handle.read()
            cache.coldSnapshot(snapshot.header, SessionLogOffset(0), events)
          } finally {
            await handle.close()
          }
        } catch (error) {
          logger?.warn?.(`session import projection recovery skipped ${entry.sessionId}: ${errorText(error)}`)
        }
      }
    },
    async setWorkspaceRegistry(registry) {
      dependencies.workspaceRegistry = registry
      await active?.done.catch(() => {})
      for (const entry of readImportStore(env).imports) {
        try {
          const snapshot = await persistence.stat(entry.sessionId)
          if (!snapshot || registry.list().some((workspace) => workspace.sessionIds.includes(entry.sessionId))) continue
          const workspace = await registry.create(snapshot.header.cwd)
          if (!workspace.sessionIds.includes(entry.sessionId)) await workspace.attachSession(entry.sessionId)
        } catch (error) {
          logger?.warn?.(`session import workspace recovery skipped ${entry.sessionId}: ${errorText(error)}`)
        }
      }
    },
    async dispose() {
      shutdown.abort()
      await active?.done.catch(() => {})
    },
  }
}

export function registerImportRoutes(ctx, runner) {
  for (const [path, methods, requestBody] of [
    [IMPORT_LIMITS_PATH, ['GET'], 'buffered'],
    [IMPORT_PATH, ['GET', 'POST'], 'buffered'],
  ]) {
    ctx.effect(() => ctx.connection.fetch.register({ path, methods, requestBody, fetch: runner.fetch }), `dsh-linux session import ${path}`)
  }
}

export function apply(ctx) {
  const runner = createImportRunner({
    persistence: ctx.sessionPersistence,
    workspaceRegistry: ctx.get('workspaceRegistry'),
    projectionCache: ctx.get('sessionProjectionCache'),
    logger: ctx.logger,
  })
  ctx.inject(['connection'], (scope) => { registerImportRoutes(scope, runner) })
  ctx.inject(['workspaceRegistry'], (scope) => {
    void runner.setWorkspaceRegistry(scope.workspaceRegistry).catch((error) => { ctx.logger.warn(`session import workspace recovery failed: ${errorText(error)}`) })
  })
  ctx.inject(['sessionProjectionCache'], (scope) => {
    void runner.setProjectionCache(scope.sessionProjectionCache).catch((error) => { ctx.logger.warn(`session import projection recovery failed: ${errorText(error)}`) })
  })
  ctx.effect(() => async () => { await runner.dispose() }, 'dsh-linux session import runner')
  void runner.start()
}

export { queueImports }
