import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FakeElement, loadClient, setup } from './harness.mjs'

const pointer = (s, target, x, y, options = {}) => s.down(target, { x, y, ...options })

test('package, host, client, and bundle patch share the plugin name', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const host = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.ok(host.includes(`export const name = '${pkg.name}'`), 'host name matches package.json')
  assert.ok(client.includes(`id: '${pkg.name}'`), 'client loader id matches package.json')
  assert.ok(client.includes(`name: '${pkg.name}'`), 'client plugin name matches package.json')
  assert.ok(patch.includes(`name: ${pkg.name}`), 'bundle patch name matches package.json')
})

test('declares its module name, no injected services, and exposes selectors and constants', () => {
  const window = { addEventListener() {}, removeEventListener() {} }
  const { id, exports } = loadClient(window, { document: {} })
  assert.equal(id, 'dsh-dialog-drag')
  assert.equal(exports.name, 'dsh-dialog-drag')
  assert.deepEqual([...exports.inject], [])
  assert.equal(exports.selectors.DIALOG, '[role="dialog"][aria-modal="true"]')
  assert.equal(exports.constants.HEADER_HEIGHT, 64)
  assert.equal(exports.constants.VIEWPORT_MARGIN, 8)
})

test('dragging the header moves a Settings-sized dialog and clamps it to the viewport', () => {
  const s = setup()
  try {
    const dialog = s.addDialog({ width: 824, height: 800 })
    const title = new FakeElement({ parent: dialog })
    s.document.documentElement.style.cursor = 'wait'
    s.document.documentElement.style.userSelect = 'text'
    const down = pointer(s, title, 400, 80)
    assert.equal(down.defaultPrevented, true)
    assert.equal(dialog.style.cursor, 'grabbing')
    assert.equal(s.document.documentElement.style.cursor, 'grabbing')
    s.move({ x: 600, y: 120 })
    s.up()
    assert.equal(dialog.style.translate, '200px 40px')
    assert.equal(dialog.style.cursor, '')
    assert.equal(dialog.style.userSelect, '')
    assert.equal(s.document.documentElement.style.cursor, 'wait')
    assert.equal(s.document.documentElement.style.userSelect, 'text')
    assert.equal(dialog.capturedPointer, null)

    // A second drag starts from the moved rectangle, not from the centered base.
    const moved = dialog.getBoundingClientRect()
    pointer(s, title, moved.left + 50, moved.top + 20)
    s.move({ x: moved.left - 50, y: moved.top })
    s.up()
    assert.equal(dialog.style.translate, '100px 20px')

    // Huge drags stay inside the 8px viewport margin on every side.
    const current = dialog.getBoundingClientRect()
    pointer(s, title, current.left + 10, current.top + 10)
    s.move({ x: 5000, y: 5000 })
    s.up()
    assert.equal(dialog.style.translate, '300px 52px')
    const right = dialog.getBoundingClientRect()
    assert.equal(right.left + right.width, 1440 - 8)
    assert.equal(right.top + right.height, 920 - 8)

    const clamped = dialog.getBoundingClientRect()
    pointer(s, title, clamped.left + 10, clamped.top + 10)
    s.move({ x: -5000, y: -5000 })
    s.up()
    assert.equal(dialog.style.translate, '-300px -52px')
    const left = dialog.getBoundingClientRect()
    assert.equal(left.left, 8)
    assert.equal(left.top, 8)
  } finally {
    s.dispose()
  }
})

test('the smaller Shortcuts dialog can move farther, including its own offset', () => {
  const s = setup()
  try {
    const dialog = s.addDialog({ width: 480, height: 600 })
    const header = new FakeElement({ tagName: 'header', parent: dialog })
    const title = new FakeElement({ tagName: 'h2', parent: header })
    pointer(s, title, 500, 200)
    s.move({ x: 1500, y: -100 })
    s.up()
    assert.equal(dialog.style.translate, '472px -152px')
    const rect = dialog.getBoundingClientRect()
    assert.equal(rect.left + rect.width, 1440 - 8)
    assert.equal(rect.top, 8)
  } finally {
    s.dispose()
  }
})

