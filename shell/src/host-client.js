// Authenticated main-process client for the small set of host queries the
// shell needs when the renderer is absent, stale or reloading.
import { randomUUID } from 'node:crypto'

/** Cache the project directories for one setup window; only failures are retried. */
export function createProjectDirCache(listProjectDirs) {
  let pending
  return () => {
    pending ??= Promise.resolve().then(listProjectDirs).catch((error) => {
      pending = undefined
      throw error
    })
    return pending
  }
}

export function createHostClient(launchUrl, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const parsed = new URL(launchUrl)
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/' || parsed.searchParams.getAll('token').length !== 1) {
    throw new Error('host client requires a loopback launch URL with one process token')
  }
  const origin = parsed.origin
  let cookie

  async function authenticate() {
    const response = await fetchImpl(launchUrl, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    if (response.status !== 303) throw new Error(`host token exchange: HTTP ${response.status}`)
    const cookies = response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie')].filter(Boolean)
    cookie = cookies.map((value) => value.split(';', 1)[0]).filter(Boolean).join('; ')
    if (!cookie) throw new Error('host token exchange returned no browser Cookie')
  }

  async function query() {
    const rpcId = randomUUID()
    const response = await fetchImpl(`${origin}/api/session/list`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin },
      body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      const error = new Error(`session/list: HTTP ${response.status}`)
      error.status = response.status
      throw error
    }
    const body = await response.json()
    if (body.rpcId !== rpcId) throw new Error('session/list: rpcId mismatch')
    if (!body.result?.ok) throw new Error(`session/list: ${JSON.stringify(body.result?.error ?? body).slice(0, 300)}`)
    if (!Array.isArray(body.result.value?.items)) throw new Error('session/list: missing items')
    return body.result.value.items
  }

  async function request() {
    if (!cookie) await authenticate()
    try { return await query() } catch (error) {
      if (error.status !== 401) throw error
      cookie = undefined
      await authenticate()
      return query()
    }
  }

  return {
    async listRunning() {
      return (await request()).filter((session) => session.running).map((session) => session.projections?.values?.title || session.sessionId)
    },
    async listProjectDirs() {
      return [...new Set((await request()).map((session) => session.cwd).filter((cwd) => typeof cwd === 'string' && cwd !== ''))]
    },
  }
}
