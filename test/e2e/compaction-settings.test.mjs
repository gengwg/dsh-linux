// Automatic-compaction settings through the real desktop UI and a fresh Host.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { COMPACTION_UI, fakeZenity, clickExpr, openWorkspace, readJsonl } from '../support/app-ui.mjs'
import { createHostClient } from '../../shell/src/host-client.js'

const settingsPath = (h) => join(h.home, '.config/dsh-linux/settings.json')
const input = (label) => `document.querySelector('input[aria-label=${JSON.stringify(label)}]')`
const saveButton = `[...document.querySelectorAll('button')].find((b) => b.innerText.includes(${JSON.stringify(COMPACTION_UI.save)}))`
const switchButton = `document.querySelector('[role=switch][aria-label="${COMPACTION_UI.automatic}"]')`
const isCompactionRequest = (request) => request.messages.some((message) => message.role === 'user' && JSON.stringify(message.content).includes('You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.'))

async function setInput(page, label, value) {
  const expression = `(() => {
    const el = ${input(label)}
    if (!el) return false
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(String(value))})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return el.value === ${JSON.stringify(String(value))}
  })()`
  assert.equal(await page.evaluate(expression), true, `${label} should accept ${value}`)
}

async function send(page, prompt, reply) {
  await page.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer before sending', timeoutMs: 90_000 })
  await page.typeInto('[contenteditable=true]', prompt)
  assert.ok(await page.evaluate(clickExpr(COMPACTION_UI.send)))
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(reply)})`, { what: reply })
}

async function waitForIdle(client, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if ((await client.listRunning()).length === 0) return
    if (Date.now() >= deadline) throw new Error(`session did not become idle within ${timeoutMs}ms`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

test('app: compaction settings save and drive a fresh Host', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(settingsPath(h), JSON.stringify({ setupDone: true }))
  const log = join(h.home, 'mock-requests.jsonl')
  const llm = await startMockLlm({ log, rules: [
    { when: 'CONTEXT CHECKPOINT COMPACTION', reply: { text: 'E2E-COMPACTION-SUMMARY' } },
    { when: 'first compaction settings message', reply: { text: 'E2E-FIRST-REPLY' } },
    { when: 'second compaction settings message', reply: { text: 'E2E-SECOND-REPLY' } },
  ] })
  const basePatch = mockProviderPatch(llm.url)
  const marker = '          - id: mock-model\n'
  assert.ok(basePatch.includes(marker), 'mock provider patch must contain the mock-model entry')
  h.patch = basePatch.replace(marker, `${marker}            contextWindow: 200000\n            maxTokens: 4096\n`)
  assert.ok(h.patch.includes('contextWindow: 200000') && h.patch.includes('maxTokens: 4096'), 'final mock patch must contain the pressure model settings')
  writeFileSync(join(h.dir, 'cordis.patch.yml'), h.patch)
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  // Run headless with file-backed credentials so no desktop keyring is needed.
  delete env.DISPLAY
  let app
  try {
    app = await launchApp({ env, command: appCommand })
    let page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.press(',', { code: 'Comma', keyCode: 188, modifiers: MODIFIERS.CTRL })
    await page.waitFor('document.body.innerText.includes("Automatic compaction")', { what: 'the compaction settings row' })
    await page.waitFor(`${saveButton}.disabled === false`, { what: 'the initial settings read to finish' })

    await setInput(page, 'Keep recent context', 90)
    await page.waitFor(`${saveButton}.disabled === true`, { what: 'invalid retention to disable Save' })
    assert.equal(JSON.parse(readFileSync(settingsPath(h), 'utf8')).compaction, undefined)

    await setInput(page, 'Trigger at context window', 2)
    await setInput(page, 'Headroom (tokens)', 32768)
    await setInput(page, 'Keep recent context', 1)
    await page.evaluate(`${switchButton}.click()`)
    await page.waitFor(`${switchButton}.getAttribute('aria-checked') === 'false'`, { what: 'automatic compaction off' })
    await page.waitFor(`${saveButton}.disabled === false`, { what: 'a valid policy to enable Save' })
    await page.evaluate(`${saveButton}.click()`)
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(COMPACTION_UI.saved)})`, { what: 'the saved restart instruction' })
    assert.deepEqual(JSON.parse(readFileSync(settingsPath(h), 'utf8')).compaction, {
      auto: false, thresholdRatio: 0.02, headroomTokens: 32768, retainRatio: 0.01,
    })

    await app.kill()
    // The first instance is already stopped; only the replacement needs cleanup.
    app = null
    app = await launchApp({ env, command: appCommand })
    page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    // The 200k window and 2% threshold put pressure at 4k tokens. This first
    // exchange exceeds it, so an enabled automatic listener would run before
    // the second request. With auto:false, only the manual command may compact.
    const pressurePrompt = `first compaction settings message\n${'x'.repeat(30000)}`
    await send(page, pressurePrompt, 'E2E-FIRST-REPLY')
    await send(page, 'second compaction settings message', 'E2E-SECOND-REPLY')
    const handle = JSON.parse(readFileSync(join(h.home, '.local/state/dsh-linux/host/lock/owner.json'), 'utf8'))
    const client = createHostClient(handle.url)
    await waitForIdle(client)
    const before = readJsonl(log)
    // The second reply proves its request reached the provider. Any automatic
    // pre-step compaction would have completed before that request, not later.
    assert.ok(before.some((request) => JSON.stringify(request.messages).includes('second compaction settings message')))
    assert.ok(before.some((request) => JSON.stringify(request.messages).length > 4000 * 4), 'pressure prompt must exceed the 4k-token estimate')
    assert.equal(before.filter(isCompactionRequest).length, 0)

    await page.typeInto('[contenteditable=true]', '/compact')
    assert.ok(await page.evaluate(clickExpr(COMPACTION_UI.send)))
    await page.waitFor(`/${COMPACTION_UI.compactedPrefix}\\d+ history items/.test(document.body.innerText)`, { what: 'manual compaction with the saved policy' })
    const compactionRequests = readJsonl(log).filter(isCompactionRequest)
    assert.equal(compactionRequests.length, 1)
    // The mock adapter maps maxTokens to max_completion_tokens without clamping.
    assert.equal(compactionRequests[0].max_completion_tokens, 32768)

    // Positive control: enabling auto and replacing the Host must trigger the
    // same pressure prompt without another manual /compact command.
    await page.press(',', { code: 'Comma', keyCode: 188, modifiers: MODIFIERS.CTRL })
    await setInput(page, 'Trigger at context window', 1)
    await setInput(page, 'Keep recent context', 0.5)
    await page.waitFor(`${switchButton}.getAttribute('aria-checked') === 'false'`, { what: 'the saved manual-only policy' })
    await page.evaluate(`${switchButton}.click()`)
    await page.waitFor(`${saveButton}.disabled === false`, { what: 'automatic compaction to enable Save' })
    await page.evaluate(`${saveButton}.click()`)
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(COMPACTION_UI.saved)})`, { what: 'automatic policy saved' })
    await app.kill()
    app = null
    app = await launchApp({ env, command: appCommand })
    page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer after automatic compaction starts', timeoutMs: 90_000 })
    await send(page, pressurePrompt, 'E2E-FIRST-REPLY')
    await send(page, 'second compaction settings message', 'E2E-SECOND-REPLY')
    const enabledHandle = JSON.parse(readFileSync(join(h.home, '.local/state/dsh-linux/host/lock/owner.json'), 'utf8'))
    await waitForIdle(createHostClient(enabledHandle.url))
    const enabledRequests = readJsonl(log).filter(isCompactionRequest)
    assert.ok(enabledRequests.length >= 2, 'automatic compaction must fire under the configured pressure')
  } finally {
    if (app) await app.kill()
    await llm.close()
    h.cleanup()
  }
})
