import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }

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
  const doc = {
    baseURI: 'http://localhost/',
    head: { append(element) { head.push(element) } },
    createElement(tag) {
      const element = { tag, dataset: {}, textContent: '', remove() { head.splice(head.indexOf(element), 1) } }
      return element
    },
    activeElement: null,
    styles: head,
  }
  return doc
}

async function loadClient(hook = hooks(), document = fakeDocument(), transport) {
  let factory
  const carrier = transport ?? { fetch: async () => { throw new Error('unexpected transport') } }
  const context = {
    __DSH_TRANSPORT__: carrier,
    document, URL, console, Response, setTimeout, clearTimeout, TextDecoder, AbortController, Promise,
    window: { __DSH_TRANSPORT__: carrier, __ModuleLoader__: { load(definition) { factory = definition.factory } } },
  }
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), context)
  const primitives = {
    Switch: function Switch() {},
    Button: function Button() {},
    Tag: function Tag() {},
    IconCheckOutlineRegular: function IconCheckOutlineRegular() {},
    IconChevronRightOutlineRegular: function IconChevronRightOutlineRegular() {},
  }
  const module = factory((id) => {
    if (id === 'react') return hook.React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return new Proxy(primitives, { get: (target, key) => target[key] ?? (() => {}) })
    throw new Error(`unexpected module ${id}`)
  })
  for (const name of ['_PromptSuggestionSettingsRow', '_CompactionSettingsRow', '_ModelFavoritesLabel', '_ModelFavoritesSummary', '_ModelFavoritesPaneBody']) {
    const component = module[name]
    if (component) module[name] = (props) => { hook.reset(); return component(props) }
  }
  return { module, hook, document, context, primitives }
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

const t = (key, params) => params === undefined ? key : `${key}(${JSON.stringify(params)})`
const resolveText = (value) => typeof value === 'string' ? value : value.en
const plain = (value) => JSON.parse(JSON.stringify(value))

function directoryState(overrides = {}) {
  return {
    current: { provider: 'p2', model: 'b' },
    retainedEffort: undefined,
    routable: true,
    groups: [
      {
        id: 'p2', name: 'Provider Two',
        models: [
          { id: 'b', name: 'Beta' },
          { id: 'a', name: 'Alpha' },
        ],
      },
      {
        id: 'deepseek-account', name: 'DeepSeek Account',
        models: [{ id: 'd', name: 'Deep' }],
      },
      {
        id: 'p1', name: 'Provider One',
        models: [{ id: 'x', name: 'Xray', badge: { tone: 'success', text: { en: 'Fast' } } }],
      },
    ],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
    ...overrides,
  }
}

test('model favorites API reads and replaces the shared settings list', async () => {
  const requests = []
  const transport = {
    async fetch(url, options = {}) {
      requests.push({ url, options })
      if (options.method === 'PUT') return { ok: true, status: 200, json: async () => ({ saved: true, modelFavorites: { favorites: JSON.parse(options.body).favorites } }) }
      return { ok: true, status: 200, json: async () => ({ favorites: [{ provider: 'p', model: 'm' }], invalid: false }) }
    },
  }
  const { module } = await loadClient(hooks(), fakeDocument(), transport)
  const api = module._createModelFavoritesApi()
  assert.deepEqual(plain(await api.get()), { favorites: [{ provider: 'p', model: 'm' }], invalid: false })
  assert.deepEqual(plain(await api.put([{ provider: 'p', model: 'm' }])), { saved: true, modelFavorites: { favorites: [{ provider: 'p', model: 'm' }] } })
  assert.equal(requests[0].url, 'http://localhost/api/dsh-linux-settings/model-favorites')
  assert.equal(requests[0].options.method, undefined)
  assert.equal(requests[1].options.method, 'PUT')
  assert.equal(requests[1].options.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(requests[1].options.body), { favorites: [{ provider: 'p', model: 'm' }] })
  const failing = await loadClient(hooks(), fakeDocument(), {
    async fetch() { return { ok: false, status: 400, json: async () => ({ error: 'bad list' }) } },
  })
  const failure = failing.module._createModelFavoritesApi()
  await assert.rejects(() => failure.put([]), (error) => error.message === 'bad list' && error.status === 400)
})

