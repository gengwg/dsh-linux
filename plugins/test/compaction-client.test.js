import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import settings from '../src/settings.cjs'

const FORM = { auto: true, thresholdPercent: '75', headroomTokens: '65536', retainPercent: '16' }
const t = (key) => key

function hooks(initial = {}) {
  let cursor = 0
  let refCursor = 0
  const states = []
  const refs = []
  const effects = []
  const React = {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(start) {
      const index = cursor++
      if (!(index in states)) states[index] = Object.hasOwn(initial, index) ? initial[index] : (typeof start === 'function' ? start() : start)
      return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useEffect(fn) { effects.push(fn) },
    useRef(value) {
      const index = refCursor++
      if (!(index in refs)) refs[index] = { current: value }
      return refs[index]
    },
  }
  return { React, states, refs, effects, reset() { cursor = 0; refCursor = 0 } }
}

async function loadClient(hook = hooks()) {
  let factory
  const transport = { fetch: async () => { throw new Error('unexpected transport') } }
  const context = {
    __DSH_TRANSPORT__: transport,
    document: { baseURI: 'http://localhost/', head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    URL, console, Response,
    setTimeout, clearTimeout, TextDecoder, AbortController,
    window: { __DSH_TRANSPORT__: transport, __ModuleLoader__: { load(definition) { factory = definition.factory } } },
  }
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), context)
  const primitives = { Switch: function Switch() {}, Button: function Button() {} }
  const module = factory((id) => {
    if (id === 'react') return hook.React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return new Proxy(primitives, { get: (target, key) => target[key] ?? (() => {}) })
    throw new Error(`unexpected module ${id}`)
  })
  if (module._CompactionSettingsRow) {
    const component = module._CompactionSettingsRow
    module._CompactionSettingsRow = (props) => { hook.reset(); return component(props) }
  }
  return { module, hook, context }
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
const one = (tree, predicate) => {
  const found = nodes(tree, predicate)
  assert.equal(found.length, 1)
  return found[0]
}
const text = (tree) => {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree)) return tree.map(text).join(' ')
  if (tree && typeof tree === 'object') return text(tree.children)
  return ''
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

test('compaction settings register in Chat experience and dispose cleanly', async () => {
  const { module } = await loadClient()
  const registrations = []
  const disposed = []
  const ctx = {
    logger: { warn() {} },
    locale: { register() {} },
    slots: {
      inject(_name, callback) { return callback() },
      register(config, component) { registrations.push({ config, component }); return () => { disposed.push(config.id ?? config.key) } },
    },
    sessions: { async refresh() {} },
  }
  const dispose = module.apply(ctx)
  const row = registrations.find(({ config }) => config.name === 'settings.general.group.display.item' && config.id === 'dsh-linux-compaction')
  assert.ok(row)
  assert.equal(row.config.locale, 'dshLinuxCompaction')
  assert.equal(typeof row.component, 'function')
  assert.equal(typeof row.config.inject().api.get, 'function')
  dispose()
  assert.ok(disposed.includes('dsh-linux-compaction'))
})

test('the row loads the policy and stages edits without writing them', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  let puts = 0
  const api = {
    async get() { return { auto: true, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 } },
    async put() { puts += 1 },
  }
  const tree = module._CompactionSettingsRow({ api, t })
  assert.equal(one(tree, (node) => node.props?.variant === 'primary').props.disabled, true)
  hook.effects[0]()
  await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(hook.states[0])), { auto: true, thresholdPercent: '60', headroomTokens: '32768', retainPercent: '10' })
  assert.equal(hook.states[1], false)
  assert.equal(puts, 0)

  const trigger = one(tree, (node) => node.type === 'input' && node.props['aria-label'] === 'compaction.trigger')
  trigger.props.onChange({ target: { value: '65' } })
  assert.equal(hook.states[0].thresholdPercent, '65')
  assert.equal(puts, 0)
})

test('loading does not duplicate numeric defaults that could drift from the Host', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  module._CompactionSettingsRow({ api: { async get() {}, async put() {} }, t })
  assert.deepEqual(JSON.parse(JSON.stringify(hook.states[0])), { auto: true, thresholdPercent: '', headroomTokens: '', retainPercent: '' })
})

