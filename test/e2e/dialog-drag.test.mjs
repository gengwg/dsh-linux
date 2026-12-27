// Drag Settings and Shortcuts dialogs aside, and resize Settings, through the real desktop app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, openWorkspace } from '../support/app-ui.mjs'

const WAIT_MS = 20_000
const LOCALE = { env: { LANG: 'en_US.UTF-8', LANGUAGE: 'en_US' } }
function clientConstant(name) {
  const source = readFileSync(new URL('../../dialog-drag/client.js', import.meta.url), 'utf8')
  const match = new RegExp(`const ${name} = (\\d+)`).exec(source)
  if (!match) throw new Error(`dialog-drag constant ${name} not found`)
  return Number(match[1])
}
const HEADER_BAND = clientConstant('HEADER_HEIGHT')
const VIEWPORT_MARGIN = clientConstant('VIEWPORT_MARGIN')
const VERTICAL_DRAG = 20
const DRAG_DX = 120
const RESIZE_DX = 90
const SHRINK_DX = 40
const SHRINK_DY = 100
const PIXEL_TOLERANCE = 2
const SELECTORS = Object.freeze({
  settings: '[data-shortcut-modal="settings"]',
  shortcuts: '[data-shortcut-modal="shortcuts"]',
})

test('app: modal dialogs can be dragged by their header and stay inside the window', { skip }, async () => {
  let h
  let app
  try {
    // Configure a provider so the first-run sign-in modal does not cover the workspace.
    h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch('http://127.0.0.1:9/v1'), files: { 'proj/README.md': 'hello\n' } })
    h.markSetupDone()
    const env = { ...h.env(), ...LOCALE.env, PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
    // Under Xvfb, drop any desktop DISPLAY so the app runs on the headless X11 display.
    delete env.DISPLAY
    app = await launchApp({ env, command: appCommand })
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)

    const drag = async (from, to) => {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1,
      })
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: to.x, y: to.y, button: 'left', buttons: 1,
      })
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1,
      })
    }
    const rectOf = (selector) => page.evaluate(`(() => {
      const dialog = document.querySelector(${JSON.stringify(selector)})
      if (!dialog) return null
      const rect = dialog.getBoundingClientRect()
      return {
        left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom,
        innerWidth: window.innerWidth, innerHeight: window.innerHeight,
      }
    })()`)
    const headerPoint = {
      settings: () => page.evaluate(`(() => {
        const dialog = document.querySelector(${JSON.stringify(SELECTORS.settings)})
        const labelId = dialog?.getAttribute('aria-labelledby')
        const title = labelId ? document.getElementById(labelId) : null
        if (!title || title.closest('button, a, input, textarea, select')) return null
        const rect = title.getBoundingClientRect()
        return { x: rect.left + Math.min(rect.width / 2, 48), y: rect.top + rect.height / 2, text: title.innerText.trim() }
      })()`),
      shortcuts: () => page.evaluate(`(() => {
        const dialog = document.querySelector(${JSON.stringify(SELECTORS.shortcuts)})
        const header = dialog?.querySelector('header')
        const title = header?.querySelector('h2')
        if (!header || !title) return null
        const rect = header.getBoundingClientRect()
        return { x: rect.left + Math.min(rect.width / 2, 48), y: rect.top + rect.height / 2, text: title.innerText.trim() }
      })()`),
    }
    const openSettings = async () => {
      await page.evaluate(`document.querySelector('[contenteditable=true]').focus()`)
      await page.press(',', { code: 'Comma', keyCode: 188, modifiers: MODIFIERS.CTRL })
      await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.settings)}) !== null`, { what: 'Settings to open', timeoutMs: WAIT_MS })
      await page.waitFor(`document.activeElement?.closest(${JSON.stringify(SELECTORS.settings)}) !== null`, { what: 'focus inside Settings', timeoutMs: WAIT_MS })
    }
    const openShortcuts = async () => {
      await openSettings()
      await page.evaluate(`(() => {
        const general = [...document.querySelectorAll('[data-shortcut-modal="settings"] nav button')]
          .find((button) => button.innerText.trim() === 'General')
        general?.click()
      })()`)
      await page.waitFor(`!!document.querySelector('[data-shortcut-modal="settings"] button[aria-label="Edit shortcuts"]')`, { what: 'the Edit shortcuts button', timeoutMs: WAIT_MS })
      await page.evaluate(`document.querySelector('[data-shortcut-modal="settings"] button[aria-label="Edit shortcuts"]').click()`)
      await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.shortcuts)}) !== null`, { what: 'Shortcuts to open', timeoutMs: WAIT_MS })
    }

    // Settings: drag by its title row, then clamp against the right edge.
    await openSettings()
    const settings = await rectOf(SELECTORS.settings)
    assert.ok(settings && settings.width > 0, `Settings dialog missing: ${JSON.stringify(settings)}`)
    assert.ok(
      Math.abs(settings.left - (settings.innerWidth - settings.width) / 2) <= PIXEL_TOLERANCE
        && Math.abs(settings.top - (settings.innerHeight - settings.height) / 2) <= PIXEL_TOLERANCE,
      `initial Settings should be centered: ${JSON.stringify(settings)}`,
    )
    const settingsHeader = await headerPoint.settings()
    assert.ok(settingsHeader?.text && settingsHeader.y - settings.top <= HEADER_BAND, `Settings title row point outside drag band: ${JSON.stringify(settingsHeader)}`)
    await drag(settingsHeader, { x: settingsHeader.x + DRAG_DX, y: settingsHeader.y })
    await page.waitFor(`Math.abs(document.querySelector(${JSON.stringify(SELECTORS.settings)}).getBoundingClientRect().left - ${settings.left + DRAG_DX}) <= ${PIXEL_TOLERANCE}`, { what: 'Settings to move right', timeoutMs: WAIT_MS })
    const movedSettings = await rectOf(SELECTORS.settings)
    assert.ok(Math.abs((movedSettings.left - settings.left) - DRAG_DX) <= PIXEL_TOLERANCE, `Settings moved horizontally by ${movedSettings.left - settings.left}px`)
    assert.ok(Math.abs(movedSettings.top - settings.top) <= 1, 'horizontal drag must not move the dialog vertically')
    await drag({ x: settingsHeader.x + DRAG_DX, y: settingsHeader.y }, { x: settingsHeader.x + DRAG_DX + 5000, y: settingsHeader.y })
    await page.waitFor(`Math.abs(document.querySelector(${JSON.stringify(SELECTORS.settings)}).getBoundingClientRect().right - (window.innerWidth - ${VIEWPORT_MARGIN})) <= 1`, { what: 'Settings to clamp at the right edge', timeoutMs: WAIT_MS })

    // Escape still closes; reopening starts centered again.
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.settings)}) === null`, { what: 'Settings to close', timeoutMs: WAIT_MS })
    await openSettings()
    const reopened = await rectOf(SELECTORS.settings)
    assert.ok(
      Math.abs(reopened.left - settings.left) <= PIXEL_TOLERANCE && Math.abs(reopened.top - settings.top) <= PIXEL_TOLERANCE,
      `reopened Settings should be centered: ${JSON.stringify(reopened)} vs ${JSON.stringify(settings)}`,
    )
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.settings)}) === null`, { what: 'Settings to close', timeoutMs: WAIT_MS })

    // Resize Settings from just outside its right edge, over the mask: the left
    // edge stays put, the content widens, and the release does not close it.
    await openSettings()
    const contentWidth = async () => {
      const width = await page.evaluate(`document.querySelector(${JSON.stringify(SELECTORS.settings)})?.querySelector('nav')?.nextElementSibling?.getBoundingClientRect().width ?? null`)
      assert.notEqual(width, null, 'the Settings options column should follow its nav')
      return width
    }
    const before = await rectOf(SELECTORS.settings)
    const contentBefore = await contentWidth()
    const middle = before.top + before.height / 2
    // Pressing the grip without moving lands on the mask but must not close Settings.
    await drag({ x: before.right + 3, y: middle }, { x: before.right + 3, y: middle })
    assert.deepEqual(await rectOf(SELECTORS.settings), before)
    await drag({ x: before.right + 3, y: middle }, { x: before.right + 3 + RESIZE_DX, y: middle })
    await page.waitFor(`Math.abs(document.querySelector(${JSON.stringify(SELECTORS.settings)})?.getBoundingClientRect().width - ${before.width + RESIZE_DX}) <= 1`, { what: 'Settings to widen', timeoutMs: WAIT_MS })
    const wide = await rectOf(SELECTORS.settings)
    assert.ok(Math.abs(wide.left - before.left) <= 1, `left edge moved: ${before.left} to ${wide.left}`)
    assert.ok(Math.abs(await contentWidth() - contentBefore - RESIZE_DX) <= 1, 'the options column should take the extra width')

    // Shrink both ways from the bottom-right corner.
    await drag({ x: wide.right + 2, y: wide.bottom + 2 }, { x: wide.right + 2 - SHRINK_DX, y: wide.bottom + 2 - SHRINK_DY })
    await page.waitFor(`Math.abs(document.querySelector(${JSON.stringify(SELECTORS.settings)})?.getBoundingClientRect().height - ${wide.height - SHRINK_DY}) <= 1`, { what: 'Settings to get shorter', timeoutMs: WAIT_MS })
    const sized = await rectOf(SELECTORS.settings)
    assert.ok(Math.abs(sized.width - (wide.width - SHRINK_DX)) <= 1, `width after corner resize: ${sized.width}`)
    assert.ok(Math.abs(sized.left - wide.left) <= 1 && Math.abs(sized.top - wide.top) <= 1, 'the opposite corner should stay put')

    // A plain mask click still closes it, and reopening keeps the size, centered.
    const maskPoint = { x: sized.left / 2, y: middle }
    assert.ok(sized.left > 40, `no room for a mask click beside Settings: ${JSON.stringify(sized)}`)
    await drag(maskPoint, maskPoint)
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.settings)}) === null`, { what: 'a mask click to close Settings', timeoutMs: WAIT_MS })
    await openSettings()
    const kept = await rectOf(SELECTORS.settings)
    assert.ok(Math.abs(kept.width - sized.width) <= 1 && Math.abs(kept.height - sized.height) <= 1, `size not kept: ${JSON.stringify(kept)}`)
    assert.ok(Math.abs(kept.left - (kept.innerWidth - kept.width) / 2) <= PIXEL_TOLERANCE, 'reopened Settings should be centered')

    // Closing it with the pointer on the grip gives the page its cursor back.
    const rootCursor = 'document.documentElement.style.cursor'
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: kept.right + 3, y: kept.top + kept.height / 2 })
    await page.waitFor(`${rootCursor} === 'ew-resize'`, { what: 'the resize cursor', timeoutMs: WAIT_MS })
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.settings)}) === null`, { what: 'Settings to close', timeoutMs: WAIT_MS })
    await page.waitFor(`${rootCursor} === ''`, { what: 'the page cursor to return', timeoutMs: 5000 })

    // Shortcuts: the same header drag works on the headless Modal.
    await openShortcuts()
    const shortcuts = await rectOf(SELECTORS.shortcuts)
    assert.ok(shortcuts && shortcuts.width > 0, `Shortcuts dialog missing: ${JSON.stringify(shortcuts)}`)
    const shortcutsHeader = await headerPoint.shortcuts()
    assert.ok(shortcutsHeader?.text && shortcutsHeader.y - shortcuts.top <= HEADER_BAND, `Shortcuts header point outside drag band: ${JSON.stringify(shortcutsHeader)}`)
    await drag(shortcutsHeader, { x: shortcutsHeader.x + DRAG_DX, y: shortcutsHeader.y - VERTICAL_DRAG })
    await page.waitFor(`Math.abs(document.querySelector(${JSON.stringify(SELECTORS.shortcuts)}).getBoundingClientRect().left - ${shortcuts.left + DRAG_DX}) <= ${PIXEL_TOLERANCE}`, { what: 'Shortcuts to move right', timeoutMs: WAIT_MS })
    const movedShortcuts = await rectOf(SELECTORS.shortcuts)
    assert.ok(Math.abs((movedShortcuts.left - shortcuts.left) - DRAG_DX) <= PIXEL_TOLERANCE, `Shortcuts moved horizontally by ${movedShortcuts.left - shortcuts.left}px`)
    assert.ok(Math.abs((movedShortcuts.top - shortcuts.top) + VERTICAL_DRAG) <= PIXEL_TOLERANCE, `Shortcuts moved vertically by ${movedShortcuts.top - shortcuts.top}px`)
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.shortcuts)}) === null`, { what: 'Shortcuts to close', timeoutMs: WAIT_MS })
    await page.waitFor(`document.activeElement?.closest(${JSON.stringify(SELECTORS.settings)}) !== null`, { what: 'focus back in Settings', timeoutMs: WAIT_MS })
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.settings)}) === null`, { what: 'Settings to close', timeoutMs: WAIT_MS })
  } finally {
    try {
      await app?.kill()
    } finally {
      h?.cleanup()
    }
  }
})