test('model favorites store validates, serializes and rolls back toggles', async () => {
  const { module } = await loadClient()
  const writes = []
  let resolving
  const api = {
    get: async () => ({ favorites: [{ provider: 'seed', model: 'one' }], invalid: false }),
    put: (favorites) => {
      writes.push(favorites)
      if (writes.length === 1) return new Promise((resolve) => { resolving = () => resolve({ saved: true, modelFavorites: { favorites } }) })
      return Promise.resolve({ saved: true, modelFavorites: { favorites } })
    },
  }
  const favoriteStore = module._createModelFavoritesStore(api)
  assert.equal(favoriteStore.getSnapshot().loaded, false)
  assert.equal((await favoriteStore.load({ refresh: true })).ok, true)
  assert.deepEqual(plain(favoriteStore.getSnapshot().favorites), [{ provider: 'seed', model: 'one' }])
  const first = favoriteStore.toggle('p', 'a')
  const second = favoriteStore.toggle('p', 'b')
  await flush()
  assert.equal(writes.length, 1)
  assert.deepEqual(plain(writes[0]), [{ provider: 'seed', model: 'one' }, { provider: 'p', model: 'a' }])
  assert.deepEqual(plain(favoriteStore.getSnapshot().favorites), [{ provider: 'seed', model: 'one' }, { provider: 'p', model: 'a' }])
  resolving()
  await flush()
  assert.equal(writes.length, 2)
  assert.deepEqual(plain(writes[1]), [{ provider: 'seed', model: 'one' }, { provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }])
  assert.deepEqual(plain(await first), { ok: true })
  assert.deepEqual(plain(await second), { ok: true })
  assert.deepEqual(plain(favoriteStore.getSnapshot().favorites), plain(writes[1]))

  const fullApi = {
    get: async () => ({ favorites: Array.from({ length: 50 }, (_, index) => ({ provider: 'p', model: `m${index}` })) }),
    put: async (favorites) => ({ saved: true, modelFavorites: { favorites } }),
  }
  const fullStore = module._createModelFavoritesStore(fullApi)
  await fullStore.load()
  assert.deepEqual(plain(await fullStore.toggle('p', 'extra')), { ok: false, limit: true })
  assert.equal(fullStore.getSnapshot().favorites.length, 50)

  const rollbackApi = {
    get: async () => ({ favorites: [{ provider: 'seed', model: 'one' }] }),
    put: async () => { throw new Error('route down') },
  }
  const rollbackStore = module._createModelFavoritesStore(rollbackApi)
  await rollbackStore.load()
  assert.deepEqual(plain(await rollbackStore.toggle('p', 'a')), { ok: false, message: 'route down' })
  assert.deepEqual(plain(rollbackStore.getSnapshot().favorites), [{ provider: 'seed', model: 'one' }])
  assert.equal(rollbackStore.getSnapshot().error, 'route down')

  const failedLoad = module._createModelFavoritesStore({ get: async () => { throw new Error('offline') }, put: async () => ({}) })
  assert.deepEqual(plain(await failedLoad.load()), { ok: false, message: 'offline' })
  assert.equal(failedLoad.getSnapshot().loaded, false)
  assert.equal(failedLoad.getSnapshot().error, 'offline')
})

