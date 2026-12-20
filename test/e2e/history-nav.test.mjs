// Back/forward history across sessions and global panels through the real desktop app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KEYS, launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { clickExpr, fakeZenity, openWorkspace, sendMessage } from '../support/app-ui.mjs'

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
    const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
    delete env.DISPLAY
    app = await launchApp({ env, command: appCommand })
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    // Stable upstream attributes from runtime @deepseek-ai client sources:
    // data-composer-input, data-chat-flow, data-global-panel, data-shortcut-modal.
    const composer = `document.querySelector('[data-composer-input]')`
    const visible = (marker) => `[...document.querySelectorAll('[data-conversation-content] [data-chat-flow]')].some((root) => root.getClientRects().length > 0 && root.innerText.includes(${JSON.stringify(marker)}))`
    const current = async (present, absent) => {
      await page.waitFor(`${visible(present)} && !${visible(absent)}`, { what: `${present} to be the current conversation`, timeoutMs: 10_000 })
    }
    const pressKey = (key, modifiers = 0) => {
      const { key: name, code, keyCode } = KEYS[key]
      return page.press(name, { code, keyCode, modifiers })
    }
    const navigateAndExpect = async (key, present, absent, modifiers = MODIFIERS.ALT) => {
      await pressKey(key, modifiers)
      await current(present, absent)
    }
    const pressIgnored = async (key, present, absent) => {
      await page.evaluate(`(() => {
        window.__historyNavKey = { seen: false, event: null }
        const listener = (event) => {
          if (event.key !== ${JSON.stringify(KEYS[key].key)}) return
          window.__historyNavKey = { seen: true, event }
        }
        window.__historyNavKeyListener = listener
        window.addEventListener('keydown', listener, true)
      })()`)
      try {
        await pressKey(key, MODIFIERS.ALT)
        await page.waitFor('window.__historyNavKey.seen === true', { what: `${key} to reach the window`, timeoutMs: 5_000 })
        // Inspect the stored event only after the CDP dispatch has completed,
        // so defaultPrevented includes handlers that ran after this capture
        // observer; a consumed key would show true here.
        assert.equal(await page.evaluate('window.__historyNavKey.event.defaultPrevented'), false, `${key} must not be consumed`)
        await current(present, absent)
      } finally {
        await page.evaluate(`(() => {
          if (window.__historyNavKeyListener) window.removeEventListener('keydown', window.__historyNavKeyListener, true)
          delete window.__historyNavKeyListener
          delete window.__historyNavKey
        })()`)
      }
    }
    const panelOpen = `document.querySelector('[data-global-panel]') !== null`

    await sendMessage(page, 'first history message')
    await page.waitFor(visible('HISTORY-FIRST-REPLY'), { what: 'the first reply' })
    await page.evaluate(`${composer}.focus()`)
    await pressKey('KeyN', MODIFIERS.CTRL)
    await page.waitFor(`!${visible('HISTORY-FIRST-REPLY')}`, { what: 'a second blank session' })
    await sendMessage(page, 'second history message')
    await page.waitFor(visible('HISTORY-SECOND-REPLY'), { what: 'the second reply' })

    // A dialog owns its keys: Alt+Left must not navigate behind Settings.
    await page.evaluate(`${composer}.focus()`)
    await pressKey('Comma', MODIFIERS.CTRL)
    await page.waitFor(`document.querySelector('[data-shortcut-modal="settings"]') !== null`, { what: 'Ctrl+, to open Settings' })
    await page.waitFor(`document.activeElement?.closest('[data-shortcut-modal="settings"]') !== null`, { what: 'focus inside Settings' })
    await pressIgnored('ArrowLeft', 'HISTORY-SECOND-REPLY', 'HISTORY-FIRST-REPLY')
    await pressKey('Escape')
    await page.waitFor(`document.querySelector('[data-shortcut-modal="settings"]') === null`, { what: 'Settings to close' })
    // DSH restores focus to the invoking sidebar control (marked by its
    // focusWithoutRing helper), not the composer; the composer is refocused below.
    await page.waitFor(`document.activeElement !== null && document.activeElement !== document.body && document.activeElement.hasAttribute('data-dsh-automatic-focus')`, { what: 'focus to be restored outside Settings after it closes' })

    // Alt+Left from the focused composer goes back; Alt+Right returns.
    await page.evaluate(`${composer}.focus()`)
    await navigateAndExpect('ArrowLeft', 'HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    await navigateAndExpect('ArrowRight', 'HISTORY-SECOND-REPLY', 'HISTORY-FIRST-REPLY')

    // Backspace goes back only outside text fields; in the composer it edits.
    await page.evaluate('document.activeElement?.blur()')
    await page.waitFor("document.activeElement?.closest('[data-composer-input]') === null", { what: 'the composer to lose focus' })
    await navigateAndExpect('Backspace', 'HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY', 0)
    await page.evaluate(`${composer}.focus()`)
    await page.typeInto('[data-composer-input]', 'j')
    await page.waitFor(`${composer}.innerText.trim() === 'j'`, { what: 'a sentinel draft' })
    await pressKey('Backspace')
    await page.waitFor(`${composer}.innerText.trim() === ''`, { what: 'Backspace to clear the draft' })
    await current('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')

    // Backspace inside a focused shadow-DOM widget yields to the widget.
    await page.evaluate(`(() => {
      const host = document.createElement('div')
      host.id = 'history-nav-shadow-widget'
      const root = host.attachShadow({ mode: 'open' })
      const button = document.createElement('button')
      button.textContent = 'shadow widget'
      root.appendChild(button)
      document.body.appendChild(host)
      button.focus()
    })()`)
    try {
      await pressKey('Backspace')
      await current('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    } finally {
      await page.evaluate(`document.getElementById('history-nav-shadow-widget')?.remove()`)
    }

    // Global panels join the same stack: session -> panel -> back -> forward.
    const pluginsClick = await page.evaluate(clickExpr('Plugins', { exact: true, report: true }))
    assert.ok(pluginsClick.ok, `exact click for the "Plugins" sidebar entry must succeed: ${JSON.stringify(pluginsClick)}`)
    await page.waitFor(panelOpen, { what: 'the Plugins panel' })
    await pressKey('ArrowLeft', MODIFIERS.ALT)
    await page.waitFor(`!(${panelOpen})`, { what: 'Alt+Left to leave the Plugins panel' })
    await current('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    await pressKey('ArrowRight', MODIFIERS.ALT)
    await page.waitFor(panelOpen, { what: 'Alt+Right to return to the Plugins panel' })
    await pressKey('ArrowLeft', MODIFIERS.ALT)
    await page.waitFor(`!(${panelOpen})`, { what: 'Alt+Left to leave the panel again' })
    await current('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')

    // At the oldest entry Alt+Left is a no-op; a new session truncates forward history.
    await page.evaluate(`${composer}.focus()`)
    await pressIgnored('ArrowLeft', 'HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    await pressKey('KeyN', MODIFIERS.CTRL)
    await page.waitFor(`!${visible('HISTORY-FIRST-REPLY')}`, { what: 'a third blank session' })
    await sendMessage(page, 'third history message')
    await page.waitFor(visible('HISTORY-THIRD-REPLY'), { what: 'the third reply' })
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
