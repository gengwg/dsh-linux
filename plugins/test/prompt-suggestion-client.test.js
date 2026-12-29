import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() }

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

function fakeDocument() {
  const head = []
  const listeners = new Map()
  const doc = {
    baseURI: 'http://localhost/',
    head: { append(element) { head.push(element) } },
    createElement(tag) {
      const element = { tag, dataset: {}, textContent: '', remove() { head.splice(head.indexOf(element), 1) } }
      return element
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type)
      if (list) listeners.set(type, list.filter((item) => item !== fn))
    },
    activeElement: null,
    styles: head,
    listeners,
  }
  return doc
}

async function loadClient(hook = hooks(), document = fakeDocument(), transport) {
  let factory
  const carrier = transport ?? { fetch: async () => { throw new Error('unexpected transport') } }
  const context = {
    __DSH_TRANSPORT__: carrier,
    document, URL, console, Response, setTimeout, clearTimeout, TextDecoder, AbortController,
    window: { __DSH_TRANSPORT__: carrier, __ModuleLoader__: { load(definition) { factory = definition.factory } } },
  }
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), context)
  const primitives = { Switch: function Switch() {}, Button: function Button() {} }
  const module = factory((id) => {
    if (id === 'react') return hook.React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return new Proxy(primitives, { get: (target, key) => target[key] ?? (() => {}) })
    throw new Error(`unexpected module ${id}`)
  })
  for (const name of ['_PromptSuggestionSettingsRow', '_CompactionSettingsRow']) {
    const component = module[name]
    if (component) module[name] = (props) => { hook.reset(); return component(props) }
  }
  return { module, hook, document, context }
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

function store(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    set(next) {
      value = typeof next === 'function' ? next(value) : next
      for (const fn of [...listeners]) fn()
    },
  }
}

const waitFor = async (predicate, timeoutMs = 1000) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

function engineFixture({ enabled = true } = {}) {
  const inputState = store({ draft: '', attachmentIds: [], draftRev: 1, phase: 'plain' })
  const listState = store({ byId: { s1: { running: false } } })
  const doc = fakeDocument()
  const anchor = { closest: (selector) => (selector === '[data-composer-dock]' ? { parentElement: root } : null) }
  const root = {
    contains: (element) => element === doc.activeElement || element === anchor,
    querySelector: () => null,
  }
  const actions = []
  const input = {
    state: inputState,
    actions: {
      captureInsertion: () => ({ draftRev: 1, offset: 0 }),
      insertText: (value, span) => { actions.push(['insert', value, span]); return true },
    },
    focus: () => actions.push(['focus']),
  }
  const published = []
  const requests = []
  const editable = { getAttribute: (name) => (name === 'contenteditable' ? 'true' : null), isContentEditable: true }
  const fetchImpl = async (path, init) => {
    requests.push([path, init])
    return { status: 200, ok: true, json: async () => ({ hint: 'run the tests' }) }
  }
  return { inputState, listState, doc, root, anchor, actions, input, published, requests, fetchImpl, enabled, editable }
}

function makeEngine(module, fixture) {
  return module._createPromptSuggestionEngine({
    sessionId: 's1',
    input: fixture.input,
    list: fixture.listState,
    anchor: () => fixture.anchor,
    fetchImpl: fixture.fetchImpl,
    doc: fixture.doc,
    isEnabled: () => fixture.enabled,
    subscribeEnabled: () => () => {},
    show: (sessionId, value) => fixture.published.push([sessionId, value]),
    settleDelayMs: 0,
  })
}

test('composer DOM contract attributes exist in the installed upstream client', () => {
  const bundle = readFileSync(new URL(import.meta.resolve('@deepseek-ai/dsh-client-ui-conversation/client')), 'utf8')
  for (const attribute of ['data-composer-dock', 'data-composer-overlay', 'data-composer-composing']) {
    assert.ok(bundle.includes(attribute), `upstream composer must keep ${attribute}`)
  }
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'))
})