test('apply registers the favorite label, summary, pane and styles, then disposes', async () => {
  const document = fakeDocument()
  const hook = hooks()
  const { module } = await loadClient(hook, document)
  const registrations = []
  const disposed = []
  const localeRegisters = []
  const directory = {
    store: store(directoryState()),
    select: async () => ({ ok: true, value: undefined }),
    load: async () => {},
  }
  const modelDirectories = { directoryFor: (sessionId) => sessionId === 's1' || sessionId === 'root' ? directory : null }
  const ctx = {
    logger: { warn() {} },
    locale: {
      register(ns, dict) { localeRegisters.push([ns, dict]) },
      resolveText: (value) => typeof value === 'string' ? value : value?.en ?? '',
    },
    remote: { workspaceFiles: {} },
    sessions: {
      async refresh() {},
      list: store({ byId: {} }),
      scope: () => ({ get: () => ({ input: { for: () => ({ state: store({ draft: '', attachmentIds: [], phase: 'plain' }) }) } }) }),
      subagentAddress: (sessionId) => sessionId === 'child' ? { mode: 'one-shot' } : undefined,
    },
    get(name) { return name === 'modelDirectories' ? modelDirectories : undefined },
    slots: {
      inject(_name, callback) { return callback() },
      register(config, component) {
        registrations.push({ config, component })
        return () => { disposed.push(config.id ?? config.key ?? config.name) }
      },
    },
  }
  const dispose = module.apply(ctx)
  await flush()
  const favoritesLocale = localeRegisters.find(([ns]) => ns === 'dshLinuxModelFavorites')
  assert.ok(favoritesLocale)
  assert.deepEqual(Object.keys(favoritesLocale[1].en).sort(), Object.keys(favoritesLocale[1].zh).sort())
  const modelSlotRegistrations = registrations.filter(({ config }) => config.name.startsWith('conversation.input.model.'))
  assert.equal(modelSlotRegistrations.length, 3)
  const label = registrations.find(({ config }) => config.name === 'conversation.input.model.label')
  assert.ok(label)
  const labelInjected = label.config.inject('s1')
  assert.equal(typeof labelInjected.favorites.getSnapshot, 'function')
  assert.equal(typeof labelInjected.resolveText, 'function')
  const summary = registrations.find(({ config }) => config.name === 'conversation.input.model.options' && config.id === module._MODEL_FAVORITES_PANE_KEY)
  assert.ok(summary)
  assert.equal(summary.config.locale, 'dshLinuxModelFavorites')
  assert.equal(summary.config.order, -10)
  assert.equal(summary.config.inject('s1').selectable, true)
  assert.equal(summary.config.inject('child').selectable, false)
  assert.equal(summary.config.inject('missing').selectable, false)
  const pane = registrations.find(({ config }) => config.name === 'conversation.input.model.pane' && config.key === module._MODEL_FAVORITES_PANE_KEY)
  assert.ok(pane)
  assert.equal(pane.config.locale, 'dshLinuxModelFavorites')
  const paneInjected = pane.config.inject('s1')
  assert.equal(paneInjected.directory, directory.store)
  assert.equal(paneInjected.selectable, true)
  paneInjected.loadModels()
  assert.deepEqual(await paneInjected.selectModel({ provider: 'p2', model: 'a' }), { ok: true, value: undefined })
  assert.equal(pane.config.inject('child').selectable, false)
  assert.equal(pane.config.inject('missing').directory, null)
  assert.throws(() => pane.config.inject('missing').selectModel({ provider: 'p', model: 'm' }), /model selection unavailable/)
  assert.equal(document.styles.length, 2)
  assert.deepEqual(document.styles.map((style) => style.dataset.dshLinux).sort(), ['message-actions', 'model-favorites'])
  dispose()
  assert.ok(disposed.includes('dsh-linux-model-favorites'))
  assert.ok(disposed.includes('conversation.input.model.label'))
  assert.equal(disposed.filter((entry) => entry === module._MODEL_FAVORITES_PANE_KEY).length, 2)
  assert.equal(document.styles.length, 0)
})

