// A restart of the dsh host disposes every running turn, and dsh does not
// resume them. Before a restart of our own, main asks the page which sessions
// are mid-turn, so it can wait for them instead.

/** Resolves to a JSON array of the titles (or ids) of sessions with a turn running. */
export const runningSessionsScript = `(async () => {
  const rpcId = crypto.randomUUID()
  const response = await fetch('api/session/list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }) })
  if (!response.ok) throw new Error('session/list: HTTP ' + response.status)
  const body = await response.json()
  if (body.rpcId !== rpcId || !body.result?.ok) throw new Error('session/list: ' + JSON.stringify(body.result?.error ?? body).slice(0, 300))
  return JSON.stringify(body.result.value.items.filter((s) => s.running).map((s) => s.projections?.values?.title || s.sessionId))
})()`

/**
 * Resolves once `listRunning` reports nothing running. A check that throws
 * counts as idle: waiting on an answer we cannot get would block the restart forever.
 */
export async function waitUntilIdle(listRunning, { intervalMs = 5000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (;;) {
    let titles
    try { titles = await listRunning() } catch { return }
    if (!titles.length) return
    await sleep(intervalMs)
  }
}

/** Rejects when `promise` has not settled within `ms`: a stuck host must count as a failed check. */
export function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms) })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/** waitUntilIdle that `now()` ends at once, even while a check is in flight. */
export function startIdleWait(listRunning, { intervalMs = 5000 } = {}) {
  let forced = false
  let wake
  let timer
  let release
  const released = new Promise((resolve) => { release = resolve })
  const sleep = (ms) => (forced ? Promise.resolve() : new Promise((resolve) => { wake = resolve; timer = setTimeout(resolve, ms) }))
  const done = Promise.race([waitUntilIdle(async () => (forced ? [] : listRunning()), { intervalMs, sleep }), released])
  return { done, now: () => { forced = true; clearTimeout(timer); wake?.(); release() } }
}

/**
 * One restart at a time, for restarts that would dispose running turns.
 * request(restart, prompt) resolves 'restarted', 'waiting' or 'cancelled' without
 * waiting for idle itself; a request made while another asks or waits joins it.
 * ask(titles, prompt) answers 'wait', 'now' or 'cancel'.
 */
export function createRestartCoordinator({ listRunning, ask, onPending, isQuitting, log, intervalMs }) {
  let slot // set while asking or waiting; { now } once waiting
  async function request(restart, prompt) {
    if (slot) return 'waiting'
    slot = {}
    let waiting = false
    try {
      const titles = await listRunning()
      if (!titles.length) { log('restart: nothing running'); await restart(); return 'restarted' }
      const choice = await ask(titles, prompt)
      if (choice === 'cancel') { log('restart cancelled'); return 'cancelled' }
      if (choice === 'now') { log(`restart now: stops ${titles.length} running session(s)`); await restart(); return 'restarted' }
      log(`restart waits for ${titles.length} running session(s)`)
      const wait = startIdleWait(listRunning, { intervalMs })
      const since = Date.now()
      let forced = false
      slot = { now: () => { forced = true; wait.now() } }
      waiting = true
      onPending(true)
      wait.done
        .then(() => {
          // A quit while waiting must not turn into a relaunch.
          if (isQuitting()) { log('restart dropped: quitting'); return }
          onPending(false)
          log(`restart after waiting ${Math.round((Date.now() - since) / 1000)} s: ${forced ? 'Restart now from the menu' : 'sessions idle'}`)
          return restart()
        })
        .catch((error) => log(`restart after waiting failed: ${error.message}`))
        .finally(() => { slot = undefined })
      return 'waiting'
    } finally {
      if (!waiting) slot = undefined
    }
  }
  return {
    request,
    now: () => slot?.now?.(),
    get pending() { return !!slot },
    get waiting() { return !!slot?.now },
  }
}

/**
 * Strict no-page recovery. A failed activity check is unknown, never idle:
 * only an explicit 'now' may replace from that state; 'retry' asks again.
 */
export function createRecoveryCoordinator({ checkRunning, ask, replace, onPending = () => {}, onCancelled = () => {}, isQuitting = () => false, log = () => {}, intervalMs = 5000 }) {
  let slot
  async function request() {
    if (slot) return 'waiting'
    slot = {}
    try {
      let titles
      let state
      try {
        titles = await checkRunning()
        if (!titles.length) { await replace(); return 'replaced' }
        state = 'busy'
      } catch { state = 'unknown' }
      const choice = await ask({ state, titles: titles ?? [] })
      if (choice === 'now') { await replace(); return 'replaced' }
      if (choice === 'cancel') return 'cancelled'
      if (choice === 'retry' || state === 'unknown') return 'retry'

      let forced = false
      let wake
      let timer
      slot = { now: () => { forced = true; clearTimeout(timer); wake?.() } }
      onPending(true)
      const done = (async () => {
        while (!isQuitting()) {
          await new Promise((resolve) => { wake = resolve; timer = setTimeout(resolve, intervalMs) })
          if (forced) { await replace(); return }
          try {
            const running = await checkRunning()
            if (forced || !running.length) { await replace(); return }
          } catch {
            const next = await ask({ state: 'unknown', titles: [] })
            if (forced || next === 'now') { await replace(); return }
            if (next === 'cancel') { onCancelled(); return }
          }
        }
      })()
      done
        .catch((error) => log(`recovery failed: ${error.message}`))
        .finally(() => { onPending(false); slot = undefined })
      return 'waiting'
    } finally {
      if (!slot?.now) slot = undefined
    }
  }
  return {
    request,
    now: () => slot?.now?.(),
    get pending() { return !!slot },
    get waiting() { return !!slot?.now },
  }
}
