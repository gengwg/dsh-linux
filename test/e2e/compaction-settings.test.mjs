// Automatic-compaction settings through the real desktop UI and a fresh Host.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { COMPACTION_UI, fakeZenity, clickExpr, openWorkspace, readJsonl } from '../support/app-ui.mjs'
import { createHostClient } from '../../shell/src/host-client.js'

const settingsPath = (h) => join(h.home, '.config/dsh-linux/settings.json')
const input = (label) => `document.querySelector('input[aria-label=${JSON.stringify(label)}]')`
const saveButton = `[...document.querySelectorAll('button')].find((b) => b.innerText.includes(${JSON.stringify(COMPACTION_UI.save)}))`
const switchButton = `document.querySelector('[role=switch][aria-label=${JSON.stringify(COMPACTION_UI.automatic)}]')`
const isCompactionRequest = (request) => request.messages.some((message) => message.role === 'user' && JSON.stringify(message.content).includes('You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.'))
const pressurePrompt = `first compaction settings message\n${'x'.repeat(30000)}`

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

async function waitForLogSettle(path, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  let previous = readFileSync(path, 'utf8')
  let stableSince = Date.now()
  for (;;) {
    const current = readFileSync(path, 'utf8')
    if (current !== previous) { previous = current; stableSince = Date.now() }
    else if (Date.now() - stableSince >= 1000) return
    if (Date.now() >= deadline) throw new Error(`mock request log did not settle within ${timeoutMs}ms`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function readHostHandle(home) {
  const path = join(home, '.local/state/dsh-linux/host/lock/owner.json')
  for (let i = 0; i < 100 && !existsSync(path); i++) await new Promise((resolve) => setTimeout(resolve, 100))
  if (!existsSync(path)) throw new Error(`Host lock file missing: ${path}`)
  return JSON.parse(readFileSync(path, 'utf8'))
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
    await send(page, pressurePrompt, 'E2E-FIRST-REPLY')
    await send(page, 'second compaction settings message', 'E2E-SECOND-REPLY')
    const handle = await readHostHandle(h.home)
    const client = createHostClient(handle.url)
    await waitForIdle(client)
    await waitForLogSettle(log)
    const before = readJsonl(log)
    // The second reply proves its request reached the provider. Any automatic
    // pre-step compaction would have completed before that request, not later.
    assert.ok(before.some((request) => JSON.stringify(request.messages).includes('second compaction settings message')))
    // The separate auto:true test below proves this pressure path is sensitive.
    assert.equal(before.filter(isCompactionRequest).length, 0)

    await page.typeInto('[contenteditable=true]', '/compact')
    assert.ok(await page.evaluate(clickExpr(COMPACTION_UI.send)))
    await page.waitFor(`/${COMPACTION_UI.compactedPrefix}\\d+ history items/.test(document.body.innerText)`, { what: 'manual compaction with the saved policy' })
    const compactionRequests = readJsonl(log).filter(isCompactionRequest)
    assert.equal(compactionRequests.length, 1)
    // The mock adapter maps maxTokens to max_completion_tokens without clamping.
    assert.equal(compactionRequests[0].max_completion_tokens, 32768)

  } finally {
    if (app) await app.kill()
    await llm.close()
    h.cleanup()
  }
})

test('app: automatic compaction fires under configured pressure', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  const log = join(h.home, 'mock-requests.jsonl')
  const llm = await startMockLlm({ log, rules: [
    { when: 'CONTEXT CHECKPOINT COMPACTION', reply: { text: 'E2E-COMPACTION-SUMMARY' } },
    { when: 'first compaction settings message', reply: { text: 'E2E-FIRST-REPLY' } },
    { when: 'second automatic-compaction message', reply: { text: 'E2E-SECOND-REPLY' } },
  ] })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(settingsPath(h), JSON.stringify({ setupDone: true, compaction: { auto: true, thresholdRatio: 0.01, headroomTokens: 32768, retainRatio: 0.005 } }))
  const basePatch = mockProviderPatch(llm.url)
  const marker = '          - id: mock-model\n'
  assert.ok(basePatch.includes(marker), 'mock provider patch must contain the mock-model entry')
  h.patch = basePatch.replace(marker, `${marker}            contextWindow: 200000\n            maxTokens: 4096\n`)
  writeFileSync(join(h.dir, 'cordis.patch.yml'), h.patch)
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  let app
  try {
    app = await launchApp({ env, command: appCommand })
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await send(page, pressurePrompt, 'E2E-FIRST-REPLY')
    await send(page, 'second automatic-compaction message', 'E2E-SECOND-REPLY')
    const handle = await readHostHandle(h.home)
    await waitForIdle(createHostClient(handle.url))
    await waitForLogSettle(log)
    const all = readJsonl(log)
    const requests = all.filter(isCompactionRequest)
    assert.ok(requests.length >= 1, 'at least one automatic compaction request must be logged')
    assert.equal(all.some((request) => request.messages.some((message) => message.role === 'user' && message.content === '/compact')), false, 'the automatic test must not issue /compact')
    const compactionIndex = all.findIndex(isCompactionRequest)
    const secondIndex = all.findIndex((request) => JSON.stringify(request.messages).includes('second automatic-compaction message'))
    assert.ok(compactionIndex >= 0 && secondIndex > compactionIndex, 'automatic compaction must precede the second user request')
  } finally {
    if (app) await app.kill()
    await llm.close()
    h.cleanup()
  }
})