test('label contribution renders the catalog badge and marks only favorite option rows', () => {
  const hook = hooks()
  return loadClient(hook).then(({ module, primitives }) => {
    const favorites = store({ favorites: [{ provider: 'p', model: 'm' }], loaded: true, loading: false, error: null })
    const model = { id: 'm', name: 'Model', badge: { tone: 'info', text: { en: 'New' } } }
    const provider = { id: 'p', name: 'Provider' }
    const base = { provider, model, selected: false, favorites, resolveText }
    const optionTree = module._ModelFavoritesLabel({ ...base, placement: 'option' })
    assert.equal(optionTree.type, 'span')
    assert.equal(optionTree.props.className, 'dsh-linux-fav-label')
    assert.equal(optionTree.children.length, 3)
    assert.equal(optionTree.children[0].props.className, 'dsh-linux-fav-marker')
    assert.equal(text(optionTree.children[0]), '*')
    assert.equal(optionTree.children[1].props.className, 'dsh-linux-fav-name')
    assert.equal(text(optionTree.children[1]), 'Model')
    assert.equal(optionTree.children[2].type, primitives.Tag)
    assert.equal(optionTree.children[2].props.tone, 'info')
    assert.equal(text(optionTree.children[2]), 'New')
    const triggerTree = module._ModelFavoritesLabel({ ...base, placement: 'trigger' })
    assert.equal(triggerTree.children.length, 2)
    assert.equal(triggerTree.children[0].type, primitives.Tag)
    assert.equal(text(triggerTree.children[1]), 'Model')
    const menuTree = module._ModelFavoritesLabel({ ...base, placement: 'menu' })
    assert.equal(menuTree.children.length, 2)
    assert.equal(text(menuTree.children[0]), 'Model')
    assert.equal(menuTree.children[1].type, primitives.Tag)
    const unstarred = module._ModelFavoritesLabel({
      ...base, placement: 'option', model: { id: 'other', name: 'Other' },
    })
    assert.equal(nodes(unstarred, (node) => node.type === 'span' && node.props.className === 'dsh-linux-fav-marker').length, 0)
    assert.equal(text(unstarred), 'Other')
  })
})

test('favorite summary shows the count and opens the pane only when selectable', () => {
  const hook = hooks()
  return loadClient(hook).then(async ({ module }) => {
    const favorites = store({ favorites: [{ provider: 'p', model: 'm' }, { provider: 'q', model: 'n' }], loaded: true, loading: false, error: null })
    const opened = []
    const props = {
      locked: false, openPane: (pane) => opened.push(pane), favorites, selectable: true, t,
    }
    const tree = module._ModelFavoritesSummary(props)
    assert.equal(tree.type, 'button')
    assert.equal(tree.props.role, 'menuitem')
    assert.equal(tree.props['data-model-menu-pane'], module._MODEL_FAVORITES_PANE_KEY)
    assert.equal(tree.props['data-dsh-linux-favorites-count'], '2')
    assert.equal(tree.props.disabled, false)
    assert.match(text(tree), /option\.label/)
    assert.match(text(tree), /option\.value\.other\(\{"count":2\}\)/)
    tree.props.onClick()
    assert.equal(opened.length, 1)
    assert.equal(opened[0].key, module._MODEL_FAVORITES_PANE_KEY)
    assert.equal(opened[0].title, 'pane.title')
    assert.equal(module._ModelFavoritesSummary({ ...props, locked: true }).props.disabled, true)
    assert.equal(module._ModelFavoritesSummary({ ...props, selectable: false }), null)
    const singleHook = hooks()
    const { module: singleModule } = await loadClient(singleHook)
    const single = store({ favorites: [{ provider: 'p', model: 'm' }], loaded: true, loading: false, error: null })
    const singleTree = singleModule._ModelFavoritesSummary({ ...props, favorites: single })
    assert.equal(singleTree.props['data-dsh-linux-favorites-count'], '1')
    assert.match(text(singleTree), /option\.value\.one/)
  })
})

