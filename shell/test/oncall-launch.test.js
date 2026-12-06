import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ensureSessionScript, onceWithin, pageReadyScript, selectRowScript, shiftTitle, wantsOncall } from '../src/oncall-launch.js'

test('the shift day is the local date eight hours ago', () => {
  assert.equal(shiftTitle(new Date(2026, 11, 5, 7, 59)), 'oncall-2026-12-04')
  assert.equal(shiftTitle(new Date(2026, 11, 5, 8, 0)), 'oncall-2026-12-05')
  assert.equal(shiftTitle(new Date(2026, 11, 1, 3, 0)), 'oncall-2026-11-30')
})

test('--oncall on the command line asks for the shift session', () => {
  assert.equal(wantsOncall(['/opt/dsh-linux/dsh-linux', '--oncall']), true)
  assert.equal(wantsOncall(['/opt/dsh-linux/dsh-linux']), false)
  assert.equal(wantsOncall(['/opt/dsh-linux/dsh-linux', '--oncall=1']), false)
})

test('page scripts parse and carry their arguments as data', () => {
  const odd = 'a"b</script>`${x}`\\'
  const parses = (src) => assert.doesNotThrow(() => new Function(`return ${src}`), src.slice(0, 80))
  parses(pageReadyScript)
  const ensure = ensureSessionScript({ workspace: `/w/${odd}`, title: odd, prompt: 'start oncall' })
  parses(ensure)
  assert.ok(ensure.includes(JSON.stringify(odd)))
  const select = selectRowScript(odd)
  parses(select)
  assert.ok(select.includes(JSON.stringify(odd)))
})

// Runs a page script in Node against a scripted dsh session service.
async function runEnsure(handlers) {
  const calls = []
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    const method = url.slice('api/'.length)
    calls.push({ method, args: body.payload.args })
    return { ok: true, json: async () => ({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: handlers[method](body.payload.args) } }) }
  }
  const src = ensureSessionScript({ workspace: '/home/u/work', title: 'oncall-2026-12-05', prompt: 'start oncall' })
  const out = JSON.parse(await new Function('fetch', `return ${src}`)(fetch))
  return { out, calls, methods: calls.map((c) => c.method) }
}
const shiftSession = (extra) => ({ sessionId: 's1', blank: false, running: false, projections: { values: { title: 'oncall-2026-12-05', agentPreset: 'oncall', workingDirectory: '/real/work' } }, ...extra })
const service = (items) => ({
  'workspace/create': () => ({ workspace: { workspaceId: 'w1', path: '/real/work' } }),
  'session/list': () => ({ items }),
  'session/create': () => ({ sessionId: 's2' }),
  'session/rename': () => ({}),
  'session/prompt': () => ({}),
})

test('a new shift session is created, named, then sent the prompt', async () => {
  const { out, calls, methods } = await runEnsure(service([]))
  assert.deepEqual(methods, ['workspace/create', 'session/list', 'session/create', 'session/rename', 'session/prompt'])
  assert.equal(calls[4].args.request.sessionId, 's2')
  assert.deepEqual(out, { sessionId: 's2', created: true })
})

test('the shift session with its briefing is reused without a new prompt', async () => {
  const { out, methods } = await runEnsure(service([shiftSession()]))
  assert.deepEqual(methods, ['workspace/create', 'session/list'])
  assert.deepEqual(out, { sessionId: 's1', created: false })
})

test('a shift session left without its prompt by a failed launch gets the prompt now', async () => {
  const { out, calls, methods } = await runEnsure(service([shiftSession({ blank: true })]))
  assert.deepEqual(methods, ['workspace/create', 'session/list', 'session/prompt'])
  assert.equal(calls[2].args.request.sessionId, 's1')
  assert.deepEqual(calls[2].args.request.content, [{ type: 'text', text: 'start oncall' }])
  assert.deepEqual(out, { sessionId: 's1', created: false })
})

test('a blank shift session whose turn is already running is not prompted twice', async () => {
  const { methods } = await runEnsure(service([shiftSession({ blank: true, running: true })]))
  assert.deepEqual(methods, ['workspace/create', 'session/list'])
})

test('onceWithin gives true when the event comes and false when time runs out', async () => {
  const { EventEmitter } = await import('node:events')
  const page = new EventEmitter()
  const soon = onceWithin(page, 'did-finish-load', 1000)
  page.emit('did-finish-load')
  assert.equal(await soon, true)
  const started = Date.now()
  assert.equal(await onceWithin(page, 'did-finish-load', 50), false)
  assert.ok(Date.now() - started < 1000)
  assert.equal(page.listenerCount('did-finish-load'), 0, 'no listener is left behind')
})