test('auto false preserves but disables numeric inputs', async () => {
  const api = { async get() { throw new Error('unused') }, async put() {} }
  const hook = hooks({ 0: { ...FORM, auto: false }, 1: false, 5: true })
  const loaded = await loadClient(hook)
  const rendered = loaded.module._CompactionSettingsRow({ api, t })
  for (const input of nodes(rendered, (node) => node.type === 'input')) assert.equal(input.props.disabled, true)
  const trigger = one(rendered, (node) => node.type === 'input' && node.props['aria-label'] === 'compaction.trigger')
  assert.equal(trigger.props.value, FORM.thresholdPercent)
})

test('retention greater than or equal to the trigger blocks saving', async () => {
  const hook = hooks({ 0: { ...FORM, retainPercent: '75' }, 1: false, 5: true })
  const { module } = await loadClient(hook)
  let puts = 0
  const tree = module._CompactionSettingsRow({ api: { async get() {}, async put() { puts += 1 } }, t })
  assert.match(text(tree), /compaction.validation/)
  const save = one(tree, (node) => node.props?.variant === 'primary')
  assert.equal(save.props.disabled, true)
  save.props.onClick()
  await flush()
  assert.equal(puts, 0)
})

test('Save converts percentages and permits only one in-flight write', async () => {
  const hook = hooks({ 0: { auto: false, thresholdPercent: '60', headroomTokens: '32768', retainPercent: '10' }, 1: false, 5: true })
  const { module } = await loadClient(hook)
  const writes = []
  let resolve
  const api = {
    async get() { throw new Error('unused') },
    put(value) { writes.push(value); return new Promise((done) => { resolve = () => done({ saved: true, restartRequired: true, compaction: value }) }) },
  }
  const tree = module._CompactionSettingsRow({ api, t })
  const save = one(tree, (node) => node.props?.variant === 'primary')
  save.props.onClick()
  save.props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [{ auto: false, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 }])
  resolve({ saved: true, restartRequired: true })
  await flush()
  assert.equal(hook.states[2], false)
  assert.equal(hook.states[3], true)

  const savedHook = hooks({ 1: false, 3: true, 5: true })
  const loaded = await loadClient(savedHook)
  const savedTree = loaded.module._CompactionSettingsRow({ api, t })
  assert.match(text(savedTree), /compaction.saved/)
})

test('read and write failures are visible without a saved claim', async () => {
  const readHook = hooks()
  const { module } = await loadClient(readHook)
  const tree = module._CompactionSettingsRow({ api: { async get() { throw new Error('read failed') }, async put() {} }, t })
  readHook.effects[0]()
  await flush()
  assert.equal(readHook.states[1], false)
  assert.equal(readHook.states[3], false)
  assert.deepEqual(JSON.parse(JSON.stringify(readHook.states[4])), { key: 'compaction.error' })
  assert.doesNotMatch(text(tree), /compaction.saved/)

  const writeHook = hooks({ 0: FORM, 1: false, 5: true })
  const loaded = await loadClient(writeHook)
  const rendered = loaded.module._CompactionSettingsRow({ api: { async get() {}, async put() { throw new Error('write failed') } }, t })
  one(rendered, (node) => node.props?.variant === 'primary').props.onClick()
  await flush()
  assert.equal(writeHook.states[3], false)
  assert.deepEqual(JSON.parse(JSON.stringify(writeHook.states[4])), { key: 'compaction.error' })
  assert.doesNotMatch(text(rendered), /compaction.saved/)
})

test('the row explains headroom precedence and the retention denominator', async () => {
  const hook = hooks({ 1: false, 5: true })
  const { module } = await loadClient(hook)
  const tree = module._CompactionSettingsRow({ api: { async get() {}, async put() {} }, t })
  const descriptions = nodes(tree, (node) => typeof node.props?.description === 'string').map((node) => node.props.description).join(' ')
  assert.match(descriptions, /compaction\.triggerDescription/)
  assert.match(descriptions, /compaction\.headroomDescription/)
  assert.match(descriptions, /compaction\.retainDescription/)
})