test('interactive controls, scrollable areas, body content, and full-viewport dialogs are not drag handles', () => {
  const s = setup()
  try {
    const dialog = s.addDialog({ width: 824, height: 800 })
    const header = new FakeElement({ tagName: 'header', parent: dialog })
    const close = new FakeElement({ tagName: 'button', parent: header })
    const input = new FakeElement({ tagName: 'input', parent: header })
    const body = new FakeElement({ parent: dialog })
    const scrollArea = new FakeElement({ parent: dialog, overflowY: 'auto', height: 300, scrollHeight: 1200 })
    const scrollRow = new FakeElement({ parent: scrollArea })

    const ignored = [
      pointer(s, close, 400, 80),
      pointer(s, input, 400, 80),
      pointer(s, body, 400, 80 + 64 + 1),
      pointer(s, scrollRow, 400, 80),
      pointer(s, new FakeElement({ parent: dialog }), 400, 80, { button: 2 }),
      pointer(s, new FakeElement({ parent: dialog }), 400, 80, { isPrimary: false }),
    ]
    for (const event of ignored) assert.equal(event.defaultPrevented, false)
    assert.equal(pointer(s, new FakeElement({ parent: dialog }), 400, 80, { prevented: true }).defaultPrevented, true)
    assert.equal(dialog.style.translate, '')

    const full = s.addDialog({ width: 1440, height: 920, left: 0, top: 0 })
    const fullTitle = new FakeElement({ parent: full })
    assert.equal(pointer(s, fullTitle, 200, 20).defaultPrevented, false)
    assert.equal(full.style.translate, '')
  } finally {
    s.dispose()
  }
})

test('a header click on the boundary still drags, and a non-body target keeps existing behavior', () => {
  const s = setup()
  try {
    const dialog = s.addDialog({ width: 480, height: 600 })
    const header = new FakeElement({ parent: dialog })
    const title = new FakeElement({ tagName: 'h2', parent: header })
    const rect = dialog.getBoundingClientRect()
    assert.equal(pointer(s, title, rect.left + 10, rect.top + 64).defaultPrevented, true)
    s.move({ x: rect.left + 30, y: rect.top + 84 })
    s.up()
    assert.equal(dialog.style.translate, '20px 20px')
  } finally {
    s.dispose()
  }
})

test('hovering the draggable header shows a grab cursor, and leaves other areas alone', () => {
  const s = setup()
  try {
    const dialog = s.addDialog({ width: 480, height: 600 })
    const header = new FakeElement({ tagName: 'header', parent: dialog })
    const title = new FakeElement({ tagName: 'h2', parent: header })
    const close = new FakeElement({ tagName: 'button', parent: header })
    const body = new FakeElement({ parent: dialog })
    const outside = new FakeElement({ parent: null })

    s.over(title, { x: 500, y: 200 })
    assert.equal(dialog.style.cursor, 'grab')
    s.over(close, { x: 700, y: 200 })
    assert.equal(dialog.style.cursor, '')
    s.over(title, { x: 500, y: 200 })
    assert.equal(dialog.style.cursor, 'grab')
    s.over(body, { x: 500, y: 400 })
    assert.equal(dialog.style.cursor, '')
    s.over(title, { x: 500, y: 200 })
    assert.equal(dialog.style.cursor, 'grab')
    s.over(outside, { x: 10, y: 10 })
    assert.equal(dialog.style.cursor, '')

    const second = s.addDialog({ width: 480, height: 600 })
    const secondHeader = new FakeElement({ tagName: 'header', parent: second })
    const secondTitle = new FakeElement({ tagName: 'h2', parent: secondHeader })
    s.over(title, { x: 500, y: 200 })
    assert.equal(dialog.style.cursor, 'grab')
    s.over(secondTitle, { x: 500, y: 200 })
    assert.equal(dialog.style.cursor, '')
    assert.equal(second.style.cursor, 'grab')
  } finally {
    s.dispose()
  }
})

