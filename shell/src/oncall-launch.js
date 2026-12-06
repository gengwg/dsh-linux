// `dsh-linux --oncall`: open today's shift session in the On-call mode. dsh's
// web UI has no deep links, so main runs these scripts in the page: they call
// dsh's session service over the page's own RPC, then select the row by title.

const SHIFT_START_HOURS = 8

/** `oncall-YYYY-MM-DD` for the local date eight hours ago: 02:00 is still yesterday's shift. */
export function shiftTitle(now) {
  const day = new Date(now.getTime() - SHIFT_START_HOURS * 3600_000)
  const pad = (n) => String(n).padStart(2, '0')
  return `oncall-${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

export const wantsOncall = (argv) => argv.includes('--oncall')

export const pageReadyScript = `!!document.querySelector('[contenteditable=true]') || document.body.innerText.includes('New Session')`

/**
 * Resolves to JSON `{ sessionId, created }`. Reuses the session with this title,
 * the oncall preset and this folder, sending the prompt only if it never got one;
 * otherwise creates one, names it and sends the prompt. Arguments go in as JSON
 * literals only.
 */
export function ensureSessionScript({ workspace, title, prompt }) {
  return `(async () => {
  const workspace = ${JSON.stringify(workspace)}, title = ${JSON.stringify(title)}, prompt = ${JSON.stringify(prompt)}
  const rpc = async (method, args) => {
    const rpcId = crypto.randomUUID()
    const response = await fetch('api/' + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }) })
    if (!response.ok) throw new Error(method + ': HTTP ' + response.status)
    const body = await response.json()
    if (body.rpcId !== rpcId || !body.result?.ok) throw new Error(method + ': ' + JSON.stringify(body.result?.error ?? body).slice(0, 300))
    return body.result.value
  }
  // dsh stores the real path (symlinks and trailing slashes resolved): match on its answer.
  const { workspace: ws } = await rpc('workspace/create', { request: { path: workspace } })
  const { items } = await rpc('session/list', { _request: {} })
  const found = items.find((s) => s.projections?.values?.title === title && s.projections.values.agentPreset === 'oncall' && s.projections.values.workingDirectory === ws.path)
  const send = (sessionId) => rpc('session/prompt', { request: { requestId: crypto.randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }], clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } })
  if (found) {
    // Named but never prompted: an earlier launch failed after the rename. Finish it.
    if (found.blank && !found.running) await send(found.sessionId)
    return JSON.stringify({ sessionId: found.sessionId, created: false })
  }
  const { sessionId } = await rpc('session/create', { request: { workspaceId: ws.workspaceId, agentPreset: 'oncall' } })
  await rpc('session/rename', { request: { sessionId, title } })
  await send(sessionId)
  return JSON.stringify({ sessionId, created: true })
})()`
}

/** Clicks the sidebar entry whose own text is exactly the title; false until it exists. */
export function selectRowScript(title) {
  return `(() => {
  const title = ${JSON.stringify(title)}
  const leaf = [...document.querySelectorAll('body *')].find((n) => n.children.length === 0 && n.textContent.trim() === title)
  if (!leaf) return false
  ;(leaf.closest('a,button,[role=button],[role=option],[role=treeitem],li') ?? leaf).click()
  return true
})()`
}

/** True once `event` fires, false after `ms`: a page that crashes mid-reload must not stall the launcher. */
export function onceWithin(emitter, event, ms) {
  return new Promise((resolve) => {
    const done = (value) => { clearTimeout(timer); emitter.removeListener(event, fire); resolve(value) }
    const fire = () => done(true)
    const timer = setTimeout(() => done(false), ms)
    emitter.once(event, fire)
  })
}
