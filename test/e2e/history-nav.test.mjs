// Back/forward history across sessions and global panels through the real desktop app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KEYS, launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { UI, clickExpr, fakeZenity, openWorkspace, sendMessage } from '../support/app-ui.mjs'

const WAIT_MS = 20_000
// Pin one locale; keeping id and env together prevents them desyncing, and the
// object can grow per-locale rows if this test is parametrized later.
const LOCALE = { id: 'en', env: { LANG: 'en_US.UTF-8', LANGUAGE: 'en_US' } }
const SHADOW_WIDGET_ID = 'history-nav-shadow-widget'
const REPLIES = Object.freeze({
  first: "HISTORY-FIRST-REPLY",
  second: "HISTORY-SECOND-REPLY",
  third: "HISTORY-THIRD-REPLY",
})
const SELECTORS = Object.freeze({
  composer: '[data-composer-input]',
  flow: '[data-conversation-content] [data-chat-flow]',
  settings: '[data-shortcut-modal="settings"]',
  panel: '[data-global-panel]',
})
const SELECTOR_JSON = Object.freeze(Object.fromEntries(
  Object.entries(SELECTORS).map(([name, selector]) => [name, JSON.stringify(selector)]),
))
const SHADOW_WIDGET_JSON = JSON.stringify(SHADOW_WIDGET_ID)