test('resizing the window pulls a moved dialog back inside the viewport', () => {
  const s = setup()
  try {
    const dialog = s.addDialog({ width: 824, height: 800 })
    const title = new FakeElement({ parent: dialog })
    pointer(s, title, 340, 70)
    s.move({ x: 3400, y: 70 })
    s.up()
    assert.equal(dialog.style.translate, '300px 0px')

    // Narrower viewport recenters the dialog at (1000 - 824) / 2 = 88.
    s.resize(1000, 920, () => { dialog.left = 88 })
    assert.equal(dialog.style.translate, '80px 0px')
    const rect = dialog.getBoundingClientRect()
    assert.equal(rect.left + rect.width, 1000 - 8)

    // A second resize keeps the clamped offset inside the new viewport too.
    s.resize(900, 920, () => { dialog.left = 38 })
    assert.equal(dialog.style.translate, '30px 0px')
    const narrow = dialog.getBoundingClientRect()
    assert.equal(narrow.left + narrow.width, 900 - 8)
  } finally {
    s.dispose()
  }
})

test('a dialog too wide for the viewport stays centered horizontally while it moves vertically', () => {
  const s = setup()
  try {
    const dialog = s.addDialog({ width: 1440 - 8 * 2, height: 600, left: 8 })
    const title = new FakeElement({ parent: dialog })
    pointer(s, title, 400, 180)
    s.move({ x: 700, y: 220 })
    s.up()
    assert.equal(dialog.style.translate, '0px 40px')
  } finally {
    s.dispose()
  }
})

test('each open dialog has its own offset, and closing/reopening starts centered again', () => {
  const s = setup()
  try {
    const first = s.addDialog({ width: 480, height: 600 })
    const firstTitle = new FakeElement({ parent: first })
    pointer(s, firstTitle, 500, 200)
    s.move({ x: 600, y: 250 })
    s.up()
    assert.equal(first.style.translate, '100px 50px')
    first.isConnected = false

    const second = s.addDialog({ width: 480, height: 600 })
    const secondTitle = new FakeElement({ parent: second })
    assert.equal(second.style.translate, '')
    pointer(s, secondTitle, 500, 200)
    s.move({ x: 540, y: 220 })
    s.up()
    assert.equal(second.style.translate, '40px 20px')
  } finally {
    s.dispose()
  }
})

test('a pointercancel ends the drag and cleanup removes listeners and offsets', () => {
  const s = setup()
  try {
    const dialog = s.addDialog({ width: 480, height: 600 })
    const title = new FakeElement({ parent: dialog })
    pointer(s, title, 500, 200)
    s.move({ x: 550, y: 220 })
    s.cancel()
    assert.equal(dialog.style.translate, '50px 20px')
    s.move({ x: 900, y: 500 })
    assert.equal(dialog.style.translate, '50px 20px')
    assert.equal(s.window.listenerCount('pointermove'), 0)
    assert.equal(s.window.listenerCount('pointerup'), 0)

    const untouched = s.addDialog({ width: 320, height: 240 })
    untouched.style.cursor = 'crosshair'
    untouched.style.translate = '7px 3px'
    s.dispose()
    assert.equal(dialog.style.translate, '')
    assert.equal(dialog.style.cursor, '')
    assert.equal(untouched.style.cursor, 'crosshair')
    assert.equal(untouched.style.translate, '7px 3px')
    assert.equal(s.window.listenerCount('resize'), 0)
    assert.equal(s.document.listenerCount('pointerdown'), 0)
    assert.equal(s.document.listenerCount('pointerover'), 0)
    const event = pointer(s, title, 500, 200)
    assert.equal(event.defaultPrevented, false)
    s.move({ x: 900, y: 500 })
    s.up()
    assert.equal(dialog.style.translate, '')
  } finally {
    s.dispose()
  }
})

