import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, openWorkspace, sendMessage } from '../support/app-ui.mjs'

const AUTO_RESUME = '@deepseek-ai/dsh-session-auto-resume'
// Long enough for the reports to outlast the window's start.
const CLOSE_AFTER_MS = 30_000

async function until(done, what, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs
  for (;;) {
    let last
    try { if (done()) return } catch (error) { last = error } // read in the middle of a write
    if (Date.now() >= end) throw new Error(`timed out waiting for ${what}`, { cause: last })
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

test('app: without Session auto-resume the row starts without a warning', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  h.markSetupDone()
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    await openWorkspace(await app.attach((url) => url.startsWith('http://127.0.0.1')))
    const log = readFileSync(join(h.home, '.local/state/dsh-linux/dsh.log'), 'utf8')
    assert.match(log, /starting supervised dsh/)
    assert.doesNotMatch(log, /resume-report-close/)
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: clean restart reports close by themselves and a failed one stays', { skip }, async () => {
  let started = false
  let interrupted = false
  const llm = await startMockLlm({ rules: [
    { when: () => interrupted, reply: { text: 'RESUMED-DONE' } },
    { when: 'start the long task', reply: () => { started = true; return { until: () => false } } },
  ] })
  // The first run stops before it settles, which upstream answers by asking; resume instead.
  const h = makeHome({ bundles: [...BUNDLES, AUTO_RESUME], files: { 'proj/README.md': 'hello\n' }, patch: `${mockProviderPatch(llm.url)}
- id: session-auto-resume
  config:
    unsettledPolicy: resume
- id: dsh-linux-resume-report-close
  config:
    closeAfterMs: ${CLOSE_AFTER_MS}
` })
  h.markSetupDone()
  const store = join(h.dshHome, 'storages/session_auto_resume.json')
  const tables = () => JSON.parse(readFileSync(store, 'utf8')).tables
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  let app = await launchApp({ env, command: appCommand })
  try {
    let page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await sendMessage(page, 'start the long task')
    await until(() => started && Object.keys(tables().running).length === 1, 'the running session to be marked')
    const [sessionId] = Object.keys(tables().running)
    await app.kill()

    interrupted = true
    const state = JSON.parse(readFileSync(store, 'utf8'))
    state.tables.runs = {
      'old-clean': { startedAt: 1_790_000_000_000, items: [{ sessionId: 'session-old-a', title: 'OLD-CLEAN', status: 'resumed' }] },
      'old-failed': { startedAt: 1_790_000_100_000, items: [{ sessionId: 'session-old-b', title: 'OLD-FAILED', status: 'failed', error: 'disk full' }] },
    }
    writeFileSync(store, JSON.stringify(state))
    app = await launchApp({ env, command: appCommand })
    page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await page.waitFor(`['OLD-CLEAN', 'OLD-FAILED', 'Continued 1 session'].every((text) => document.body.innerText.includes(text))`, { what: 'every report on the card' })
    await until(() => Object.values(tables().runs).some((run) => run.items.some((item) => item.sessionId === sessionId && item.status === 'resumed')), 'the interrupted session to resume')
    await page.waitFor(`!document.body.innerText.includes('OLD-CLEAN') && !document.body.innerText.includes('Continued 1 session')`, { what: 'the clean reports to close', timeoutMs: CLOSE_AFTER_MS + 30_000 })
    assert.match(await page.evaluate('document.body.innerText'), /OLD-FAILED/)
    // Gone from storage too, so a restart cannot bring them back.
    await until(() => Object.keys(tables().runs).join() === 'old-failed', 'the closed reports to leave storage')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})
