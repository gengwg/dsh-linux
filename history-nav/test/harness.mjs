// Loads client.js the way DSH's module system does (window.__ModuleLoader__),
// with fake observables, navigation services, and window key listeners.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

// Test-only: evaluates the local client.js source as DSH's loader does.
// Never used in production code. The document mock is an explicit dependency.
export function loadClient(window, extras = {}) {
  if (extras.document === undefined) throw new Error('loadClient requires extras.document')
  let registration
  window.__ModuleLoader__ = { load(r) { registration = r } }
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window, document: extras.document, console, queueMicrotask,
    navigator: extras.navigator ?? { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' },
    ...(extras.globals ?? {}),
  })
  if (!registration) throw new Error('dsh-history-nav did not register with the module loader')
  const exports = registration.factory(() => { throw new Error('dsh-history-nav: unexpected require() in client.js') })
  if (typeof exports?.apply !== 'function') throw new Error('dsh-history-nav: factory did not return apply()')
  return { id: registration.id, exports }
}

export function clientConstants() {
  const noopWindow = { addEventListener() {}, removeEventListener() {} }
  return loadClient(noopWindow, { document: {} }).exports.constants
}

function userAgentFor(platform) {
  return /mac|ipod|iphone|ipad/i.test(platform)
    ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
    : 'Mozilla/5.0 (X11; Linux x86_64)'
}

function navigatorFor(platform, userAgentDataPlatform) {
  const userAgent = userAgentFor(platform)
  return userAgentDataPlatform === undefined
    ? { userAgent }
    : { userAgent, userAgentData: { platform: userAgentDataPlatform } }
}

/**
 * Callers must dispose() in try/finally; apply failures run registered
 * disposers. The mock document is passed only into the client VM context and
 * never installed on globalThis.
 * @param {object} o
 * @param {string[]} o.sessions - session ids in the catalog.
 * @param {string} o.current - session retained by the main view.
 * @param {string[]} o.panels - registered global main panel ids.
 * @param {string|null} o.panel - active global main panel.
 * @param {string[]} o.archived - archived session ids.
 * @param {string} [o.platform] - platform hint used to derive navigator.userAgent inside the client module.
 * @param {string} [o.userAgentDataPlatform] - navigator.userAgentData.platform when set.
 * @param {boolean} [o.menuOpen] - whether a visible menu is in the document.
 * @param {boolean} [o.hiddenMenu] - whether a hidden persisted menu is in the document.
 * @param {boolean} [o.ariaHiddenMenu] - whether an aria-hidden menu is in the document.
 * @param {boolean} [o.invisibleMenu] - whether a zero-layout menu is in the document.
 * @param {boolean} [o.failOpen] - whether every openSession call throws.
 * @param {boolean} [o.failSelectPanel] - whether non-null panel selection throws.
 * @param {number} [o.failOpenAfter] - number of openSession calls that succeed before later calls throw.
 * @param {boolean} [o.failDispose] - whether the effect disposer throws after cleanup.
 */