test('apply registers prompt settings, dock anchor and placeholder chain, then disposes', async () => {
  const document = fakeDocument()
  const requests = []
  const transport = {
    async fetch(url) {
      requests.push(url)
      return { ok: true, status: 200, json: async () => ({ enabled: true, invalid: false }) }
    },
  }
  const { module } = await loadClient(hooks(), document, transport)
  const registrations = []
  const disposed = []
  const conversation = { input: { for: () => ({ state: store({ draft: '', attachmentIds: [], phase: 'plain' }) }) } }
  const list = store({ byId: {} })
  const ctx = {
    logger: { warn() {} },
    locale: { register() {} },
    remote: { workspaceFiles: {} },
    sessions: { async refresh() {}, list, scope: () => ({ get: () => conversation }) },
    slots: {
      inject(_name, callback) { return callback() },
      register(config, component) { registrations.push({ config, component }); return () => { disposed.push(config.id ?? config.key ?? config.name) } },
    },
  }
  const dispose = module.apply(ctx)
  await flush()
  assert.deepEqual(requests.sort(), [
    'http://localhost/api/dsh-linux-settings/prompt-suggestion',
    'http://localhost/api/dsh-linux-settings/type-to-focus',
  ])
  assert.equal(module._promptSuggestionState.enabled, true)
  const row = registrations.find(({ config }) => config.name === 'settings.general.group.display.item' && config.id === 'dsh-linux-prompt-suggestion')
  assert.ok(row)
  assert.equal(row.config.locale, 'dshLinuxPromptSuggestion')
  assert.equal(typeof row.config.inject().api.get, 'function')
  const host = registrations.find(({ config }) => config.name === 'conversation.composer.dock' && config.id === 'dsh-linux-prompt-suggestion')
  assert.ok(host)
  const injected = host.config.inject('s1')
  assert.equal(injected.sessionId, 's1')
  assert.equal(injected.list, list)
  assert.equal(typeof injected.input.state.getSnapshot, 'function')
  const placeholder = registrations.find(({ config }) => config.name === 'conversation.input.placeholder')
  assert.ok(placeholder)
  assert.equal(placeholder.config.select({ sessionId: 's1' }), null)
  module._showPromptHint('s1', 'next step')
  assert.deepEqual(JSON.parse(JSON.stringify(placeholder.config.select({ sessionId: 's1' }))), { text: 'next step' })
  assert.equal(placeholder.config.select({ sessionId: 's2' }), null)
  dispose()
  assert.ok(disposed.includes('dsh-linux-prompt-suggestion'))
  assert.equal(document.styles.length, 0)
})

test('settings row loads off by default, saves through the route and mirrors live state', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  let enabled = false
  const writes = []
  const api = {
    async get() { return { enabled, invalid: false } },
    async put(value) { writes.push(value); enabled = value.enabled; return { saved: true, promptSuggestion: { enabled: value.enabled } } },
  }
  const t = (key) => key
  const tree = module._PromptSuggestionSettingsRow({ api, t })
  assert.equal(tree.props['data-dsh-linux-prompt-suggestion'], 'settings')
  const toggle = one(tree, (node) => node.type === 'primitives.Switch' || node.type?.name === 'Switch')
  assert.equal(toggle.props.checked, false)
  assert.equal(toggle.props.disabled, true)
  hook.effects[0]()
  await flush()
  assert.equal(hook.states[0], false)
  assert.equal(hook.states[1], false)
  const loaded = module._PromptSuggestionSettingsRow({ api, t })
  const enabledToggle = one(loaded, (node) => node.type === 'primitives.Switch' || node.type?.name === 'Switch')
  assert.equal(enabledToggle.props.checked, false)
  assert.equal(enabledToggle.props.disabled, false)
  enabledToggle.props.onChange(true)
  await flush()
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [{ enabled: true }])
  assert.equal(hook.states[0], true)
  assert.equal(module._promptSuggestionState.enabled, true)
  const savedTree = module._PromptSuggestionSettingsRow({ api, t })
  assert.match(text(savedTree), /promptSuggestion\.saved/)
})

test('settings row keeps the invalid-stored notice separate from save errors', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  const api = {
    async get() { return { enabled: false, invalid: true } },
    async put() { throw Object.assign(new Error('save failed'), { status: 500 }) },
  }
  const t = (key) => key
  module._PromptSuggestionSettingsRow({ api, t })
  hook.effects[0]()
  await flush()
  const loaded = module._PromptSuggestionSettingsRow({ api, t })
  assert.match(text(loaded), /promptSuggestion\.invalidStored/)
  const toggle = one(loaded, (node) => node.type === 'primitives.Switch' || node.type?.name === 'Switch')
  toggle.props.onChange(true)
  await flush()
  const failed = module._PromptSuggestionSettingsRow({ api, t })
  assert.match(text(failed), /promptSuggestion\.invalidStored/)
  assert.match(text(failed), /promptSuggestion\.error/)
})

test('engine requests once after a settled turn and Tab accepts without sending', async () => {
  const { module } = await loadClient()
  const fixture = engineFixture()
  const engine = makeEngine(module, fixture)
  fixture.listState.set({ byId: { s1: { running: true } } })
  fixture.listState.set({ byId: { s1: { running: false } } })
  await waitFor(() => fixture.requests.length === 1 && fixture.published.some(([, value]) => value === 'run the tests'))
  const [path, init] = fixture.requests[0]
  assert.equal(path, '/api/dsh-linux-prompt-suggestion')
  assert.equal(init.method, 'POST')
  assert.equal(JSON.parse(init.body).sessionId, 's1')
  assert.equal(fixture.published.at(-1)[1], 'run the tests')
  fixture.doc.activeElement = fixture.editable
  let prevented = false
  let stopped = false
  fixture.doc.listeners.get('keydown')[0]({
    key: 'Tab', keyCode: 9, isComposing: false,
    preventDefault() { prevented = true }, stopPropagation() { stopped = true },
  })
  assert.equal(prevented, true)
  assert.equal(stopped, true)
  assert.deepEqual(fixture.actions[0].slice(0, 2), ['insert', 'run the tests'])
  assert.deepEqual(fixture.actions[1], ['focus'])
  assert.equal(fixture.published.at(-1)[1], null)
  engine.stop()
  assert.equal(fixture.doc.listeners.get('keydown').length, 0)
})