test('app: history navigation goes back and forward across sessions and panels', { skip }, async () => {
  let llm
  let h
  let app
  try {
    llm = await startMockLlm({ rules: [
      { when: 'first history message', reply: { text: REPLIES.first } },
      { when: 'second history message', reply: { text: REPLIES.second } },
      { when: 'third history message', reply: { text: REPLIES.third } },
    ] })
    h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
    h.markSetupDone()
    // Headless CDP run: drop DISPLAY and use file credentials so no system keyring is needed.
    const env = { ...h.env(), ...LOCALE.env, PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
    delete env.DISPLAY
    app = await launchApp({ env, command: appCommand })
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page, UI[LOCALE.id])
    // Selectors use stable data-* attributes from pinned dsh 0.3.0-rc.4;
    // history-nav/test/upstream.test.mjs, test 'the E2E data attributes are
    // still rendered by upstream', guards that upstream still renders all five.
    const composer = `document.querySelector(${SELECTOR_JSON.composer})`
    const focusComposer = () => page.evaluate(`${composer}.focus()`)
    const visible = (marker) => `[...document.querySelectorAll(${SELECTOR_JSON.flow})].some((root) => root.getClientRects().length > 0 && root.innerText.includes(${JSON.stringify(marker)}))`
    const expectCurrent = async (present, absent) => {
      await page.waitFor(`${visible(present)} && !${visible(absent)}`, { what: `${present} to be the current conversation`, timeoutMs: WAIT_MS })
    }
    const blankSession = async (what) => {
      await page.waitFor(`${composer} !== null && ${composer}.innerText.trim() === '' && !${visible(REPLIES.first)} && !${visible(REPLIES.second)} && !${visible(REPLIES.third)}`, { what, timeoutMs: WAIT_MS })
    }
    const pressKey = (key, modifiers = 0) => {
      const { key: name, code, keyCode } = KEYS[key]
      return page.press(name, { code, keyCode, modifiers })
    }
    const navigateAndExpect = async (key, present, absent, modifiers = MODIFIERS.ALT) => {
      await pressKey(key, modifiers)
      await expectCurrent(present, absent)
    }
    const withCleanup = async (run, cleanup, label) => {
      let primary
      try {
        await run()
      } catch (error) {
        primary = error
      }
      try {
        // Cleanup returning false means there was nothing left to clean.
        await cleanup()
      } catch (cleanupError) {
        const message = `history-nav: ${label} cleanup failed (${cleanupError.message}); later checks would be unreliable`
        primary = primary
          ? new AggregateError([primary, cleanupError], `history-nav: ${label} check and cleanup both failed`)
          : new Error(message, { cause: cleanupError })
      }
      if (primary) throw primary
    }
    const waitForKeyState = async (key, expression, what) => {
      try {
        await page.waitFor(expression, { what, timeoutMs: WAIT_MS })
        return null
      } catch (waitError) {
        let state = null
        let probeError = null
        try {
          state = await page.evaluate('window.__historyNavKey ?? null')
        } catch (probeFailure) {
          probeError = probeFailure
        }
        if (probeError) {
          return new AggregateError([waitError, probeError], `history-nav: waiting for ${key} failed and state probe also failed`)
        }
        if (!state) return new Error(`history-nav: listener state missing while waiting for ${key}; page may have navigated`, { cause: waitError })
        return waitError
      }
    }
    const pressIgnored = (key, present, absent, modifiers = MODIFIERS.ALT) => withCleanup(async () => {
      await page.evaluate(`(() => {
        if (window.__historyNavKeySeen) window.removeEventListener('keydown', window.__historyNavKeySeen, true)
        if (window.__historyNavKeySettle) window.removeEventListener('keydown', window.__historyNavKeySettle, false)
        window.__historyNavKey = { seen: false, settled: false, prevented: null }
        const expected = ${JSON.stringify(KEYS[key].key)}
        const seen = (event) => {
          if (event.key !== expected) return
          window.__historyNavKey.seen = true
        }
        // Registered after the plugin's window bubble listener; if a handler
        // stops propagation, settled never turns true and the wait below fails
        // instead of falsely reporting the key as not consumed.
        const settle = (event) => {
          if (event.key !== expected) return
          window.__historyNavKey = { seen: true, settled: true, prevented: event.defaultPrevented }
        }
        // Store references before adding listeners so partial setup cleanup
        // can always remove whatever was attached.
        window.__historyNavKeySeen = seen
        window.__historyNavKeySettle = settle
        window.addEventListener('keydown', seen, true)
        window.addEventListener('keydown', settle, false)
      })()`)
      await pressKey(key, modifiers)
      const seenError = await waitForKeyState(key, 'window.__historyNavKey.seen === true', `${key} to reach the window (not swallowed upstream)`)
      if (seenError) throw seenError
      const settleError = await waitForKeyState(key, 'window.__historyNavKey.settled === true', `${key} to settle at the window (a handler may have stopped propagation)`)
      if (settleError) throw settleError
      // The bubble listener runs after the plugin's bubble-phase handler and
      // records the final prevented state plus observable navigation state.
      assert.equal(await page.evaluate('window.__historyNavKey.prevented'), false, `${key} must not be consumed`)
      await expectCurrent(present, absent)
    }, async () => page.evaluate(`(() => {
      if (!window.__historyNavKey && !window.__historyNavKeySeen && !window.__historyNavKeySettle) return false
      if (window.__historyNavKeySeen) window.removeEventListener('keydown', window.__historyNavKeySeen, true)
      if (window.__historyNavKeySettle) window.removeEventListener('keydown', window.__historyNavKeySettle, false)
      delete window.__historyNavKeySeen
      delete window.__historyNavKeySettle
      delete window.__historyNavKey
      return true
    })()`), 'listener')
    const clickVisible = async (label) => {
      try {
        await page.waitFor(clickExpr(label, { exact: true, click: false }), { what: `the visible exact "${label}" sidebar entry`, timeoutMs: WAIT_MS })
      } catch (error) {
        try {
          const diagnostic = await page.evaluate(clickExpr(label, { exact: true, report: true, click: false }))
          error.message += ` (diagnostic: ${JSON.stringify(diagnostic)})`
        } catch (diagnosticError) {
          console.warn('history-nav: diagnostic collection failed', diagnosticError)
        }
        throw error
      }
      const clicked = await page.evaluate(clickExpr(label, { exact: true, report: true }))
      assert.ok(clicked.ok, `exact click for "${label}" must succeed: ${JSON.stringify(clicked)}`)
    }
    const panelOpen = `document.querySelector(${SELECTOR_JSON.panel}) !== null`
    const settingsOpen = `document.querySelector(${SELECTOR_JSON.settings}) !== null`

    await sendMessage(page, 'first history message')
    await page.waitFor(visible(REPLIES.first), { what: 'the first reply', timeoutMs: WAIT_MS })
    await focusComposer()
    await pressKey('KeyN', MODIFIERS.CTRL)
    await blankSession('a second blank session')
    await sendMessage(page, 'second history message')
    await page.waitFor(visible(REPLIES.second), { what: 'the second reply', timeoutMs: WAIT_MS })

    // A dialog owns its keys: Alt+Left must not navigate behind Settings.
    await focusComposer()
    await pressKey('Comma', MODIFIERS.CTRL)
    await page.waitFor(settingsOpen, { what: 'Ctrl+, to open Settings', timeoutMs: WAIT_MS })
    await page.waitFor(`document.activeElement?.closest(${SELECTOR_JSON.settings}) !== null`, { what: 'focus inside Settings', timeoutMs: WAIT_MS })
    await pressIgnored('ArrowLeft', REPLIES.second, REPLIES.first)
    await pressKey('Escape')
    await page.waitFor(`!(${settingsOpen})`, { what: 'Settings to close', timeoutMs: WAIT_MS })

    // Alt+Left from the focused composer goes back; Alt+Right returns.
    await focusComposer()
    await navigateAndExpect('ArrowLeft', REPLIES.first, REPLIES.second)
    await navigateAndExpect('ArrowRight', REPLIES.second, REPLIES.first)

    // Backspace goes back only outside text fields; in the composer it edits.
    await page.evaluate('document.activeElement?.blur()')
    await page.waitFor(`!document.activeElement?.closest(${SELECTOR_JSON.composer}) && (document.activeElement === document.body || document.activeElement === null)`, { what: 'focus to leave text fields', timeoutMs: WAIT_MS })
    await navigateAndExpect('Backspace', REPLIES.first, REPLIES.second, 0)
    await focusComposer()
    await page.typeInto(SELECTORS.composer, 'j')
    await page.waitFor(`${composer}.innerText.trim() === 'j'`, { what: 'a sentinel draft', timeoutMs: WAIT_MS })
    await pressKey('Backspace')
    await page.waitFor(`${composer}.innerText.trim() === ''`, { what: 'Backspace to clear the draft', timeoutMs: WAIT_MS })
    await expectCurrent(REPLIES.first, REPLIES.second)

    // Backspace inside a focused shadow-DOM widget yields to the widget.
    await withCleanup(async () => {
      await page.evaluate(`(() => {
        document.getElementById(${SHADOW_WIDGET_JSON})?.remove()
        const host = document.createElement('div')
        host.id = ${SHADOW_WIDGET_JSON}
        const root = host.attachShadow({ mode: 'open' })
        const button = document.createElement('button')
        button.textContent = 'shadow widget'
        root.appendChild(button)
        document.body.appendChild(host)
        button.focus()
      })()`)
      await page.waitFor(`document.getElementById(${SHADOW_WIDGET_JSON})?.shadowRoot?.activeElement?.textContent === 'shadow widget'`, { what: 'focus on the button inside the shadow widget', timeoutMs: WAIT_MS })
      await pressIgnored('Backspace', REPLIES.first, REPLIES.second, 0)
    }, async () => page.evaluate(`(() => {
      const host = document.getElementById(${SHADOW_WIDGET_JSON})
      host?.shadowRoot?.activeElement?.blur?.()
      host?.remove()
    })()`), 'shadow widget')
    await focusComposer()

    // Global panels join the same stack: session -> panel -> back -> forward.
    await clickVisible(UI[LOCALE.id].plugins)
    await page.waitFor(panelOpen, { what: 'the Plugins panel', timeoutMs: WAIT_MS })
    await pressKey('ArrowLeft', MODIFIERS.ALT)
    await page.waitFor(`!(${panelOpen})`, { what: 'Alt+Left to leave the Plugins panel', timeoutMs: WAIT_MS })
    await expectCurrent(REPLIES.first, REPLIES.second)
    await pressKey('ArrowRight', MODIFIERS.ALT)
    await page.waitFor(panelOpen, { what: 'Alt+Right to return to the Plugins panel', timeoutMs: WAIT_MS })
    await pressKey('ArrowLeft', MODIFIERS.ALT)
    await page.waitFor(`!(${panelOpen})`, { what: 'Alt+Left to leave the panel again', timeoutMs: WAIT_MS })
    await expectCurrent(REPLIES.first, REPLIES.second)

    // At the oldest entry Alt+Left is a no-op; a new session truncates forward history.
    await focusComposer()
    await pressIgnored('ArrowLeft', REPLIES.first, REPLIES.second)
    await pressKey('KeyN', MODIFIERS.CTRL)
    await blankSession('a third blank session')
    await sendMessage(page, 'third history message')
    await page.waitFor(visible(REPLIES.third), { what: 'the third reply', timeoutMs: WAIT_MS })
    await pressIgnored('ArrowRight', REPLIES.third, REPLIES.first)
    await navigateAndExpect('ArrowLeft', REPLIES.first, REPLIES.third)
  } finally {
    try {
      await app?.kill()
    } finally {
      try {
        await llm?.close()
      } finally {
        h?.cleanup()
      }
    }
  }
})
