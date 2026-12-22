// Remembering an approval choice skips the same connector tool's next ask in
// the same Session, while the first call still waits for approval.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, makeHome, mockProviderPatch, approveImports } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace } from '../support/app-ui.mjs'

const fixture = resolve(import.meta.dirname, '../support/mcp-fixture.mjs')
const have = (binary) => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron')))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined

test('app: Remember my choice applies a connector approval to the rest of the session', { skip }, async (t) => {
  const llm = await startMockLlm({ rules: [
    { when: 'remember this connector write', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'first' } } },
    { when: (text) => text.includes('SENT'), reply: (_text, request) => {
      const results = (request.messages ?? []).filter((message) =>
        message.role === 'tool' && JSON.stringify(message.content ?? '').includes('SENT'))
      return results.length === 1
        ? { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'second' } }
        : { text: 'SESSION-ALLOW-DONE' }
    } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: {
    'proj/README.md': 'hello\n',
    '.claude.json': JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] } } }),
  } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({
    setupDone: true,
    mcpImports: await approveImports(h, ['fixture']),
  }))
  const fixtureLog = join(h.home, 'fixture.jsonl')
  const env = { ...h.env(), PATH: fakeZenity(h), FIXTURE_LOG: fixtureLog, DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  let app
  t.after(async () => { if (app !== undefined) await app.kill() })
  t.after(async () => { await llm.close() })
  t.after(() => { h.cleanup() })
  app = await launchApp({ env, command: appCommand })
  const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
  await openWorkspace(page)
  await page.typeInto('[contenteditable=true]', 'remember this connector write')
  assert.ok(await page.evaluate(clickExpr('Send message')))
  await page.waitFor('!!document.querySelector("[data-approval-key]")', { what: 'the approval card' })
  const card = await page.evaluate('document.body.innerText')
  assert.match(card, /Connector "fixture" wants to run send_message/)
  assert.ok(card.includes('Remember my choice'), 'the approval card offers a remember choice')
  assert.ok(card.includes('this session'), 'the card says the choice is scoped to the session')
  assert.ok(!existsSync(fixtureLog), 'nothing may reach the connector before approval')
  assert.ok(await page.evaluate(`(() => {
    const labels = [...document.querySelectorAll('label')].filter((el) => el.innerText.includes('Remember my choice'))
    if (labels.length !== 1) return false
    const box = labels[0].querySelector('input[type="checkbox"]')
    if (!box || box.checked) return false
    box.click()
    return true
  })()`), 'exactly one remember checkbox should be present')
  await page.waitFor(`(() => {
    const labels = [...document.querySelectorAll('label')].filter((el) => el.innerText.includes('Remember my choice'))
    return labels.length === 1 && labels[0].querySelector('input[type="checkbox"]')?.checked === true
  })()`, { what: 'the remember checkbox to be checked' })
  assert.ok(await page.evaluate(`(() => {
    window.__approvalCards = new WeakSet()
    window.__approvalCardCount = 0
    const record = () => {
      for (const card of document.querySelectorAll('[data-approval-key]')) {
        if (window.__approvalCards.has(card)) continue
        window.__approvalCards.add(card)
        window.__approvalCardCount += 1
      }
    }
    record()
    window.__approvalObserver = new MutationObserver(record)
    window.__approvalObserver.observe(document.body, { childList: true, subtree: true })
    return window.__approvalCardCount === 1
  })()`), 'one approval card should be open')
  assert.ok(await page.evaluate(clickExpr('Allow', { exact: true })))
  await page.waitFor('document.body.innerText.includes("SESSION-ALLOW-DONE")', { what: 'the final answer' })
  assert.equal(await page.evaluate(`(() => {
    window.__approvalObserver.disconnect()
    return window.__approvalCardCount
  })()`), 1, 'no second approval card should appear')
  const calls = readFileSync(fixtureLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(calls.map((call) => call.args.text), ['first', 'second'], 'the second call uses the remembered choice without another card')
})
