// Loads client.js the way DSH's module system does (window.__ModuleLoader__),
// with a fake window, sidebar DOM and client services.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach } from 'node:test'
import { runInNewContext } from 'node:vm'

const previousDocuments = []
beforeEach(() => { previousDocuments.length = 0 })
afterEach(() => { if (previousDocuments.length > 0) globalThis.document = previousDocuments[0] })

// Test-only: evaluates the local client.js source as DSH's loader does.
// Never used in production code.
export function loadClient(window = {}) {
  let registration
  window.__ModuleLoader__ = { load(r) { registration = r } }
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window, document: globalThis.document, console })
  if (!registration) throw new Error('dsh-session-nav did not register with the module loader')
  const exports = registration.factory(() => { throw new Error('dsh-session-nav: unexpected require() in client.js') })
  if (typeof exports?.apply !== 'function') throw new Error('dsh-session-nav: factory did not return apply()')
  return { id: registration.id, exports }
}

const row = key => ({ dataset: { rowKey: key } })
const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

/**
 * @param {object} o
 * @param {string[]} o.rows - sidebar data-row-key values in visual order.
 * @param {object[]} o.sessions - session summaries in host list order.
 * @param {string} o.current - the session shown in the main view.
 */
export function setup({ rows = [], sessions = [], current, archived = [], menuOpen = false, failOpen = false, failDispose = false } = {}) {
  const listeners = new Map()
  const opened = []
  const byId = Object.fromEntries(sessions.map(s => [s.id, {
    blank: false, updatedAt: 0, ...s, retainedBy: s.id === current ? { mainView: 1 } : {},
  }]))
  const previousDocument = globalThis.document
  const document = globalThis.document = {
    querySelectorAll(selector) {
      expectSelector(selector === '[data-row-key]', selector)
      return rows.map(row)
    },
    querySelector(selector) {
      expectSelector(selector === '[role="menu"]', selector)
      return menuOpen ? {} : null
    },
  }
  previousDocuments.push(previousDocument)
  const { exports } = loadClient({
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type) },
  })
  const disposers = []
  const ctx = {
    effect(fn) { disposers.push(failDispose ? () => { throw new Error('dispose failed') } : fn()) },
    sessions: { list: { getSnapshot: () => ({ ids: sessions.map(s => s.id), byId }) } },
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: archived }) } },
    uiWorkspace: {
      openSession(id) { if (failOpen) throw new Error('open failed'); opened.push(['session', id]) },
      openWorkspace(id) { opened.push(['workspace', id]); return Promise.resolve() },
    },
  }
  exports.apply(ctx)

  function press(key, { alt = true, shift = false, ctrl = false, meta = false, composing = false, prevented = false, inDialog = false } = {}) {
    let defaultPrevented = prevented
    const event = {
      key, altKey: alt, shiftKey: shift, ctrlKey: ctrl, metaKey: meta, isComposing: composing, repeat: false,
      get defaultPrevented() { return defaultPrevented },
      preventDefault() { defaultPrevented = true },
      target: { closest: sel => { expectSelector(sel === OVERLAY, sel); return inDialog ? {} : null } },
    }
    listeners.get('keydown')?.(event)
    return event.defaultPrevented
  }
  return { press, opened, listeners, dispose() {
    try { while (disposers.length) disposers.pop()() }
    finally { globalThis.document = previousDocument }
  } }
}

function expectSelector(ok, what) { if (!ok) throw new Error(`unexpected selector ${what}`) }
