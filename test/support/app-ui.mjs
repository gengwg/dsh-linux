// Driving the dsh web UI inside the app, shared by the app tests and the
// screenshot script.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// The native workspace chooser is Zenity on Linux; a stand-in answers with the test project.
export function fakeZenity(h) {
  mkdirSync(join(h.home, 'bin'), { recursive: true })
  writeFileSync(join(h.home, 'bin/zenity'), `#!/bin/sh\necho "${h.home}/proj"\n`)
  chmodSync(join(h.home, 'bin/zenity'), 0o755)
  return `${join(h.home, 'bin')}:${process.env.PATH}`
}

/**
 * Click a setup-window button that saves and closes the window. The page answers
 * before it clicks: the app can close the window ahead of a reply sent after.
 */
export async function submitSetup(setup, id) {
  const clicked = await setup.evaluate(`(() => { const b = document.getElementById(${JSON.stringify(id)}); if (!b || b.disabled) return false; setTimeout(() => b.click()); return true })()`)
  assert.ok(clicked, `the setup window has no enabled ${id} button`)
}

// exact mode compares aria-label or trimmed visible text directly and clicks
// only a visible match; exact false preserves legacy first-match substring
// behavior unless visibleOnly:true. click:false probes without side effects;
// report:true returns matches/visible counts plus clicked label.
export const clickExpr = (label, { exact = false, report = false, click = true, visibleOnly = false } = {}) => {
  const value = JSON.stringify(label)
  const match = exact
    ? `(b.getAttribute('aria-label') === ${value} || b.innerText.trim() === ${value})`
    : `((b.getAttribute('aria-label') || '') + ' ' + b.innerText).includes(${value})`
  const result = (ok, clicked) => {
    if (!report) return String(ok)
    const clickField = clicked === undefined ? '' : `, clicked: ${clicked}`
    return `({ ok: ${ok}, label: ${value}, matches: matched.length, visible: visible.length${clickField} })`
  }
  const miss = result(false)
  const hit = result(true, click ? `b.getAttribute('aria-label') || b.innerText.trim()` : undefined)
  const clickLine = click ? 'b.click()' : ''
  const candidate = exact || visibleOnly ? 'visible[0]' : 'matched[0]'
  return `(() => {
    const matched = [...document.querySelectorAll('button,[role=menuitem],[role=option]')].filter((b) => ${match})
    const visible = matched.filter((b) => b.getClientRects().length > 0)
    const b = ${candidate}
    if (!b) return ${miss}
    ${clickLine}
    return ${hit}
  })()`
}

// True once an enabled button with this label is present. While a turn runs the
// composer labels its action Queue message or Steer message, so callers wait
// for the idle Send message action before submitting again.
export const sendReadyExpr = (label = 'Send message') =>
  `[...document.querySelectorAll('button')].some((button) => !button.disabled && button.getClientRects().length > 0 && (button.getAttribute('aria-label') || button.innerText).includes(${JSON.stringify(label)}))`

// Whether the open conversation shows some text. After switching Sessions wait
// for the old text to go: the old composer is still there, so waiting for one
// passes at once.
export const conversationShows = (marker) => `[...document.querySelectorAll('[data-conversation-content] [data-chat-flow]')].some((root) => root.getClientRects().length > 0 && root.innerText.includes(${JSON.stringify(marker)}))`

// dsh's own strings for the steps below, in the languages the tests run in.
export const UI = {
  en: { notice: 'Preview Notice', continue: 'Continue', choose: 'Choose workspace', plugins: 'Plugins' },
  zh: { notice: '预览版说明', continue: '继续', choose: '选择工作区', plugins: '插件' },
}

export const COMPACTION_UI = {
  // English-only: compaction-settings.test.mjs pins LANG/LANGUAGE to en_US.
  automatic: 'Automatic compaction',
  trigger: 'Trigger at context window',
  headroom: 'Headroom (tokens)',
  retain: 'Keep recent context',
  save: 'Save changes',
  send: 'Send message',
  saved: 'Saved. Quit DSH with Stop tasks and quit',
  compactedPrefix: 'Compacted ',
}

export const PROMPT_SUGGESTION_UI = {
  anchor: '[data-dsh-linux-prompt-suggestion-anchor]',
  ghost: '[data-dsh-linux-prompt-suggestion="ghost"]',
  settingsSwitch: '[data-dsh-linux-prompt-suggestion="settings"] [role=switch]',
  saved: '[data-dsh-linux-prompt-suggestion="saved"]',
}

// dsh shows a one-time preview notice; it can appear before or after the
// workspace opens, and it sits over the composer until dismissed.
export async function dismissNotice(page, ui = UI.en) {
  for (let i = 0; i < 8; i++) {
    if (await page.evaluate(`document.body.innerText.includes(${JSON.stringify(ui.notice)})`)) await page.evaluate(clickExpr(ui.continue))
    await sleep(250)
  }
}

// After a relaunch dsh reopens the last workspace itself, and the chooser shows
// too briefly to rely on seeing it.
export async function openWorkspace(page, ui = UI.en) {
  const composer = '!!document.querySelector("[contenteditable=true]")'
  await page.waitFor(`${composer} || document.body.innerText.includes(${JSON.stringify(ui.choose)})`, { what: 'the dsh web UI', timeoutMs: 90_000 })
  await dismissNotice(page, ui)
  assert.ok(await page.evaluate(`${composer} || ${clickExpr(ui.choose)}`))
  await page.waitFor(composer, { what: 'the composer' })
  await dismissNotice(page, ui)
  await page.waitFor(`!document.body.innerText.includes(${JSON.stringify(ui.notice)})`, { what: 'the preview notice to close' })
}

export async function sendMessage(page, text) {
  const sendReady = `[...document.querySelectorAll('button')].some((button) => ((button.getAttribute('aria-label') || '') + ' ' + button.innerText).includes('Send message'))`
  await page.waitFor(sendReady, { what: 'the Send message button', timeoutMs: 15_000 })
  await page.typeInto('[contenteditable=true]', text)
  const sendEnabled = `[...document.querySelectorAll('button')].some((button) => !button.disabled && button.getAttribute('aria-disabled') !== 'true' && ((button.getAttribute('aria-label') || '') + ' ' + button.innerText).includes('Send message')) && document.querySelector('[contenteditable=true]')?.textContent?.includes(${JSON.stringify(text)})`
  await page.waitFor(sendEnabled, { what: 'the typed draft and enabled Send message button', timeoutMs: 15_000 })
  assert.ok(await page.evaluate(clickExpr('Send message')))
}

export function assertPortalRequest(request, url) {
  assert.equal(request.uri, url)
  assert.equal(request.parentWindow, '')
  assert.equal(request.signature, 'ssa{sv}')
  assert.match(request.options.handle_token, /^dsh_[a-f0-9]+$/)
}

export function readJsonl(path) {
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
}
