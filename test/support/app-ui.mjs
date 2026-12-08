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

// dsh's own strings for the steps below, in the languages the tests run in.
export const UI = {
  en: { notice: 'Preview Notice', continue: 'Continue', choose: 'Choose workspace' },
  zh: { notice: '预览版说明', continue: '继续', choose: '选择工作区' },
}

// dsh shows a one-time preview notice; it can appear before or after the
// workspace opens, and it sits over the composer until dismissed.
export async function dismissNotice(page, ui = UI.en) {
  for (let i = 0; i < 8; i++) {
    if (await page.evaluate(`document.body.innerText.includes(${JSON.stringify(ui.notice)})`)) await page.evaluate(clickExpr(ui.continue))
    await sleep(250)
  }
}

export async function openWorkspace(page, ui = UI.en) {
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(ui.choose)})`, { what: 'the dsh web UI', timeoutMs: 90_000 })
  await dismissNotice(page, ui)
  assert.ok(await page.evaluate(clickExpr(ui.choose)))
  await page.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer' })
  await dismissNotice(page, ui)
  await page.waitFor(`!document.body.innerText.includes(${JSON.stringify(ui.notice)})`, { what: 'the preview notice to close' })
}

/** Resolve workspace IDs in the page through DSH's existing client-request RPC. */
export function workspaceIdsExpr(paths) {
  return `(async () => {
    const ids = {}
    for (const [name, path] of Object.entries(${JSON.stringify(paths)})) {
      const rpcId = 'workspace-id-' + name
      const response = await fetch('api/workspace/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId, method: 'workspace/create', payload: { args: { request: { path } } } }) })
      const body = await response.json()
      if (!body.result?.ok) throw new Error('workspace/create failed: ' + JSON.stringify(body.result?.error ?? body))
      ids[name] = body.result.value.workspace.workspaceId
    }
    return JSON.stringify(ids)
  })()`
}
