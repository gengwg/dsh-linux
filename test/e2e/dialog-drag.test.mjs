// Drag Settings and Shortcuts dialogs aside through the real desktop app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { BUNDLES, skip, appCommand, makeHome } from '../support/dsh-env.mjs'
import { fakeZenity, openWorkspace } from '../support/app-ui.mjs'

const WAIT_MS = 20_000
const LOCALE = { env: { LANG: 'en_US.UTF-8', LANGUAGE: 'en_US' } }
const SELECTORS = Object.freeze({
  settings: '[data-shortcut-modal="settings"]',
  shortcuts: '[data-shortcut-modal="shortcuts"]',
})

test('app: modal dialogs can be dragged by their header and stay inside the window', { skip }, async () => {
  let h
  let app
  try {
    h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
    h.markSetupDone()
    const env = { ...h.env(), ...LOCALE.env, PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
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
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
    })()`)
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
    await drag({ x: settings.left + 120, y: settings.top + 28 }, { x: settings.left + 240, y: settings.top + 28 })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.settings)}).getBoundingClientRect().left > ${settings.left + 100}`, { what: 'Settings to move right', timeoutMs: WAIT_MS })
    const movedSettings = await rectOf(SELECTORS.settings)
    assert.ok(Math.abs((movedSettings.left - settings.left) - 120) <= 2, `Settings moved horizontally by ${movedSettings.left - settings.left}px`)
    assert.ok(Math.abs(movedSettings.top - settings.top) <= 1, 'horizontal drag must not move the dialog vertically')
    await drag({ x: movedSettings.left + 120, y: movedSettings.top + 28 }, { x: movedSettings.left + 5000, y: movedSettings.top + 28 })
    await page.waitFor(`Math.abs(document.querySelector(${JSON.stringify(SELECTORS.settings)}).getBoundingClientRect().right - (window.innerWidth - 8)) <= 1`, { what: 'Settings to clamp at the right edge', timeoutMs: WAIT_MS })

    // Escape still closes; reopening starts centered again.
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.settings)}) === null`, { what: 'Settings to close', timeoutMs: WAIT_MS })
    await openSettings()
    const reopened = await rectOf(SELECTORS.settings)
    assert.ok(
      Math.abs(reopened.left - settings.left) <= 1 && Math.abs(reopened.top - settings.top) <= 1,
      `reopened Settings should be centered: ${JSON.stringify(reopened)} vs ${JSON.stringify(settings)}`,
    )
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.settings)}) === null`, { what: 'Settings to close', timeoutMs: WAIT_MS })

    // Shortcuts: the same header drag works on the headless Modal.
    await openShortcuts()
    const shortcuts = await rectOf(SELECTORS.shortcuts)
    assert.ok(shortcuts && shortcuts.width > 0, `Shortcuts dialog missing: ${JSON.stringify(shortcuts)}`)
    await drag({ x: shortcuts.left + 100, y: shortcuts.top + 20 }, { x: shortcuts.left + 220, y: shortcuts.top })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.shortcuts)}).getBoundingClientRect().left > ${shortcuts.left + 100}`, { what: 'Shortcuts to move right', timeoutMs: WAIT_MS })
    const movedShortcuts = await rectOf(SELECTORS.shortcuts)
    assert.ok(Math.abs((movedShortcuts.left - shortcuts.left) - 120) <= 2, `Shortcuts moved horizontally by ${movedShortcuts.left - shortcuts.left}px`)
    assert.ok(Math.abs((movedShortcuts.top - shortcuts.top) + 20) <= 2, `Shortcuts moved vertically by ${movedShortcuts.top - shortcuts.top}px`)
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await page.waitFor(`document.querySelector(${JSON.stringify(SELECTORS.shortcuts)}) === null`, { what: 'Shortcuts to close', timeoutMs: WAIT_MS })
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
