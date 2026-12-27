// Loads client.js the way DSH's module system does (window.__ModuleLoader__),
// with a small fake DOM for modal dialogs, pointer events and geometry.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const TAG_SELECTOR = /^[a-z][a-z0-9-]*$/

function matchesPart(element, part) {
  if (TAG_SELECTOR.test(part)) return element.tagName === part
  if (part === '[contenteditable]') return element.attributes.has('contenteditable')
  const attributes = [...part.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)]
  if (attributes.length === 0 || attributes.map((match) => match[0]).join('') !== part) {
    throw new Error(`unsupported selector: ${part}`)
  }
  return attributes.every(([, name, value]) =>
    element.attributes.has(name) && (value === undefined || element.attributes.get(name) === value))
}

function matches(element, selector) {
  return selector.split(',').some((part) => matchesPart(element, part.trim()))
}

function offsetOf(translate) {
  const match = /^(-?\d+(?:\.\d+)?)px (-?\d+(?:\.\d+)?)px$/.exec(translate ?? '')
  return match === null ? [0, 0] : [Number(match[1]), Number(match[2])]
}

export class FakeElement {
  constructor({
    tagName = 'div', attributes = {}, parent = null, left = 0, top = 0, width = 0, height = 0,
    overflowX = 'visible', overflowY = 'visible', scrollWidth, scrollHeight,
  } = {}) {
    this.tagName = tagName
    this.attributes = new Map(Object.entries(attributes))
    this.parentElement = parent
    this.style = { translate: '', cursor: '', userSelect: '' }
    this.left = left
    this.top = top
    this.width = width
    this.height = height
    this.clientWidth = width
    this.clientHeight = height
    this.scrollWidth = scrollWidth ?? width
    this.scrollHeight = scrollHeight ?? height
    this.computedStyle = { overflowX, overflowY }
    this.isConnected = true
    this.capturedPointer = null
  }

  matches(selector) {
    return matches(this, selector)
  }

  closest(selector) {
    for (let node = this; node !== null && node !== undefined; node = node.parentElement) {
      if (matches(node, selector)) return node
    }
    return null
  }

  getBoundingClientRect() {
    const [dx, dy] = offsetOf(this.style.translate)
    return {
      left: this.left + dx,
      top: this.top + dy,
      width: this.width,
      height: this.height,
      right: this.left + dx + this.width,
      bottom: this.top + dy + this.height,
    }
  }

  setPointerCapture(pointerId) {
    this.capturedPointer = pointerId
  }

  releasePointerCapture(pointerId) {
    if (this.capturedPointer === pointerId) this.capturedPointer = null
  }
}

export class FakeWindow {
  constructor({ width = 1440, height = 920 } = {}) {
    this.innerWidth = width
    this.innerHeight = height
    this.listeners = new Map()
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
  }

  fire(type, event) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event)
  }

  listenerCount(type) {
    return this.listeners.get(type)?.length ?? 0
  }
}

export class FakeDocument {
  constructor() {
    this.listeners = new Map()
    this.dialogs = []
    this.documentElement = { style: { cursor: '', userSelect: '' } }
    this.styles = []
    this.head = { append: (style) => { this.styles.push(style) } }
  }

  createElement(tagName) {
    if (tagName !== 'style') throw new Error(`unexpected element: ${tagName}`)
    const style = {
      textContent: '',
      remove: () => { this.styles = this.styles.filter((entry) => entry !== style) },
    }
    return style
  }

  querySelector(selector) {
    return this.dialogs.find((dialog) => dialog.isConnected && dialog.matches(selector)) ?? null
  }

  addEventListener(type, listener, capture = false) {
    const list = this.listeners.get(type) ?? []
    list.push({ listener, capture: Boolean(capture) })
    this.listeners.set(type, list)
  }

  removeEventListener(type, listener, capture = false) {
    const list = this.listeners.get(type) ?? []
    const index = list.findIndex((entry) => entry.listener === listener && entry.capture === Boolean(capture))
    if (index >= 0) list.splice(index, 1)
  }

  querySelectorAll(selector) {
    // client.js only queries DIALOG on document; fail loudly if that changes.
    if (selector !== '[role="dialog"][aria-modal="true"]') throw new Error(`unexpected selector: ${selector}`)
    return this.dialogs.filter((dialog) => dialog.isConnected)
  }

  fire(type, event) {
    for (const { listener } of [...(this.listeners.get(type) ?? [])]) listener(event)
  }

  listenerCount(type) {
    return this.listeners.get(type)?.length ?? 0
  }
}

