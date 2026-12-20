// Back/forward history across sessions and global panels through the real desktop app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KEYS, launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { UI, clickExpr, fakeZenity, openWorkspace, sendMessage } from '../support/app-ui.mjs'

const WAIT_MS = 10_000
// Pin one locale; env and the shared UI table are selected by the same id.
const LOCALE = { id: 'en', env: { LANG: 'en_US.UTF-8', LANGUAGE: 'en_US' } }
const SHADOW_WIDGET_ID = 'history-nav-shadow-widget'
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
      { when: 'first history message', reply: { text: 'HISTORY-FIRST-REPLY' } },
      { when: 'second history message', reply: { text: 'HISTORY-SECOND-REPLY' } },
      { when: 'third history message', reply: { text: 'HISTORY-THIRD-REPLY' } },
    ] })
    h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
    h.markSetupDone()
    const env = { ...h.env(), ...LOCALE.env, PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
    delete env.DISPLAY
    app = await launchApp({ env, command: appCommand })
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page, UI[LOCALE.id])
    // Selectors use stable data-* attributes from pinned dsh 0.3.0-rc.4;
    // history-nav/test/upstream.test.mjs guards that upstream still renders them.
    const composer = `document.querySelector(${SELECTOR_JSON.composer})`
    const focusComposer = () => page.evaluate(`${composer}.focus()`)
    const visible = (marker) => `[...document.querySelectorAll(${SELECTOR_JSON.flow})].some((root) => root.getClientRects().length > 0 && root.innerText.includes(${JSON.stringify(marker)}))`
    const expectCurrent = async (present, absent) => {
      await page.waitFor(`${visible(present)} && !${visible(absent)}`, { what: `${present} to be the current conversation`, timeoutMs: WAIT_MS })
    }
    const blankSession = async (what) => {
      await page.waitFor(`${composer} !== null && ${composer}.innerText.trim() === '' && !${visible('HISTORY-FIRST-REPLY')} && !${visible('HISTORY-SECOND-REPLY')} && !${visible('HISTORY-THIRD-REPLY')}`, { what, timeoutMs: WAIT_MS })
    }
    const pressKey = (key, modifiers = 0) => {
      const { key: name, code, keyCode } = KEYS[key]
      return page.press(name, { code, keyCode, modifiers })
    }
    const navigateAndExpect = async (key, present, absent, modifiers = MODIFIERS.ALT) => {
      await pressKey(key, modifiers)
      await expectCurrent(present, absent)
    }
    const pressIgnored = async (key, present, absent) => {
      let primaryError
      try {
        await page.evaluate(`(() => {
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
        const waitForState = async (expression, what) => {
          try {
            await page.waitFor(expression, { what, timeoutMs: WAIT_MS })
          } catch (error) {
            let state = null
            try { state = await page.evaluate('window.__historyNavKey ?? null') } catch {}
            if (!state) throw new Error(`history-nav: listener state missing while waiting for ${key}; page may have navigated`, { cause: error })
            throw error
          }
        }
        await pressKey(key, MODIFIERS.ALT)
        await waitForState('window.__historyNavKey.seen === true', `${key} to reach the window (not swallowed upstream)`)
        await waitForState('window.__historyNavKey.settled === true', `${key} to settle at the window (a handler may have stopped propagation)`)
        // The bubble listener runs after the plugin's bubble-phase handler and
        // records the final prevented state plus observable navigation state.
        assert.equal(await page.evaluate('window.__historyNavKey.prevented'), false, `${key} must not be consumed`)
        await expectCurrent(present, absent)
      } catch (error) {
        primaryError = error
      }
      try {
        const cleaned = await page.evaluate(`(() => {
          if (!window.__historyNavKey && !window.__historyNavKeySeen && !window.__historyNavKeySettle) return false
          if (window.__historyNavKeySeen) window.removeEventListener('keydown', window.__historyNavKeySeen, true)
          if (window.__historyNavKeySettle) window.removeEventListener('keydown', window.__historyNavKeySettle, false)
          delete window.__historyNavKeySeen
          delete window.__historyNavKeySettle
          delete window.__historyNavKey
          return true
        })()`)
        if (!cleaned) throw new Error('history-nav: listener state missing during cleanup; page may have navigated')
      } catch (cleanupError) {
        if (primaryError) {
          primaryError = new AggregateError([primaryError, cleanupError], 'history-nav: key check and listener cleanup both failed')
        } else {
          primaryError = new Error('history-nav: listener cleanup failed; later key checks would be unreliable', { cause: cleanupError })
        }
      }
      if (primaryError) throw primaryError
    }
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
    await page.waitFor(visible('HISTORY-FIRST-REPLY'), { what: 'the first reply', timeoutMs: WAIT_MS })
    await focusComposer()
    await pressKey('KeyN', MODIFIERS.CTRL)
    await blankSession('a second blank session')
    await sendMessage(page, 'second history message')
    await page.waitFor(visible('HISTORY-SECOND-REPLY'), { what: 'the second reply', timeoutMs: WAIT_MS })

    // A dialog owns its keys: Alt+Left must not navigate behind Settings.
    await focusComposer()
    await pressKey('Comma', MODIFIERS.CTRL)
    await page.waitFor(settingsOpen, { what: 'Ctrl+, to open Settings', timeoutMs: WAIT_MS })
    await page.waitFor(`document.activeElement?.closest(${SELECTOR_JSON.settings}) !== null`, { what: 'focus inside Settings', timeoutMs: WAIT_MS })
    await pressIgnored('ArrowLeft', 'HISTORY-SECOND-REPLY', 'HISTORY-FIRST-REPLY')
    await pressKey('Escape')
    await page.waitFor(`!(${settingsOpen})`, { what: 'Settings to close', timeoutMs: WAIT_MS })

    // Alt+Left from the focused composer goes back; Alt+Right returns.
    await focusComposer()
    await navigateAndExpect('ArrowLeft', 'HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    await navigateAndExpect('ArrowRight', 'HISTORY-SECOND-REPLY', 'HISTORY-FIRST-REPLY')

    // Backspace goes back only outside text fields; in the composer it edits.
    await page.evaluate('document.activeElement?.blur()')
    await page.waitFor(`document.activeElement?.closest(${SELECTOR_JSON.composer}) === null`, { what: 'the composer to lose focus', timeoutMs: WAIT_MS })
    await navigateAndExpect('Backspace', 'HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY', 0)
    await focusComposer()
    await page.typeInto(SELECTORS.composer, 'j')
    await page.waitFor(`${composer}.innerText.trim() === 'j'`, { what: 'a sentinel draft', timeoutMs: WAIT_MS })
    await pressKey('Backspace')
    await page.waitFor(`${composer}.innerText.trim() === ''`, { what: 'Backspace to clear the draft', timeoutMs: WAIT_MS })
    await expectCurrent('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')

    // Backspace inside a focused shadow-DOM widget yields to the widget.
    let shadowError
    try {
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
      await pressKey('Backspace')
      await expectCurrent('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    } catch (error) {
      shadowError = error
    }
    try {
      await page.evaluate(`(() => {
        const host = document.getElementById(${SHADOW_WIDGET_JSON})
        host?.shadowRoot?.activeElement?.blur?.()
        host?.remove()
      })()`)
    } catch (cleanupError) {
      if (shadowError) {
        shadowError = new AggregateError([shadowError, cleanupError], 'history-nav: shadow widget check and cleanup both failed')
      } else {
        shadowError = new Error('history-nav: shadow widget cleanup failed; later focus checks would be unreliable', { cause: cleanupError })
      }
    }
    if (shadowError) throw shadowError
    await focusComposer()

    // Global panels join the same stack: session -> panel -> back -> forward.
    await clickVisible(UI[LOCALE.id].plugins)
    await page.waitFor(panelOpen, { what: 'the Plugins panel', timeoutMs: WAIT_MS })
    await pressKey('ArrowLeft', MODIFIERS.ALT)
    await page.waitFor(`!(${panelOpen})`, { what: 'Alt+Left to leave the Plugins panel', timeoutMs: WAIT_MS })
    await expectCurrent('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    await pressKey('ArrowRight', MODIFIERS.ALT)
    await page.waitFor(panelOpen, { what: 'Alt+Right to return to the Plugins panel', timeoutMs: WAIT_MS })
    await pressKey('ArrowLeft', MODIFIERS.ALT)
    await page.waitFor(`!(${panelOpen})`, { what: 'Alt+Left to leave the panel again', timeoutMs: WAIT_MS })
    await expectCurrent('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')

    // At the oldest entry Alt+Left is a no-op; a new session truncates forward history.
    await focusComposer()
    await pressIgnored('ArrowLeft', 'HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    await pressKey('KeyN', MODIFIERS.CTRL)
    await blankSession('a third blank session')
    await sendMessage(page, 'third history message')
    await page.waitFor(visible('HISTORY-THIRD-REPLY'), { what: 'the third reply', timeoutMs: WAIT_MS })
    await pressIgnored('ArrowRight', 'HISTORY-THIRD-REPLY', 'HISTORY-FIRST-REPLY')
    await navigateAndExpect('ArrowLeft', 'HISTORY-FIRST-REPLY', 'HISTORY-THIRD-REPLY')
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