test('a failed initial GET disables writes and Retry loads the unseen policy', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  let gets = 0
  let puts = 0
  const api = {
    async get() {
      gets += 1
      if (gets === 1) throw new Error('offline')
      return { auto: false, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 }
    },
    async put() { puts += 1 },
  }
  const tree = module._CompactionSettingsRow({ api, t })
  hook.effects[0]()
  await flush()
  const save = one(tree, (node) => node.props?.variant === 'primary')
  assert.equal(save.props.disabled, true)
  save.props.onClick()
  assert.equal(puts, 0)

  const failedTree = module._CompactionSettingsRow({ api, t })
  const retry = one(failedTree, (node) => node.props?.variant === 'outline')
  retry.props.onClick()
  await flush()
  assert.equal(gets, 2)
  assert.equal(hook.states[5], true)
  const loadedTree = module._CompactionSettingsRow({ api, t })
  assert.equal(one(loadedTree, (node) => node.props?.variant === 'primary').props.disabled, false)
  assert.deepEqual(JSON.parse(JSON.stringify(hook.states[0])), { auto: false, thresholdPercent: '60', headroomTokens: '32768', retainPercent: '10' })
})

test('headroom copy warns about route-specific invalid budgets', async () => {
  const { module } = await loadClient()
  assert.match(module._compactionEn['compaction.headroomDescription'], /model-specific budget errors|no usable pressure budget/i)
  assert.match(module._compactionZh['compaction.headroomDescription'], /减少|降低|减小/)
})

test('fractional ratios survive loading and an auto-only save without rounding', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  const writes = []
  const api = {
    async get() { return { auto: true, thresholdRatio: 0.754, headroomTokens: 32768, retainRatio: 0.164 } },
    async put(value) { writes.push(value); return { saved: true, restartRequired: true, compaction: value } },
  }
  const tree = module._CompactionSettingsRow({ api, t })
  hook.effects[0]()
  await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(hook.states[0])), { auto: true, thresholdPercent: '75.4', headroomTokens: '32768', retainPercent: '16.4' })

  const loadedTree = module._CompactionSettingsRow({ api, t })
  one(loadedTree, (node) => typeof node.type === 'function' && node.props.checked !== undefined).props.onChange(false)
  const editedTree = module._CompactionSettingsRow({ api, t })
  const saveButton = one(editedTree, (node) => node.props?.variant === 'primary')
  saveButton.props.onClick()
  await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [{ auto: false, thresholdRatio: 0.754, headroomTokens: 32768, retainRatio: 0.164 }])
})

test('non-JSON HTTP errors retain status and use the localized fallback', async () => {
  const { module, context } = await loadClient()
  context.__DSH_TRANSPORT__.fetch = async () => new Response('<html>bad gateway</html>', { status: 502 })
  await assert.rejects(module._createCompactionApi().get(), (error) => error.status === 502 && error.message === 'HTTP 502')
})

test('a stalled compaction request aborts and a later request can retry', async () => {
  const { module, context } = await loadClient()
  let calls = 0
  context.__DSH_TRANSPORT__.fetch = async (_url, options) => {
    calls += 1
    if (calls === 1) {
      return new Promise((_, reject) => { options.signal.addEventListener('abort', () => reject(options.signal.reason)) })
    }
    return new Response(JSON.stringify({ auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.16 }), { status: 200 })
  }
  const api = module._createCompactionApi({ timeoutMs: 1 })
  await assert.rejects(api.get(), (error) => error.name === 'AbortError')
  assert.equal((await api.get()).auto, true)
  assert.equal(calls, 2)
})

test('a compaction response body that stalls also aborts', async () => {
  const { module, context } = await loadClient()
  context.__DSH_TRANSPORT__.fetch = async (_url, options) => ({
    ok: true,
    json: () => new Promise((_, reject) => { options.signal.addEventListener('abort', () => reject(options.signal.reason)) }),
  })
  await assert.rejects(module._createCompactionApi({ timeoutMs: 1 }).get(), (error) => error.name === 'AbortError')
})