test('pane lists favorite models in catalog order and manages stars and selection', async () => {
  const hook = hooks()
  const transport = {
    async fetch(url, options = {}) {
      if (options.method === 'PUT') return { ok: true, status: 200, json: async () => ({ saved: true, modelFavorites: { favorites: JSON.parse(options.body).favorites } }) }
      return { ok: true, status: 200, json: async () => ({ favorites: [{ provider: 'p1', model: 'x' }, { provider: 'p2', model: 'b' }, { provider: 'deepseek-account', model: 'd' }] }) }
    },
  }
  const { module } = await loadClient(hook, fakeDocument(), transport)
  const favorites = module._createModelFavoritesStore(module._createModelFavoritesApi())
  await favorites.load()
  const directory = store(directoryState())
  const calls = { loadModels: 0, select: [], dismiss: 0, failures: [] }
  const selectModel = async (selection) => {
    calls.select.push(selection)
    return { ok: true, value: undefined }
  }
  const props = {
    locked: false,
    dismiss: () => { calls.dismiss += 1 },
    reportFailure: (message) => { calls.failures.push(message) },
    favorites, directory, loadModels: () => { calls.loadModels += 1 },
    selectModel, resolveText, t, selectable: true,
  }
  const first = module._ModelFavoritesPaneBody(props)
  assert.equal(first.type, 'div')
  assert.equal(first.props.className, 'dsh-linux-fav-pane')
  assert.equal(first.props['data-dsh-linux-favorites-view'], 'favorites')
  hook.effects[0]()
  hook.effects[1]()
  const radios = nodes(first, (node) => node.type === 'button' && node.props.role === 'menuitemradio')
  assert.equal(radios.length, 3)
  assert.deepEqual(radios.map((row) => text(row).replace(/\s+/g, ' ').trim()), [
    '* Deep DeepSeek Account',
    '* Beta Provider Two',
    '* Xray Fast Provider One',
  ])
  assert.equal(radios[0].props.autoFocus, true)
  assert.equal(radios[0].props['aria-checked'], false)
  assert.equal(radios[1].props['aria-checked'], true)
  assert.equal(radios[2].props['aria-checked'], false)
  const manage = one(first, (node) => node.type === 'button' && node.props.role === 'menuitem' && text(node).includes('pane.manage'))
  manage.props.onClick()
  const second = module._ModelFavoritesPaneBody(props)
  assert.equal(second.props['data-dsh-linux-favorites-view'], 'manage')
  assert.match(text(second), /pane\.heading\.all/)
  assert.match(text(second), /DeepSeek Account/)
  assert.match(text(second), /Provider Two/)
  assert.match(text(second), /Provider One/)
  const switches = nodes(second, (node) => node.type === 'button' && node.props.role === 'switch')
  assert.equal(switches.length, 4)
  assert.deepEqual(switches.map((node) => node.props['data-dsh-linux-favorite-model']), ['d', 'b', 'a', 'x'])
  assert.deepEqual(switches.map((node) => node.props['aria-checked']), [true, true, false, true])
  assert.deepEqual(switches.map((node) => node.props['aria-label']), [
    'action.unfavorite({"model":"Deep"})',
    'action.unfavorite({"model":"Beta"})',
    'action.favorite({"model":"Alpha"})',
    'action.unfavorite({"model":"Xray"})',
  ])
  switches[2].props.onClick()
  await flush()
  assert.deepEqual(plain(favorites.getSnapshot().favorites.map((entry) => `${entry.provider}/${entry.model}`)), [
    'p1/x', 'p2/b', 'deepseek-account/d', 'p2/a',
  ])
  const third = module._ModelFavoritesPaneBody(props)
  assert.deepEqual(
    nodes(third, (node) => node.type === 'button' && node.props.role === 'switch').map((node) => node.props['aria-checked']),
    [true, true, true, true],
  )
  const selectRow = nodes(third, (node) => node.type === 'button' && node.props.role === 'menuitemradio' && text(node).includes('Alpha'))[0]
  assert.ok(selectRow)
  selectRow.props.onClick()
  await flush()
  assert.deepEqual(plain(calls.select), [{ provider: 'p2', model: 'a' }])
  assert.equal(calls.dismiss, 1)
  assert.deepEqual(calls.failures, [])
})

