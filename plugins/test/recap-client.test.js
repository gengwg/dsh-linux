import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

async function loadClient() {
  let factory
  const transport = { fetch: async () => { throw new Error('unexpected transport') } }
  const context = {
    __DSH_TRANSPORT__: transport,
    document: {
      baseURI: 'http://localhost/', visibilityState: 'visible',
      head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }),
      addEventListener() {}, removeEventListener() {},
    },
    URL, console, Response,
    setTimeout, clearTimeout, TextDecoder, AbortController,
    window: {
      __DSH_TRANSPORT__: transport,
      addEventListener() {}, removeEventListener() {},
      __ModuleLoader__: { load(definition) { factory = definition.factory } },
    },
  }
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), context)
  const primitives = new Proxy({}, { get: () => () => {} })
  const module = factory((id) => {
    if (id === 'react') return { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected module ${id}`)
  })
  return { module, context }
}

function nodes(tree, predicate, found = []) {
  if (tree === null || tree === undefined || typeof tree === 'boolean') return found
  if (Array.isArray(tree)) {
    for (const child of tree) nodes(child, predicate, found)
    return found
  }
  if (typeof tree !== 'object') return found
  if (predicate(tree)) found.push(tree)
  nodes(tree.children, predicate, found)
  return found
}
const text = (tree) => {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree)) return tree.map(text).join(' ')
  if (tree && typeof tree === 'object') return text(tree.children)
  return ''
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

function fakeTimers() {
  let now = 0
  let nextId = 1
  const timers = new Map()
  return {
    now: () => now,
    schedule(callback, delay) {
      const id = nextId++
      timers.set(id, { callback, at: now + delay })
      return id
    },
    cancel(id) { timers.delete(id) },
    advance(ms) {
      now += ms
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue
        timers.delete(id)
        timer.callback()
      }
    },
    pending: () => timers.size,
  }
}

test('the recap dock registers in the composer input dock and disposes cleanly', async () => {
  const { module } = await loadClient()
  const registrations = []
  const locales = []
  const disposed = []
  const ctx = {
    logger: { warn() {} },
    locale: { register(...args) { locales.push(args) } },
    slots: {
      inject(_name, callback) { return callback() },
      register(config, component) { registrations.push({ config, component }); return () => { disposed.push(config.id) } },
    },
    sessions: { async refresh() {} },
  }
  const dispose = module.apply(ctx)
  const dock = registrations.find(({ config }) => config.name === 'conversation.input.dock' && config.id === 'dsh-linux-recap')
  assert.ok(dock)
  assert.equal(dock.config.order, 5)
  assert.equal(dock.config.locale, 'dshLinuxRecap')
  assert.equal(typeof dock.component, 'function')
  const injected = dock.config.inject()
  assert.equal(typeof injected.recapApi.generate, 'function')
  assert.equal(typeof injected.recapStore.get, 'function')
  assert.equal(module._recapEn['recap.label'], 'recap:')
  assert.equal(module._recapZh['recap.label'], '回顾：')
  const locale = locales.find(([namespace]) => namespace === 'dshLinuxRecap')
  assert.ok(locale)
  assert.equal(locale[1].en['recap.dismiss'], 'Dismiss recap')
  injected.recapStore.set('s1', 4)
  assert.equal(injected.recapStore.get('s1'), 4)
  dispose()
  assert.ok(disposed.includes('dsh-linux-recap'))
  assert.equal(injected.recapStore.get('s1'), null)
})

test('the recap API posts the session id and last marker to the recap route', async () => {
  const { module, context } = await loadClient()
  const calls = []
  context.__DSH_TRANSPORT__.fetch = async (url, options) => {
    calls.push({ url, options })
    return new Response(JSON.stringify({ recap: 'We are testing it.', marker: 13 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  const api = module._createRecapApi({ timeoutMs: 1000 })
  assert.deepEqual(await api.generate('s1', { lastMarker: 12 }), { recap: 'We are testing it.', marker: 13 })
  assert.equal(calls[0].url, 'http://localhost/api/dsh-linux-recap')
  assert.equal(calls[0].options.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].options.body), { sessionId: 's1', auto: true, lastMarker: 12 })

  context.__DSH_TRANSPORT__.fetch = async () => new Response(null, { status: 204 })
  assert.equal(await api.generate('s1'), null)

  context.__DSH_TRANSPORT__.fetch = async () => new Response(JSON.stringify({ error: 'no session' }), { status: 404 })
  await assert.rejects(api.generate('s1'), /no session/)
})

test('a stalled recap request aborts', async () => {
  const { module, context } = await loadClient()
  context.__DSH_TRANSPORT__.fetch = async (_url, options) =>
    new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)))
  await assert.rejects(module._createRecapApi({ timeoutMs: 1 }).generate('s1'), (error) => error.name === 'AbortError')
})

test('the away recap controller waits for the away window and never repeats a marker', async () => {
  const { module } = await loadClient()
  const timers = fakeTimers()
  const store = module._createRecapStore()
  const shown = []
  const calls = []
  const responses = [
    { recap: 'We are shipping it.', marker: 7 },
    { recap: 'We are shipping it again.', marker: 7 },
    { recap: 'A new turn is done.', marker: 8 },
  ]
  const controller = module._createRecapController({
    api: {
      async generate(sessionId, options) {
        calls.push({ sessionId, ...options })
        return responses.shift() ?? null
      },
    },
    sessionId: 's1',
    store,
    onRecap: (recap) => shown.push(recap === null ? null : JSON.parse(JSON.stringify(recap))),
    awayMs: 1000,
    now: timers.now,
    schedule: timers.schedule,
    cancel: timers.cancel,
  })

  controller.setRunning(false)
  controller.arm()
  assert.equal(timers.pending(), 1)
  timers.advance(999)
  await flush()
  assert.equal(calls.length, 0)
  timers.advance(1)
  await flush()
  assert.equal(calls.length, 1)
  assert.deepEqual(shown, [{ text: 'We are shipping it.', marker: 7 }])
  assert.equal(store.get('s1'), 7)

  controller.disarm()
  assert.equal(timers.pending(), 0)
  controller.arm()
  timers.advance(1000)
  await flush()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].lastMarker, 7)
  assert.equal(shown.length, 1)

  controller.disarm()
  controller.arm()
  timers.advance(1000)
  await flush()
  assert.equal(calls.length, 3)
  assert.deepEqual(shown[1], { text: 'A new turn is done.', marker: 8 })
})

test('a running turn hides the recap and stops arming timers', async () => {
  const { module } = await loadClient()
  const timers = fakeTimers()
  const store = module._createRecapStore()
  const shown = []
  const controller = module._createRecapController({
    api: { async generate() { return { recap: 'old', marker: 1 } } },
    sessionId: 's1', store, onRecap: (recap) => shown.push(recap),
    awayMs: 1000, now: timers.now, schedule: timers.schedule, cancel: timers.cancel,
  })
  controller.setRunning(true)
  controller.arm()
  assert.equal(timers.pending(), 0)
  controller.disarm()
  controller.setRunning(false)
  controller.arm()
  assert.equal(timers.pending(), 1)
  controller.setRunning(true)
  assert.equal(timers.pending(), 0)
  assert.deepEqual(shown.at(-1), null)
})

test('the recap line shows the label, text and dismiss control', async () => {
  const { module } = await loadClient()
  let dismissed = 0
  const tree = module._RecapLine({
    text: 'We are shipping the release.',
    t: (key) => ({ 'recap.label': 'recap:', 'recap.aria': 'Session recap', 'recap.dismiss': 'Dismiss recap' })[key],
    onDismiss: () => { dismissed += 1 },
  })
  assert.match(text(tree), /recap:/)
  assert.match(text(tree), /We are shipping the release\./)
  const button = nodes(tree, (node) => node.type === 'button')[0]
  assert.equal(button.props['aria-label'], 'Dismiss recap')
  button.props.onClick()
  assert.equal(dismissed, 1)
})
