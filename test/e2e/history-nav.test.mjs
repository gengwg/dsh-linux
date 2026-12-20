// Back/forward history across sessions and global panels through the real desktop app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, openWorkspace, sendMessage } from '../support/app-ui.mjs'

const clickExact = (label) => `(() => { const b = [...document.querySelectorAll('button,[role=tab],[role=menuitem],[role=option]')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.innerText.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true })()`

test('app: history navigation goes back and forward across sessions and panels', { skip }, async () => {
  const llm = await startMockLlm({ rules: [
    { when: 'first history message', reply: { text: 'HISTORY-FIRST-REPLY' } },
    { when: 'second history message', reply: { text: 'HISTORY-SECOND-REPLY' } },
    { when: 'third history message', reply: { text: 'HISTORY-THIRD-REPLY' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  let page
  try {
    page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    const composer = `document.querySelector('[contenteditable=true]')`
    const visible = (marker) => `[...document.querySelectorAll('[data-conversation-content] [data-chat-flow]')].some((root) => root.getClientRects().length > 0 && root.innerText.includes(${JSON.stringify(marker)}))`
    const current = async (present, absent) => {
      await page.waitFor(`${visible(present)} && !${visible(absent)}`, { what: `${present} to be the current conversation`, timeoutMs: 10_000 })
    }
    const stays = async (present, absent, ms = 600) => {
      const deadline = Date.now() + ms
      while (Date.now() < deadline) {
        assert.equal(await page.evaluate(`(${visible(present)}) && !(${visible(absent)})`), true, `${present} must remain current`)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await current(present, absent)
    }
    const pressAlt = (key, keyCode) => page.press(key, { code: key, keyCode, modifiers: MODIFIERS.ALT })
    const panelOpen = `document.querySelector('[data-global-panel]') !== null`

    await sendMessage(page, 'first history message')
    await page.waitFor(visible('HISTORY-FIRST-REPLY'), { what: 'the first reply' })
    await page.evaluate(`${composer}.focus()`)
    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${visible('HISTORY-FIRST-REPLY')}`, { what: 'a second blank session' })
    await sendMessage(page, 'second history message')
    await page.waitFor(visible('HISTORY-SECOND-REPLY'), { what: 'the second reply' })

    // A dialog owns its keys: Alt+Left must not navigate behind Settings.
    await page.evaluate(`${composer}.focus()`)
    await page.press(',', { code: 'Comma', keyCode: 188, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`[...document.querySelectorAll('[role=dialog]')].some((d) => d.getClientRects().length && d.innerText.startsWith('Settings'))`, { what: 'Ctrl+, to open Settings' })
    await page.waitFor(`document.activeElement?.closest('[role=dialog]') !== null`, { what: 'focus inside Settings' })
    await pressAlt('ArrowLeft', 37)
    await stays('HISTORY-SECOND-REPLY', 'HISTORY-FIRST-REPLY', 500)
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await page.waitFor(`document.activeElement?.closest('[role=dialog]') === null`, { what: 'Settings to close' })

    // Alt+Left from the focused composer goes back; Alt+Right returns.
    await page.evaluate(`${composer}.focus()`)
    await pressAlt('ArrowLeft', 37)
    await current('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    await pressAlt('ArrowRight', 39)
    await current('HISTORY-SECOND-REPLY', 'HISTORY-FIRST-REPLY')

    // Backspace goes back only outside text fields; in the composer it edits.
    await page.evaluate('document.activeElement?.blur()')
    await page.press('Backspace', { code: 'Backspace', keyCode: 8 })
    await current('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    await page.evaluate(`${composer}.focus()`)
    await page.typeInto('[contenteditable=true]', 'j')
    await page.waitFor(`${composer}.innerText.trim() === 'j'`, { what: 'a sentinel draft' })
    await page.press('Backspace', { code: 'Backspace', keyCode: 8 })
    await page.waitFor(`${composer}.innerText.trim() === ''`, { what: 'Backspace to clear the draft' })
    await current('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')

    // Global panels join the same stack: session -> panel -> back -> forward.
    assert.ok(await page.evaluate(clickExact('Plugins')), 'the Plugins sidebar entry must be clickable')
    await page.waitFor(panelOpen, { what: 'the Plugins panel' })
    await pressAlt('ArrowLeft', 37)
    await page.waitFor(`!(${panelOpen})`, { what: 'Alt+Left to leave the Plugins panel' })
    await current('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')
    await pressAlt('ArrowRight', 39)
    await page.waitFor(panelOpen, { what: 'Alt+Right to return to the Plugins panel' })
    await pressAlt('ArrowLeft', 37)
    await page.waitFor(`!(${panelOpen})`, { what: 'Alt+Left to leave the panel again' })
    await current('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY')

    // At the oldest entry Alt+Left is a no-op; a new session truncates forward history.
    await page.evaluate(`${composer}.focus()`)
    await pressAlt('ArrowLeft', 37)
    await stays('HISTORY-FIRST-REPLY', 'HISTORY-SECOND-REPLY', 500)
    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${visible('HISTORY-FIRST-REPLY')}`, { what: 'a third blank session' })
    await sendMessage(page, 'third history message')
    await page.waitFor(visible('HISTORY-THIRD-REPLY'), { what: 'the third reply' })
    await pressAlt('ArrowRight', 39)
    await stays('HISTORY-THIRD-REPLY', 'HISTORY-FIRST-REPLY', 500)
    await pressAlt('ArrowLeft', 37)
    await current('HISTORY-FIRST-REPLY', 'HISTORY-THIRD-REPLY')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})
