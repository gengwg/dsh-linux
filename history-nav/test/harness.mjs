// Loads client.js the way DSH's module system does (window.__ModuleLoader__),
// with fake observables, navigation services, and window key listeners.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach } from 'node:test'
import { runInNewContext } from 'node:vm'

let originalDocument
beforeEach(() => { originalDocument = globalThis.document })
afterEach(() => { globalThis.document = originalDocument })

const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-menu-popup], [role="listbox"]'
const MENU = '[role="menu"], [data-menu-popup]'
const EDITING = 'input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"], [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], .xterm'
const TERMINAL = '.xterm'

// Test-only: evaluates the local client.js source as DSH's loader does.
// Never used in production code.
export function loadClient(window, extras = {}) {
  let registration
  window.__ModuleLoader__ = { load(r) { registration = r } }
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window, document: globalThis.document, console, queueMicrotask, navigator: extras.navigator ?? { platform: 'Linux x86_64' },
  })
  if (!registration) throw new Error('dsh-history-nav did not register with the module loader')
  const exports = registration.factory(() => { throw new Error('dsh-history-nav: unexpected require() in client.js') })
  if (typeof exports?.apply !== 'function') throw new Error('dsh-history-nav: factory did not return apply()')
  return { id: registration.id, exports }
}

/**
 * @param {object} o
 * @param {string[]} o.sessions - session ids in the catalog.
 * @param {string} o.current - session retained by the main view.
 * @param {string[]} o.panels - registered global main panel ids.
 * @param {string|null} o.panel - active global main panel.
 * @param {string[]} o.archived - archived session ids.
 * @param {string} o.platform - navigator.platform inside the client module.
 * @param {boolean} o.hiddenMenu - whether a hidden persisted menu is in the document.
 * @param {boolean} o.failSelectPanel - whether non-null panel selection throws.
 */
export function setup({
  sessions = ['a', 'b'], current = 'a', panels = ['plugins'], panel = null, archived = [],
  platform = 'Linux x86_64', menuOpen = false, hiddenMenu = false, failOpen = false, failSelectPanel = false, failDispose = false,
} = {}) {
  const listeners = new Map()
  const sessionListeners = new Set()
  const panelListeners = new Set()
  const opened = []
  const panelCalls = []
  const rows = sessions.map(id => ({ id, blank: false, updatedAt: 0, origin: undefined }))
  let currentId = current
  let panelId = panel
  let menu = menuOpen
  let archivedIds = new Set(archived)
  const registeredPanels = [...panels]

  const sessionSnapshot = () => ({
    ids: rows.map(row => row.id),
    byId: Object.fromEntries(rows.map(row => [row.id, {
      ...row, retainedBy: row.id === currentId ? { mainView: 1 } : {},
    }])),
  })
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

  const previousDocument = globalThis.document
  const disposers = []
  try {
    globalThis.document = {
      querySelectorAll(selector) {
        expectSelector(selector === MENU, selector)
        const menus = []
        if (menu) menus.push({ getClientRects: () => [{ x: 0 }] })
        if (hiddenMenu) menus.push({ hidden: true, getClientRects: () => [{ x: 0 }] })
        return menus
      },
    }
    const { exports } = loadClient({
      addEventListener(type, fn) { listeners.set(type, fn) },
      removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type) },
    }, { navigator: { platform } })
    const ctx = {
      effect(fn) { disposers.push(failDispose ? () => { throw new Error('dispose failed') } : fn()) },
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
          if (id !== null && failSelectPanel) throw new Error('layout.selectPanel failed')
          if (id !== panelId) {
            panelId = id
            notifyPanel()
          }
        },
      },
      slots: {
        entries(key) {
          expectSelector(key === 'main', key)
          return registeredPanels.map(panelKey => ({ options: { key: panelKey } }))
        },
      },
      uiWorkspace: {
        openSession(id) {
          if (failOpen) throw new Error('open failed')
          opened.push(['session', id])
          setLocation({ sessionId: id, panelId: null })
        },
      },
    }
    exports.apply(ctx)
  } catch (error) {
    globalThis.document = previousDocument
    throw error
  }

  function press(key, {
    alt = key.startsWith('Arrow'), shift = false, ctrl = false, meta = false, composing = false,
    prevented = false, inDialog = false, editing = false, terminal = false, keyCode = 0,
  } = {}) {
    let defaultPrevented = prevented
    const event = {
      key, altKey: alt, shiftKey: shift, ctrlKey: ctrl, metaKey: meta, isComposing: composing, keyCode, repeat: false,
      get defaultPrevented() { return defaultPrevented },
      preventDefault() { defaultPrevented = true },
      target: {
        closest(selector) {
          if (selector === OVERLAY) return inDialog ? {} : null
          if (selector === TERMINAL) return terminal ? {} : null
          if (selector === EDITING) return editing || terminal ? {} : null
          throw new Error(`unexpected selector ${selector}`)
        },
      },
    }
    listeners.get('keydown')?.(event)
    return event.defaultPrevented
  }

  async function flush() {
    await Promise.resolve()
    await Promise.resolve()
  }

  return {
    press,
    flush,
    setLocation,
    openSession: id => setLocation({ sessionId: id, panelId: null }),
    selectPanel: id => { panelId = id; notifyPanel() },
    removePanel(id) { const at = registeredPanels.indexOf(id); if (at >= 0) registeredPanels.splice(at, 1) },
    removeSession(id) { const at = rows.findIndex(row => row.id === id); if (at >= 0) rows.splice(at, 1); notifySessions() },
    setArchived(ids) { archivedIds = new Set(ids) },
    setMenuOpen(value) { menu = value },
    opened,
    panelCalls,
    listeners,
    dispose() {
      try { while (disposers.length) disposers.pop()() }
      finally { globalThis.document = previousDocument }
    },
  }
}

function expectSelector(ok, what) { if (!ok) throw new Error(`unexpected selector ${what}`) }