export function loadClient(window, extras = {}) {
  if (extras.document === undefined) throw new Error('loadClient requires extras.document')
  let registration
  window.__ModuleLoader__ = { load(r) { registration = r } }
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window,
    document: extras.document,
    console,
    setTimeout,
    getComputedStyle: extras.getComputedStyle ?? ((element) => element.computedStyle ?? { overflowX: 'visible', overflowY: 'visible' }),
    ...(extras.globals ?? {}),
  })
  if (!registration) throw new Error('dsh-dialog-drag did not register with the module loader')
  const exports = registration.factory(() => { throw new Error('dsh-dialog-drag: unexpected require() in client.js') })
  if (typeof exports?.apply !== 'function') throw new Error('dsh-dialog-drag: factory did not return apply()')
  return { id: registration.id, exports }
}

function pointerEvent(target, type, {
  x = 0, y = 0, pointerId = 1, button = 0, isPrimary = true, pointerType = 'mouse', prevented = false,
} = {}) {
  return {
    type,
    target,
    clientX: x,
    clientY: y,
    pointerId,
    button,
    isPrimary,
    pointerType,
    defaultPrevented: prevented,
    preventDefault() { this.defaultPrevented = true },
  }
}

export function setup({ width = 1440, height = 920 } = {}) {
  const window = new FakeWindow({ width, height })
  const document = new FakeDocument()
  const { id, exports } = loadClient(window, {
    document,
    getComputedStyle: (element) => element.computedStyle ?? { overflowX: 'visible', overflowY: 'visible' },
  })
  const disposers = []
  exports.apply({ effect(fn) { disposers.push(fn()) } })

  function addDialog({ width: dialogWidth = 480, height: dialogHeight = 600, left, top, attributes = {} } = {}) {
    const dialog = new FakeElement({
      attributes: { role: 'dialog', 'aria-modal': 'true', ...attributes },
      left: left ?? Math.round((window.innerWidth - dialogWidth) / 2),
      top: top ?? Math.round((window.innerHeight - dialogHeight) / 2),
      width: dialogWidth,
      height: dialogHeight,
    })
    document.dialogs.push(dialog)
    return dialog
  }

  // Settings the way DSH lays it out: centered in its overlay, sized by CSS.
  // The plugin's own style rule wins over the 824x800 default while it exists.
  function addSettings() {
    const overlay = new FakeElement({ width: window.innerWidth, height: window.innerHeight })
    const mask = new FakeElement({ parent: overlay, width: window.innerWidth, height: window.innerHeight })
    const dialog = addDialog({ width: 824, height: 800, attributes: { 'data-shortcut-modal': 'settings' } })
    dialog.parentElement = overlay
    const size = (property, fallback) => {
      const css = document.styles.map((style) => style.textContent).join('')
      return Number(new RegExp(`[{;]\\s*${property}:[^;]*?(\\d+(?:\\.\\d+)?)px`).exec(css)?.[1] ?? fallback)
    }
    Object.defineProperties(dialog, {
      width: { get: () => Math.min(size('width', 824), window.innerWidth - 16) },
      height: { get: () => Math.min(size('height', 800), window.innerHeight - 16) },
      left: { get: () => (window.innerWidth - dialog.width) / 2 },
      top: { get: () => (window.innerHeight - dialog.height) / 2 },
    })
    return { dialog, mask, overlay }
  }

  function hover(target, { x, y } = {}) {
    document.fire('pointermove', pointerEvent(target, 'pointermove', { x, y }))
  }

  // Returns whether the page would have seen the click.
  function click() {
    let stopped = false
    window.fire('click', { type: 'click', preventDefault() {}, stopPropagation() { stopped = true } })
    return !stopped
  }

  function down(target, { x, y, ...options } = {}) {
    const event = pointerEvent(target, 'pointerdown', { x, y, ...options })
    document.fire('pointerdown', event)
    return event
  }

  function over(target, { x, y, ...options } = {}) {
    const event = pointerEvent(target, 'pointerover', { x, y, ...options })
    document.fire('pointerover', event)
    return event
  }

  function move({ x, y, pointerId = 1 } = {}) {
    window.fire('pointermove', pointerEvent(null, 'pointermove', { x, y, pointerId }))
  }

  function up({ pointerId = 1 } = {}) {
    window.fire('pointerup', pointerEvent(null, 'pointerup', { pointerId }))
  }

  function cancel({ pointerId = 1 } = {}) {
    window.fire('pointercancel', pointerEvent(null, 'pointercancel', { pointerId }))
  }

  function resize(nextWidth, nextHeight, reposition) {
    window.innerWidth = nextWidth
    window.innerHeight = nextHeight
    reposition?.()
    window.fire('resize', { type: 'resize' })
  }

  function dispose() {
    while (disposers.length > 0) disposers.pop()()
  }

  return { id, exports, window, document, addDialog, addSettings, hover, click, down, over, move, up, cancel, resize, dispose }
}