test('an unchanged invalid stored policy cannot be saved', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  let puts = 0
  const api = {
    async get() { return { auto: false, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.16, invalid: true, warning: 'invalid stored policy' } },
    async put() { puts += 1 },
  }
  const tree = module._CompactionSettingsRow({ api, t })
  hook.effects[0]()
  await flush()
  const save = one(tree, (node) => node.props?.variant === 'primary')
  save.props.onClick()
  await flush()
  assert.equal(puts, 0)
})

test('a stale PUT response cannot replace a newer GET response', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  let resolvePut
  const api = {
    async get() { return { auto: true, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 } },
    put(value) { return new Promise((done) => { resolvePut = () => done({ saved: true, restartRequired: true, compaction: value }) }) },
  }
  const tree = module._CompactionSettingsRow({ api, t })
  hook.effects[0]()
  await flush()
  const loadedTree = module._CompactionSettingsRow({ api, t })
  one(loadedTree, (node) => node.props?.variant === 'primary').props.onClick()
  hook.effects[0]()
  await flush()
  resolvePut()
  await flush()
  assert.equal(hook.states[0].auto, true)
  assert.equal(hook.states[3], false)
})

test('a stale GET rejection cannot replace newer saved state', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  let rejectFirst
  let gets = 0
  const api = {
    get() {
      gets += 1
      if (gets === 1) return new Promise((_, reject) => { rejectFirst = reject })
      return Promise.resolve({ auto: true, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 })
    },
    async put(value) { return { saved: true, restartRequired: true, compaction: value } },
  }
  const tree = module._CompactionSettingsRow({ api, t })
  hook.effects[0]()
  hook.refs[2].current = false
  hook.effects[0]()
  await flush()
  const loadedTree = module._CompactionSettingsRow({ api, t })
  one(loadedTree, (node) => node.props?.variant === 'primary').props.onClick()
  await flush()
  assert.equal(hook.states[3], true)
  rejectFirst(new Error('late GET failure'))
  await flush()
  assert.equal(hook.states[3], true)
  assert.equal(hook.states[4], '')
})

test('compaction and import APIs prefer the injected transport', async () => {
  const { module, context } = await loadClient()
  const calls = []
  context.__DSH_TRANSPORT__.fetch = async (url) => {
    calls.push(url)
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  context.fetch = async () => { throw new Error('global fetch must not be used') }
  const importApi = module._createImportApi({ sessions: { async refresh() {} } })
  await module._createCompactionApi().get()
  await importApi.limits()
  assert.deepEqual(calls, [
    'http://localhost/api/dsh-linux-settings/compaction',
    'http://localhost/api/dsh-linux-session-import/limits',
  ])
})

test('compaction and import APIs fall back to global fetch without an injected fetch', async () => {
  const { module, context } = await loadClient()
  const calls = []
  context.__DSH_TRANSPORT__ = undefined
  context.window.__DSH_TRANSPORT__ = undefined
  context.fetch = async (url) => {
    calls.push(url)
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const importApi = module._createImportApi({ sessions: { async refresh() {} } })
  await module._createCompactionApi().get()
  await importApi.limits()
  assert.deepEqual(calls, [
    'http://localhost/api/dsh-linux-settings/compaction',
    'http://localhost/api/dsh-linux-session-import/limits',
  ])
})

test('client and Host enforce the same headroom ceiling', async () => {
  for (const [headroomTokens, allowed] of [[1_000_000, true], [1_000_001, false]]) {
    const policy = { auto: true, thresholdRatio: 0.75, headroomTokens, retainRatio: 0.16 }
    if (allowed) assert.doesNotThrow(() => settings.validateCompactionSettings(policy))
    else assert.throws(() => settings.validateCompactionSettings(policy), /1000000/)

    const hook = hooks({ 0: { ...FORM, headroomTokens: String(headroomTokens) }, 1: false, 5: true })
    const { module } = await loadClient(hook)
    const writes = []
    const tree = module._CompactionSettingsRow({ api: {
      async get() {},
      async put(value) { writes.push(value); return { compaction: value } },
    }, t })
    const save = one(tree, (node) => node.props?.variant === 'primary')
    assert.equal(save.props.disabled, !allowed, `client headroomTokens=${headroomTokens}`)
    save.props.onClick()
    await flush()
    assert.equal(writes.length, allowed ? 1 : 0, `client write headroomTokens=${headroomTokens}`)
  }
})