test('a dialog removed mid-drag still releases the drag on pointerup', () => {
  const s = setup()
  try {
    const dialog = s.addDialog({ width: 480, height: 600 })
    const title = new FakeElement({ parent: dialog })
    s.document.documentElement.style.cursor = 'wait'
    pointer(s, title, 500, 200)
    s.move({ x: 550, y: 220 })
    dialog.isConnected = false
    assert.equal(s.document.documentElement.style.cursor, 'grabbing')
    s.up()
    assert.equal(s.document.documentElement.style.cursor, 'wait')
    assert.equal(s.document.documentElement.style.userSelect, '')
    assert.equal(s.window.listenerCount('pointermove'), 0)
    assert.equal(s.window.listenerCount('pointerup'), 0)
    s.dispose()
    assert.equal(dialog.style.translate, '')
  } finally {
    // dispose() is idempotent; finally covers assertion failures only.
    s.dispose()
  }
})

const edges = (dialog) => {
  const { left, top, right, bottom } = dialog.getBoundingClientRect()
  return { left, top, right, bottom }
}

test('dragging just outside an edge of Settings resizes it and leaves the opposite edge in place', () => {
  const s = setup()
  try {
    const { dialog, mask } = s.addSettings()
    assert.deepEqual(edges(dialog), { left: 308, top: 60, right: 1132, bottom: 860 })

    assert.equal(pointer(s, mask, 1135, 400).defaultPrevented, true)
    s.move({ x: 1236, y: 500 })
    assert.equal(s.document.documentElement.style.cursor, 'ew-resize')
    s.up()
    assert.deepEqual(edges(dialog), { left: 308, top: 60, right: 1233, bottom: 860 })

    pointer(s, mask, 305, 400)
    s.move({ x: 205, y: 400 })
    s.up()
    assert.deepEqual(edges(dialog), { left: 208, top: 60, right: 1233, bottom: 860 })

    pointer(s, mask, 700, 863)
    s.move({ x: 700, y: 763 })
    s.up()
    assert.deepEqual(edges(dialog), { left: 208, top: 60, right: 1233, bottom: 760 })

    pointer(s, mask, 700, 57)
    s.move({ x: 700, y: 157 })
    s.up()
    assert.deepEqual(edges(dialog), { left: 208, top: 160, right: 1233, bottom: 760 })
  } finally {
    s.dispose()
  }
})

test('a corner resizes both ways, between the minimum size and the viewport margin', () => {
  const s = setup()
  try {
    const { dialog } = s.addSettings()
    const body = new FakeElement({ parent: dialog })
    pointer(s, body, 1130, 858)
    s.move({ x: 5000, y: 5000 })
    assert.deepEqual(edges(dialog), { left: 308, top: 60, right: 1432, bottom: 912 })
    s.move({ x: -5000, y: -5000 })
    s.up()
    const { MIN_WIDTH, MIN_HEIGHT } = s.exports.constants
    assert.deepEqual(edges(dialog), { left: 308, top: 60, right: 308 + MIN_WIDTH, bottom: 60 + MIN_HEIGHT })
  } finally {
    s.dispose()
  }
})

test('Settings already below the minimum in a short window can grow but not shrink', () => {
  const s = setup({ width: 1440, height: 360 })
  try {
    const { dialog, mask } = s.addSettings()
    const before = edges(dialog)
    assert.ok(before.bottom - before.top < s.exports.constants.MIN_HEIGHT)
    pointer(s, mask, 700, before.bottom + 3)
    s.move({ x: 700, y: 100 })
    assert.deepEqual(edges(dialog), before)
    s.up()
  } finally {
    s.dispose()
  }
})

