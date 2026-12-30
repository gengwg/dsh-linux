import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const APPROVAL_SELECTOR = '[data-approval-key]:not([aria-busy="true"]) [data-approval-scroll]'

class FakeElement {
  constructor({ visible = true, input = false, widget = false, dialog = false, contentEditable = false } = {}) {
    this.visible = visible
    this.input = input
    this.widget = widget
    this.dialog = dialog
    this.isContentEditable = contentEditable
    this.focused = false
    this.scrolled = null
  }
  closest(selector) {
    if (this.dialog && selector.includes('[role=dialog]')) return this
    if (this.input && selector.includes('input')) return this
    if (this.widget && selector.includes('[role=combobox]')) return this
    return null
  }
  getClientRects() { return this.visible ? [{}] : [] }
  scrollIntoView(options) { this.scrolled = options }
  focus() { this.focused = true; this.ownerDocument.activeElement = this }
}

function fakeDocument() {
  const doc = {
    activeElement: null,
    approvals: [],
    body: {},
    querySelector(selector) {
      assert.equal(selector, APPROVAL_SELECTOR)
      return doc.approvals[0] ?? null
    },
  }
  return doc
}

function fakeObserver() {
  const created = []
  class Observer {
    constructor(callback) {
      this.callback = callback
      this.disconnected = false
      created.push(this)
    }
    observe(node, options) { this.node = node; this.options = options }
    disconnect() { this.disconnected = true }
    trigger() { this.callback() }
  }
  return { Observer, created }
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
  return factory((id) => {
    if (id === 'react') return { createElement: (type, props, ...children) => ({ type, props, children }) }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected module ${id}`)
  })
}

const key = (overrides = {}) => ({
  defaultPrevented: false, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
  code: 'KeyA', key: 'a', repeat: false, target: null,
  preventDefault() { this.defaultPrevented = true },
  stopPropagation() { this.stopped = true },
  ...overrides,
})

test('a new approval takes focus once and a later approval takes it too', async () => {
  const module = await loadClient()
  const doc = fakeDocument()
  const first = new FakeElement()
  first.ownerDocument = doc
  doc.approvals = [first]
  const observer = fakeObserver()
  const handler = module._createApprovalFocusHandler({ doc, Observer: observer.Observer })
  assert.equal(first.focused, true, 'an approval already present on install takes focus')
  assert.equal(first.scrolled.block, 'nearest')
  first.focused = false
  doc.activeElement = null
  handler.focusNewApproval()
  assert.equal(first.focused, false, 'the same approval is not focused again')
  const second = new FakeElement()
  second.ownerDocument = doc
  doc.approvals = [second]
  observer.created[0].trigger()
  assert.equal(second.focused, true, 'a new approval takes focus after a DOM mutation')
})

test('approval focus stays out of another editor or an open dialog', async () => {
  const module = await loadClient()
  for (const active of [{ input: true }, { widget: true }, { dialog: true }]) {
    const doc = fakeDocument()
    const current = new FakeElement(active)
    current.ownerDocument = doc
    doc.activeElement = current
    const approval = new FakeElement()
    approval.ownerDocument = doc
    doc.approvals = [approval]
    module._createApprovalFocusHandler({ doc, Observer: fakeObserver().Observer })
    assert.equal(approval.focused, false)
    assert.equal(doc.activeElement, current)
  }
})

test('Ctrl+Shift+A returns focus to the approval unless a dialog is active', async () => {
  const module = await loadClient()
  const doc = fakeDocument()
  const approval = new FakeElement()
  approval.ownerDocument = doc
  doc.approvals = [approval]
  const handler = module._createApprovalFocusHandler({ doc, Observer: fakeObserver().Observer })
  approval.focused = false
  doc.activeElement = null
  const event = key({ ctrlKey: true, shiftKey: true, target: doc.body })
  handler.handle(event)
  assert.equal(approval.focused, true)
  assert.equal(event.defaultPrevented, true)
  assert.equal(event.stopped, true)

  approval.focused = false
  doc.activeElement = null
  handler.handle(key({ ctrlKey: true, shiftKey: true, target: new FakeElement({ dialog: true }) }))
  assert.equal(approval.focused, false, 'a dialog keeps its keyboard focus')
  handler.handle(key({ ctrlKey: true, shiftKey: true, repeat: true, target: doc.body }))
  assert.equal(approval.focused, false, 'holding the chord does not refocus repeatedly')
  handler.handle(key({ target: doc.body }))
  assert.equal(approval.focused, false, 'other keys are left to dsh')

  doc.approvals = []
  approval.focused = false
  const noApproval = key({ ctrlKey: true, shiftKey: true, target: doc.body })
  handler.handle(noApproval)
  assert.equal(noApproval.defaultPrevented, false, 'the chord is left alone with no approval card')
  assert.equal(noApproval.stopped, undefined)
})

test('disposing the handler disconnects its observer', async () => {
  const module = await loadClient()
  const observer = fakeObserver()
  const handler = module._createApprovalFocusHandler({ doc: fakeDocument(), Observer: observer.Observer })
  assert.equal(observer.created[0].options.childList, true)
  assert.equal(observer.created[0].options.subtree, true)
  handler.dispose()
  assert.equal(observer.created[0].disconnected, true)
})

test('DOM mutations schedule one approval scan per frame', async () => {
  const module = await loadClient()
  const doc = fakeDocument()
  const observer = fakeObserver()
  const frames = []
  const handler = module._createApprovalFocusHandler({ doc, Observer: observer.Observer, requestFrame: (callback) => frames.push(callback) })
  const approval = new FakeElement()
  approval.ownerDocument = doc
  doc.approvals = [approval]
  observer.created[0].trigger()
  observer.created[0].trigger()
  assert.equal(frames.length, 1, 'mutations in one frame coalesce into one scan')
  assert.equal(approval.focused, false, 'the scan waits for the frame')
  frames[0]()
  assert.equal(approval.focused, true)
})
