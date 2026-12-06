// Driving the dsh web UI inside the app, shared by the app tests and the
// screenshot script.
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// The native workspace chooser is Zenity on Linux; a stand-in answers with the test project.
export function fakeZenity(h) {
  mkdirSync(join(h.home, 'bin'), { recursive: true })
  writeFileSync(join(h.home, 'bin/zenity'), `#!/bin/sh\necho "${h.home}/proj"\n`)
  chmodSync(join(h.home, 'bin/zenity'), 0o755)
  return `${join(h.home, 'bin')}:${process.env.PATH}`
}

export const clickExpr = (label) => `(() => { const b = [...document.querySelectorAll('button,[role=menuitem],[role=option]')].find((b) => ((b.getAttribute('aria-label') || '') + ' ' + b.innerText).includes(${JSON.stringify(label)})); if (!b) return false; b.click(); return true })()`

// dsh shows a one-time preview notice; it can appear before or after the
// workspace opens, and it sits over the composer until dismissed.
export async function dismissNotice(page) {
  for (let i = 0; i < 8; i++) {
    if (await page.evaluate('document.body.innerText.includes("Preview Notice")')) await page.evaluate(clickExpr('Continue'))
    await sleep(250)
  }
}

export async function openWorkspace(page) {
  await page.waitFor('document.body.innerText.includes("Choose workspace")', { what: 'the dsh web UI', timeoutMs: 90_000 })
  await dismissNotice(page)
  assert.ok(await page.evaluate(clickExpr('Choose workspace')))
  await page.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer' })
  await dismissNotice(page)
  await page.waitFor('!document.body.innerText.includes("Preview Notice")', { what: 'the preview notice to close' })
}