test('Settings keeps its size when reopened, centered again, until the plugin is disposed', () => {
  const s = setup()
  try {
    const { dialog, mask } = s.addSettings()
    pointer(s, mask, 1135, 400)
    s.move({ x: 1235, y: 400 })
    s.up()
    dialog.isConnected = false
    const { dialog: reopened } = s.addSettings()
    assert.deepEqual(edges(reopened), { left: 258, top: 60, right: 1182, bottom: 860 })
    s.dispose()
    assert.equal(s.document.styles.length, 0)
    assert.equal(s.document.listenerCount('pointermove'), 0)
  } finally {
    s.dispose()
  }
})

test('resizing only the width leaves the height to upstream', () => {
  const s = setup()
  try {
    const { mask } = s.addSettings()
    pointer(s, mask, 1135, 400)
    s.move({ x: 1235, y: 400 })
    s.up()
    assert.match(s.document.styles[0].textContent, /[{ ]width: 924px;/)
    assert.doesNotMatch(s.document.styles[0].textContent, /height:/)
  } finally {
    s.dispose()
  }
})

test('the scrollbar edge, controls, the rest of the mask, other dialogs and narrow windows do not resize', () => {
  const s = setup()
  try {
    const { dialog, mask } = s.addSettings()
    const options = new FakeElement({ parent: dialog, overflowY: 'auto', height: 700, scrollHeight: 2000 })
    const button = new FakeElement({ tagName: 'button', parent: dialog })
    assert.equal(pointer(s, options, 1130, 400).defaultPrevented, false)
    assert.equal(pointer(s, button, 1130, 858).defaultPrevented, false)
    assert.equal(pointer(s, mask, 1145, 400).defaultPrevented, false)
    assert.equal(pointer(s, mask, 1135, 400, { button: 2 }).defaultPrevented, false)

    // Shortcuts opened over Settings: its own mask covers the Settings edge.
    const shortcuts = s.addDialog({ attributes: { 'data-shortcut-modal': 'shortcuts' } })
    const otherMask = new FakeElement({ parent: new FakeElement() })
    assert.equal(pointer(s, otherMask, 1135, 400).defaultPrevented, false)
    assert.equal(pointer(s, new FakeElement({ parent: shortcuts }), 1135, 400).defaultPrevented, false)

    s.resize(767, 920)
    const { right, bottom } = edges(dialog)
    assert.equal(pointer(s, new FakeElement({ parent: dialog }), right - 2, bottom - 2).defaultPrevented, false)
    assert.equal(s.document.styles.length, 0)
  } finally {
    s.dispose()
  }
})

test('hovering a resize edge shows the matching cursor and restores the page cursor after', () => {
  const s = setup()
  try {
    const { dialog, mask } = s.addSettings()
    const root = s.document.documentElement.style
    root.cursor = 'wait'
    for (const [x, y, cursor] of [
      [1135, 400, 'ew-resize'], [305, 400, 'ew-resize'], [700, 57, 'ns-resize'], [700, 863, 'ns-resize'],
      [1135, 863, 'nwse-resize'], [305, 57, 'nwse-resize'], [1135, 57, 'nesw-resize'], [305, 863, 'nesw-resize'],
    ]) {
      s.hover(mask, { x, y })
      assert.equal(root.cursor, cursor, `${x},${y}`)
    }
    s.hover(mask, { x: 50, y: 50 })
    assert.equal(root.cursor, 'wait')
    // Moving within one header element switches between the corner and the grab band.
    const title = new FakeElement({ parent: dialog })
    s.hover(title, { x: 312, y: 64 })
    assert.equal(root.cursor, 'nwse-resize')
    assert.equal(dialog.style.cursor, 'nwse-resize')
    s.hover(title, { x: 400, y: 80 })
    assert.equal(root.cursor, 'wait')
    assert.equal(dialog.style.cursor, 'grab')
  } finally {
    s.dispose()
  }
})