export function setup({
  sessions = ['a', 'b'], current = 'a', panels = ['plugins'], panel = null, archived = [],
  platform = 'Linux x86_64', userAgentDataPlatform, menuOpen = false, hiddenMenu = false, ariaHiddenMenu = false,
  invisibleMenu = false, failOpen = false, failSelectPanel = false, failOpenAfter = Infinity, failDispose = false,
} = {}) {
  const listeners = new Map()
  const sessionListeners = new Set()
  const panelListeners = new Set()
  const opened = []
  const panelCalls = []
  const slotCalls = []
  const snapshotCalls = []
  const rows = sessions.map(id => ({ id, blank: false, updatedAt: 0, origin: undefined }))
  let currentId = current
  let panelId = panel
  let menu = menuOpen
  let archivedIds = new Set(archived)
  let ambiguousMainView = false
  let failSnapshot = false
  let failSlots = false
  const lookupFault = { on: false, count: 0, target: null }
  // client.js creates exactly one Map (lookupFailures); scope fault to it.
  class FaultyMap extends Map {
    constructor(...args) {
      super(...args)
      lookupFault.target ??= this
    }
    delete(key) {
      if (this === lookupFault.target && lookupFault.on) {
        lookupFault.count += 1
        throw new Error('lookup delete failed')
      }
      return super.delete(key)
    }
  }
  let failOpenNow = failOpen
  let failSelectPanelNow = failSelectPanel
  let failOpenAfterNow = failOpenAfter
  const registeredPanels = [...panels]

  const sessionSnapshot = () => {
    snapshotCalls.push('sessions')
    if (failSnapshot) throw new Error('sessions snapshot failed')
    return {
      ids: rows.map(row => row.id),
      byId: Object.fromEntries(rows.map(row => [row.id, {
        ...row, retainedBy: row.id === currentId || ambiguousMainView ? { mainView: 1 } : {},
      }])),
    }
  }
  const panelSnapshot = () => ({ activePanelId: panelId })
  const notifySessions = () => { for (const listener of [...sessionListeners]) listener() }
  const notifyPanel = () => { for (const listener of [...panelListeners]) listener() }

  function setLocation({ sessionId = currentId, panelId: nextPanel = panelId } = {}) {
    if (sessionId !== currentId) {
      currentId = sessionId
      notifySessions()
    }
    if (nextPanel !== panelId) {
      panelId = nextPanel
      notifyPanel()
    }
  }

  const disposers = []
  let selectors
  let constants
  const mockDocument = {
    activeElement: null,
    body: {},
    documentElement: {},
    querySelectorAll(selector) {
      expectSelector(selector === selectors.VISIBLE_MENU, selector)
      const menus = []
      if (menu) menus.push({ getClientRects: () => [{ x: 0 }] })
      if (hiddenMenu) menus.push({ hidden: true, getClientRects: () => [{ x: 0 }] })
      if (ariaHiddenMenu) menus.push({ getAttribute: name => name === 'aria-hidden' ? 'true' : null, getClientRects: () => [{ x: 0 }] })
      if (invisibleMenu) menus.push({ getClientRects: () => [] })
      return menus.filter((entry) => {
        if (entry.hidden && selector.includes(':not([hidden])')) return false
        if (entry.getAttribute?.('aria-hidden') === 'true' && selector.includes(':not([aria-hidden="true"])')) return false
        return true
      })
    },
  }
  let openCalls = 0
  try {
    const { exports } = loadClient({
      addEventListener(type, fn) { listeners.set(type, fn) },
      removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type) },
    }, {
      document: mockDocument,
      navigator: navigatorFor(platform, userAgentDataPlatform),
      globals: { Map: FaultyMap },
    })
    selectors = exports.selectors
    constants = exports.constants
    const ctx = {
      effect(fn) {
        const dispose = fn()
        disposers.push(failDispose ? () => { dispose(); throw new Error('dispose failed') } : dispose)
      },
      sessions: {
        list: {
          getSnapshot: sessionSnapshot,
          subscribe(listener) { sessionListeners.add(listener); return () => sessionListeners.delete(listener) },
        },
      },
      workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: [...archivedIds] }) } },
      layout: {
        panelInfo: {
          getSnapshot: panelSnapshot,
          subscribe(listener) { panelListeners.add(listener); return () => panelListeners.delete(listener) },
        },
        selectPanel(id) {
          panelCalls.push(id)
          if (id !== null && !registeredPanels.includes(id)) throw new Error(`layout.selectPanel: main panel "${id}" is not registered`)
          if (id !== null && failSelectPanelNow) throw new Error('layout.selectPanel failed')
          if (id !== panelId) {
            panelId = id
            notifyPanel()
          }
        },
      },
      slots: {
        entries(key) {
          expectSelector(key === 'main', key)
          slotCalls.push(key)
          if (failSlots) throw new Error('slots entries failed')
          return registeredPanels.map(panelKey => ({ options: { key: panelKey } }))
        },
      },
      uiWorkspace: {
        openSession(id) {
          openCalls += 1
          if (failOpenNow || openCalls > failOpenAfterNow) throw new Error('open failed')
          opened.push(['session', id])
          setLocation({ sessionId: id, panelId: null })
        },
      },
    }
    exports.apply(ctx)
  } catch (error) {
    const cleanupErrors = []
    while (disposers.length) {
      try { disposers.pop()() } catch (cleanupError) { cleanupErrors.push(cleanupError) }
    }
    if (cleanupErrors.length) throw new AggregateError([error, ...cleanupErrors], 'apply and disposers failed')
    throw error
  }

  function press(key, {
    alt = key.startsWith('Arrow'), shift = false, ctrl = false, meta = false, composing = false,
    prevented = false, inDialog = false, editing = false, terminal = false, interactive = false,
    shadowInteractive = false, containerTabindex = false, activeUnknown = false, keyCode = 0,
  } = {}) {
    let defaultPrevented = prevented
    let listenerPrevented = false
    const target = {
      closest(selector) {
        if (selector === selectors.OVERLAY) return inDialog ? {} : null
        if (selector === selectors.TERMINAL) return terminal ? {} : null
        if (selector === selectors.EDITING) return editing || terminal ? {} : null
        if (selector === selectors.INTERACTIVE) {
          return interactive || (containerTabindex && selector.includes('tabindex')) ? {} : null
        }
        throw new Error(`dsh-history-nav harness: unexpected press closest selector ${JSON.stringify(selector)}`)
      },
    }
    const shadowNode = {
      closest(selector) {
        if (selector === selectors.INTERACTIVE) return shadowInteractive ? {} : null
        if (selector === selectors.EDITING) return null
        if (selector === selectors.OVERLAY) return null
        if (selector === selectors.TERMINAL) return null
        throw new Error(`dsh-history-nav harness: unexpected shadow closest selector ${JSON.stringify(selector)}`)
      },
    }
    const event = {
      key, altKey: alt, shiftKey: shift, ctrlKey: ctrl, metaKey: meta, isComposing: composing, keyCode, repeat: false,
      get defaultPrevented() { return defaultPrevented },
      preventDefault() { defaultPrevented = true; listenerPrevented = true },
      target,
      composedPath: () => shadowInteractive ? [shadowNode, target] : [target],
    }
    const previousActive = mockDocument.activeElement
    if (activeUnknown) mockDocument.activeElement = { isContentEditable: false, tabIndex: -1, closest: () => null }
    try {
      listeners.get('keydown')?.(event)
    } finally {
      if (activeUnknown) mockDocument.activeElement = previousActive
    }
    return listenerPrevented
  }

  async function flush() {
    await Promise.resolve()
    await Promise.resolve()
  }

  return {
    /** Dispatch one keydown through the fake window listener. */
    press,
    /** Flush queued microtasks for notification coalescing. */
    flush,
    /** Move the fake location without recording an openSession call. */
    setLocation,
    /** @param {string} id */
    openSession: id => setLocation({ sessionId: id, panelId: null }),
    /** @param {string|null} id */
    selectPanel: id => { panelId = id; notifyPanel() },
    /** @param {string} id */
    removePanel(id) { const at = registeredPanels.indexOf(id); if (at >= 0) registeredPanels.splice(at, 1) },
    /** @param {string} id */
    addPanel(id) { if (!registeredPanels.includes(id)) registeredPanels.push(id) },
    /** @param {string} id */
    removeSession(id) { const at = rows.findIndex(row => row.id === id); if (at >= 0) rows.splice(at, 1); notifySessions() },
    /** @param {string[]} ids */
    setArchived(ids) { archivedIds = new Set(ids) },
    /** @param {boolean} value - give every session mainView rank to simulate a switch. */
    setAmbiguousMainView(value) { ambiguousMainView = value },
    /** @param {boolean} value - open or close the fake visible menu popup. */
    setMenuOpen(value) { menu = value },
    /** @param {boolean} value - make session snapshots throw. */
    setSnapshotError(value) { failSnapshot = value },
    /** @param {boolean} value - make slots.entries throw. */
    setSlotsError(value) { failSlots = value },
    /** @param {boolean} value - make the lookup-failure Map delete throw. */
    setLookupDeleteFailure(value) { lookupFault.on = value },
    /** Number of injected lookup-failure delete throws observed. */
    get lookupDeleteFailures() { return lookupFault.count },
    /**
     * Update failure toggles.
     * @param {{ failOpen?: boolean, failSelectPanel?: boolean, failOpenAfter?: number }} next
     */
    setFailures(next = {}) {
      if ('failOpen' in next) failOpenNow = next.failOpen
      if ('failSelectPanel' in next) failSelectPanelNow = next.failSelectPanel
      if ('failOpenAfter' in next) failOpenAfterNow = next.failOpenAfter
    },
    opened,
    panelCalls,
    slotCalls,
    snapshotCalls,
    listeners,
    constants,
    dispose() {
      const errors = []
      while (disposers.length) {
        try { disposers.pop()() } catch (error) { errors.push(error) }
      }
      if (errors.length === 1) throw errors[0]
      if (errors.length > 1) throw new AggregateError(errors, `${errors.length} disposers failed`)
    },
  }
}

function expectSelector(ok, what) {
  if (!ok) throw new Error(`dsh-history-nav harness: unexpected selector ${JSON.stringify(what)}; client selector contract changed`)
}
