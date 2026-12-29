import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

class FakeElement {
  constructor({ visible = true, input = false, dialog = false, contentEditable = false } = {}) {
    this.visible = visible
    this.input = input
    this.dialog = dialog
    this.isContentEditable = contentEditable
    this.focused = false
  }
  closest(selector) {
    if (this.dialog && selector.includes('[role=dialog]')) return this
    if (this.input && selector.includes('input')) return this
    return null
  }
  getClientRects() { return this.visible ? [{}] : [] }
  focus() { this.focused = true; this.ownerDocument.activeElement = this }
}

function fakeSelection() {
  const selection = {
    ranges: [],
    removeAllRanges() { this.removed = true },
    addRange(range) { this.ranges.push(range) },
  }
  return selection
}

function fakeDocument(composers) {
  const doc = {
    activeElement: null,
    querySelectorAll(selector) {
      assert.equal(selector, '[data-composer-input]')
      return composers
    },
    createRange() {
      return { node: null, collapsed: false, selectNodeContents(node) { this.node = node }, collapse(toEnd) { this.collapsed = toEnd } }
    },
  }
  for (const composer of composers) composer.ownerDocument = doc
  return doc
}

async function loadClient() {
  let factory
  const context = {
    Element: FakeElement,
    document: { baseURI: 'http://localhost/', head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    URL, console, Response, Promise,
    setTimeout, clearTimeout, TextDecoder,
    window: { __ModuleLoader__: { load(definition) { factory = definition.factory } } },
  }
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), context)
  const primitives = new Proxy({}, { get: () => () => {} })
  const module = factory((id) => {
    if (id === 'react') return { createElement: (type, props, ...children) => ({ type, props, children }) }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected module ${id}`)
  })
  return module
}

const key = (overrides = {}) => ({
  defaultPrevented: false, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
  code: 'KeyA', key: 'a', isComposing: false, ...overrides,
})

test('typing outside a text field focuses the message box at the end', async () => {
  const module = await loadClient()
  const composer = new FakeElement({ contentEditable: true })
  const doc = fakeDocument([composer])
  const selection = fakeSelection()
  const handler = module._createTypeToFocusHandler({ win: {}, doc, selection: () => selection })
  handler.handle(key())
  assert.equal(composer.focused, true)
  assert.equal(doc.activeElement, composer)
  assert.equal(selection.ranges.length, 1)
  assert.equal(selection.ranges[0].node, composer)
  assert.equal(selection.ranges[0].collapsed, false, 'the caret is placed at the end of the composer')
})

test('typing stays out of the message box when focus is in a text field or dialog', async () => {
  const module = await loadClient()
  const composer = new FakeElement({ contentEditable: true })
  const doc = fakeDocument([composer])
  const selection = fakeSelection()
  const handler = module._createTypeToFocusHandler({ win: {}, doc, selection: () => selection })
  doc.activeElement = new FakeElement({ input: true })
  handler.handle(key())
  assert.equal(composer.focused, false)
  doc.activeElement = new FakeElement({ dialog: true })
  handler.handle(key())
  assert.equal(composer.focused, false)
  doc.activeElement = null
  handler.handle(key({ isComposing: true }))
  assert.equal(composer.focused, false)
  handler.handle(key({ ctrlKey: true }))
  assert.equal(composer.focused, false)
  handler.handle(key({ key: ' ' }))
  assert.equal(composer.focused, false)
  handler.handle(key({ defaultPrevented: true }))
  assert.equal(composer.focused, false)
})

test('the type-to-focus switch turns typing off but not paste', async () => {
  const module = await loadClient()
  const composer = new FakeElement({ contentEditable: true })
  const doc = fakeDocument([composer])
  const selection = fakeSelection()
  const win = { __dshLinuxTypeToFocus: false }
  const handler = module._createTypeToFocusHandler({ win, doc, selection: () => selection })
  handler.handle(key())
  assert.equal(composer.focused, false)
  handler.handle(key({ ctrlKey: true, code: 'KeyV', key: 'v' }))
  assert.equal(composer.focused, true)

  const composer2 = new FakeElement({ contentEditable: true })
  const doc2 = fakeDocument([composer2])
  const selection2 = fakeSelection()
  const second = module._createTypeToFocusHandler({ win: {}, doc: doc2, selection: () => selection2 })
  second.setEnabled(false)
  second.handle(key())
  assert.equal(composer2.focused, false)
  second.handle(key({ ctrlKey: true, shiftKey: true, code: 'KeyV', key: 'V' }))
  assert.equal(composer2.focused, true)
})

test('a live shell switch overrides the route setting read at startup', async () => {
  const module = await loadClient()
  const composer = new FakeElement({ contentEditable: true })
  const doc = fakeDocument([composer])
  const win = { __dshLinuxTypeToFocus: false }
  const handler = module._createTypeToFocusHandler({ win, doc, selection: () => fakeSelection() })
  handler.setEnabled(true)
  handler.handle(key())
  assert.equal(composer.focused, false, 'the shell switch wins while it is set')
  win.__dshLinuxTypeToFocus = true
  handler.setEnabled(false)
  handler.handle(key())
  assert.equal(composer.focused, true, 'turning the shell switch back on works without a reload')
})

test('hidden composers are ignored', async () => {
  const module = await loadClient()
  const hidden = new FakeElement({ contentEditable: true, visible: false })
  const visible = new FakeElement({ contentEditable: true })
  const doc = fakeDocument([hidden, visible])
  const handler = module._createTypeToFocusHandler({ win: {}, doc, selection: () => fakeSelection() })
  handler.handle(key())
  assert.equal(hidden.focused, false)
  assert.equal(visible.focused, true)
})

test('typing starts off until the saved setting enables it', async () => {
  const module = await loadClient()
  const composer = new FakeElement({ contentEditable: true })
  const doc = fakeDocument([composer])
  const handler = module._createTypeToFocusHandler({ win: {}, doc, selection: () => fakeSelection() })
  handler.setEnabled(false)
  handler.handle(key())
  assert.equal(composer.focused, false)
  handler.setEnabled(true)
  handler.handle(key())
  assert.equal(composer.focused, true)
})