test('pane shows empty states, handles load failures and reports selection failures', async () => {
  const hook = hooks()
  const transport = {
    async fetch(url, options = {}) {
      if (options.method === 'PUT') return { ok: false, status: 400, json: async () => ({ error: 'bad write' }) }
      return { ok: true, status: 200, json: async () => ({ favorites: [] }) }
    },
  }
  const { module } = await loadClient(hook, fakeDocument(), transport)
  const emptyFavorites = module._createModelFavoritesStore(module._createModelFavoritesApi())
  await emptyFavorites.load()
  const calls = { loadModels: 0, select: [], dismiss: 0, failures: [] }
  const props = {
    locked: false,
    dismiss: () => { calls.dismiss += 1 },
    reportFailure: (message) => { calls.failures.push(message) },
    favorites: emptyFavorites,
    directory: store(directoryState()),
    loadModels: () => { calls.loadModels += 1 },
    selectModel: async (selection) => {
      calls.select.push(selection)
      return { ok: false, error: { code: 'model/unavailable', message: 'provider-removed' } }
    },
    resolveText, t, selectable: true,
  }
  const emptyTree = module._ModelFavoritesPaneBody(props)
  assert.match(text(emptyTree), /pane\.empty/)
  const manage = one(emptyTree, (node) => node.type === 'button' && node.props.role === 'menuitem' && text(node).includes('pane.manage'))
  assert.equal(manage.props.autoFocus, true)
  manage.props.onClick()
  const manageTree = module._ModelFavoritesPaneBody(props)
  assert.equal(nodes(manageTree, (node) => node.type === 'button' && node.props.role === 'switch').length, 4)
  const row = nodes(manageTree, (node) => node.type === 'button' && node.props.role === 'menuitemradio' && text(node).includes('Alpha'))[0]
  row.props.onClick()
  await flush()
  assert.deepEqual(plain(calls.select), [{ provider: 'p2', model: 'a' }])
  assert.equal(calls.dismiss, 0)
  assert.deepEqual(calls.failures, ['error.selectFailed({"message":"model/unavailable: provider-removed"})'])
  const toggle = nodes(manageTree, (node) => node.type === 'button' && node.props.role === 'switch')[0]
  toggle.props.onClick()
  await flush()
  assert.deepEqual(plain(emptyFavorites.getSnapshot().favorites), [])
  assert.equal(emptyFavorites.getSnapshot().error, 'bad write')
  assert.deepEqual(calls.failures.at(-1), 'error.saveFailed({"message":"bad write"})')

  const errorHook = hooks()
  const { module: errorModule } = await loadClient(errorHook)
  const errorTree = errorModule._ModelFavoritesPaneBody({
    ...props,
    directory: store(directoryState({ status: 'error', error: 'catalog/timeout', groups: [] })),
  })
  assert.match(text(errorTree), /pane\.loadError\(\{"message":"catalog\/timeout"\}\)/)
  const retry = one(errorTree, (node) => node.type === 'button' && text(node) === 'pane.retry')
  retry.props.onClick()
  assert.equal(calls.loadModels, 1)

  const failingFavorites = module._createModelFavoritesStore({
    get: async () => { throw new Error('offline') },
    put: async () => ({ saved: true }),
  })
  await failingFavorites.load()
  const failHook = hooks()
  const { module: failModule } = await loadClient(failHook)
  const failingTree = failModule._ModelFavoritesPaneBody({ ...props, favorites: failingFavorites })
  assert.match(text(failingTree), /pane\.loadFavoritesError\(\{"message":"offline"\}\)/)
  const wrapper = errorModule._ModelFavoritesPane({ ...props, selectable: false, directory: store(directoryState()) })
  assert.equal(wrapper, null)
  const noDirectory = errorModule._ModelFavoritesPane({ ...props, selectable: true, directory: null })
  assert.equal(noDirectory, null)
  const wrapped = errorModule._ModelFavoritesPane({ ...props, selectable: true })
  assert.equal(wrapped.props.selectable, true)
})