test('engine does not request while disabled, and typing hides then clearing restores without a new call', async () => {
  const { module } = await loadClient()
  const disabled = engineFixture({ enabled: false })
  const disabledEngine = makeEngine(module, disabled)
  disabled.listState.set({ byId: { s1: { running: true } } })
  disabled.listState.set({ byId: { s1: { running: false } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(disabled.requests.length, 0)
  disabledEngine.stop()

  const fixture = engineFixture()
  const engine = makeEngine(module, fixture)
  fixture.listState.set({ byId: { s1: { running: true } } })
  fixture.listState.set({ byId: { s1: { running: false } } })
  await waitFor(() => fixture.published.some(([, value]) => value === 'run the tests'))
  fixture.inputState.set({ ...fixture.inputState.getSnapshot(), draft: 'typing' })
  assert.equal(fixture.published.at(-1)[1], null)
  fixture.inputState.set({ ...fixture.inputState.getSnapshot(), draft: '' })
  assert.equal(fixture.published.at(-1)[1], 'run the tests')
  assert.equal(fixture.requests.length, 1)

  fixture.doc.activeElement = fixture.editable
  fixture.doc.listeners.get('keydown')[0]({ key: 'Escape', keyCode: 27, isComposing: false })
  assert.equal(fixture.published.at(-1)[1], null)
  fixture.inputState.set({ ...fixture.inputState.getSnapshot(), draft: 'x' })
  fixture.inputState.set({ ...fixture.inputState.getSnapshot(), draft: '' })
  assert.equal(fixture.published.at(-1)[1], null)
  engine.stop()
})

test('engine leaves Tab to an open candidate menu and shows ghost text with its hint', async () => {
  const { module } = await loadClient()
  const fixture = engineFixture()
  const engine = makeEngine(module, fixture)
  let menu = false
  fixture.root.querySelector = (selector) => (selector === '[data-composer-overlay]' && menu ? { children: [{ getBoundingClientRect: () => ({ height: 20 }) }] } : null)
  fixture.listState.set({ byId: { s1: { running: true } } })
  fixture.listState.set({ byId: { s1: { running: false } } })
  await waitFor(() => fixture.published.some(([, value]) => value === 'run the tests'))
  fixture.doc.activeElement = fixture.editable
  menu = true
  let prevented = false
  fixture.doc.listeners.get('keydown')[0]({ key: 'Tab', keyCode: 9, isComposing: false, preventDefault() { prevented = true }, stopPropagation() {} })
  assert.equal(prevented, false)
  assert.equal(fixture.actions.length, 0)
  engine.stop()

  const ghost = module._PromptSuggestionGhost({ matched: { text: 'check the build' }, t: (key) => key })
  assert.equal(ghost.props['data-dsh-linux-prompt-suggestion'], 'ghost')
  assert.match(text(ghost), /check the build/)
  assert.match(text(ghost), /ghost\.accept/)
  assert.equal(module._PromptSuggestionGhost({ matched: null, t: (key) => key }), null)

  const stale = engineFixture()
  const staleEngine = makeEngine(module, stale)
  stale.listState.set({ byId: { s1: { running: true } } })
  stale.listState.set({ byId: { s1: { running: false } } })
  await waitFor(() => stale.published.some(([, value]) => value === 'run the tests'))
  stale.doc.activeElement = stale.editable
  stale.inputState.getSnapshot().phase = 'claimed'
  let stalePrevented = false
  stale.doc.listeners.get('keydown')[0]({ key: 'Tab', keyCode: 9, isComposing: false, preventDefault() { stalePrevented = true }, stopPropagation() {} })
  assert.equal(stalePrevented, false, 'Tab must reach the composer when its phase is no longer plain')
  assert.equal(stale.actions.length, 0)
  staleEngine.stop()

  const failed = engineFixture()
  failed.input.actions.insertText = () => false
  const failedEngine = makeEngine(module, failed)
  failed.listState.set({ byId: { s1: { running: true } } })
  failed.listState.set({ byId: { s1: { running: false } } })
  await waitFor(() => failed.published.some(([, value]) => value === 'run the tests'))
  failed.doc.activeElement = failed.editable
  let failedPrevented = false
  failed.doc.listeners.get('keydown')[0]({ key: 'Tab', keyCode: 9, isComposing: false, preventDefault() { failedPrevented = true }, stopPropagation() {} })
  assert.equal(failedPrevented, false, 'a failed insertion must leave Tab to the browser')
  failedEngine.stop()
})