test('pane disables changes while locked and reports limit errors', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  const fullApi = {
    get: async () => ({ favorites: Array.from({ length: 50 }, (_, index) => ({ provider: 'p', model: `m${index}` })) }),
    put: async () => { throw new Error('should not write') },
  }
  const favorites = module._createModelFavoritesStore(fullApi)
  await favorites.load()
  const failures = []
  const tree = module._ModelFavoritesPaneBody({
    locked: true,
    dismiss() {},
    reportFailure: (message) => { failures.push(message) },
    favorites,
    directory: store(directoryState({
      current: null,
      groups: [{ id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'd', name: 'Deep' }] }],
    })),
    loadModels() {},
    selectModel: async () => ({ ok: true, value: undefined }),
    resolveText, t, selectable: true,
  })
  const manage = one(tree, (node) => node.type === 'button' && node.props.role === 'menuitem' && text(node).includes('pane.manage'))
  assert.equal(manage.props.disabled, true)
  manage.props.onClick()
  const manageTree = module._ModelFavoritesPaneBody({
    locked: false,
    dismiss() {},
    reportFailure: (message) => { failures.push(message) },
    favorites,
    directory: store(directoryState({
      current: null,
      groups: [{ id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'd', name: 'Deep' }] }],
    })),
    loadModels() {},
    selectModel: async () => ({ ok: true, value: undefined }),
    resolveText, t, selectable: true,
  })
  const toggle = one(manageTree, (node) => node.type === 'button' && node.props.role === 'switch')
  assert.equal(toggle.props.disabled, false)
  toggle.props.onClick()
  await flush()
  assert.deepEqual(failures, ['error.limit({"count":50})'])
})

test('pane handles a selection failure without details and a rejected toggle', async () => {
  const hook = hooks()
  const { module } = await loadClient(hook)
  const favorites = module._createModelFavoritesStore({
    get: async () => ({ favorites: [] }),
    put: async () => ({ saved: true }),
  })
  await favorites.load()
  const failures = []
  let selectResult = { ok: false }
  const base = {
    locked: false,
    dismiss() {},
    reportFailure: (message) => { failures.push(message) },
    favorites,
    directory: store(directoryState({
      current: null,
      groups: [{ id: 'p', name: 'Provider', models: [{ id: 'm', name: 'Model' }] }],
    })),
    loadModels() {},
    selectModel: async () => selectResult,
    resolveText, t, selectable: true,
  }
  const first = module._ModelFavoritesPaneBody(base)
  const manage = one(first, (node) => node.type === 'button' && node.props['data-dsh-linux-favorites-action'] === 'manage')
  manage.props.onClick()
  const manageTree = module._ModelFavoritesPaneBody(base)
  const row = one(manageTree, (node) => node.type === 'button' && node.props.role === 'menuitemradio')
  row.props.onClick()
  await flush()
  assert.deepEqual(failures, ['error.selectFailed({"message":"unknown error"})'])
  selectResult = 'not a selection result'
  row.props.onClick()
  await flush()
  assert.deepEqual(failures, [
    'error.selectFailed({"message":"unknown error"})',
    'error.selectFailed({"message":"unknown error"})',
  ])

  const rejecting = {
    getSnapshot: favorites.getSnapshot,
    subscribe: favorites.subscribe,
    load: favorites.load,
    toggle: () => Promise.reject(new Error('toggle failed')),
  }
  const rejectingTree = module._ModelFavoritesPaneBody({ ...base, favorites: rejecting })
  const toggle = one(rejectingTree, (node) => node.type === 'button' && node.props.role === 'switch')
  toggle.props.onClick()
  await flush()
  assert.deepEqual(failures.at(-1), 'error.saveFailed({"message":"toggle failed"})')
})
