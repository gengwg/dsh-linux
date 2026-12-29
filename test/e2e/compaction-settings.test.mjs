// Automatic-compaction settings through the real desktop UI and a fresh Host.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { COMPACTION_UI, fakeZenity, clickExpr, openWorkspace, readJsonl } from '../support/app-ui.mjs'

const settingsPath = (h) => join(h.home, '.config/dsh-linux/settings.json')
const querySelector = (selector) => `document.querySelector(${JSON.stringify(selector)})`
const input = (label) => querySelector(`input[aria-label=${JSON.stringify(label)}]`)
const saveButton = `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.innerText).includes(${JSON.stringify(COMPACTION_UI.save)}))`
const switchButton = querySelector(`[role=switch][aria-label=${JSON.stringify(COMPACTION_UI.automatic)}]`)
const isCompactionRequest = (request) => request.messages.some((message) => message.role === 'user' && JSON.stringify(message.content).includes('You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.'))
const hasUserPrompt = (request, prompt) => Array.isArray(request.tools) && request.messages.some((message) => message.role === 'user' && JSON.stringify(message.content).includes(prompt))
const pressurePrompt = `first compaction settings message\n${'x'.repeat(30000)}`
// Fills the retained tail, so the summary can end at the answer before it.
const tailPrompt = `retained tail message\n${'y'.repeat(8000)}`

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

const sendReady = `[...document.querySelectorAll('button')].some((button) => !button.disabled && (button.getAttribute('aria-label') || button.innerText).includes(${JSON.stringify(COMPACTION_UI.send)}))`

async function send(page, prompt, reply) {
  await page.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer before sending', timeoutMs: 90_000 })
  await page.typeInto('[contenteditable=true]', prompt)
  // While a turn is running the composer labels its action Queue message or
  // Steer message; submit only once the idle Send message action is back.
  await page.waitFor(sendReady, { what: 'the idle Send message action' })
  assert.ok(await page.evaluate(clickExpr(COMPACTION_UI.send)))
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(reply)})`, { what: reply })
}

function readHostHandle(home) {
  const path = join(home, '.local/state/dsh-linux/host/lock/owner.json')
  if (!existsSync(path)) throw new Error(`Host lock file missing: ${path}`)
  return JSON.parse(readFileSync(path, 'utf8'))
}

async function waitForRequests(path, predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const requests = readJsonl(path)
    if (predicate(requests)) return requests
    if (Date.now() >= deadline) throw new Error(`request log did not reach its expected state within ${timeoutMs}ms`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function prepareAppEnv(h, baseURL) {
  const basePatch = mockProviderPatch(baseURL)
  const marker = '          - id: mock-model\n'
  assert.ok(basePatch.includes(marker), 'mock provider patch must contain the mock-model entry')
  h.patch = basePatch.replace(marker, `${marker}            contextWindow: 200000\n            maxTokens: 4096\n`)
  assert.ok(h.patch.includes('contextWindow: 200000') && h.patch.includes('maxTokens: 4096'), 'final mock patch must contain the pressure model settings')
  writeFileSync(join(h.dir, 'cordis.patch.yml'), h.patch)
  const env = {
    ...h.env(), LANG: 'en_US.UTF-8', LANGUAGE: 'en_US',
    PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file',
  }
  // Run headless with file-backed credentials so no desktop keyring is needed.
  delete env.DISPLAY
  return env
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
  const env = prepareAppEnv(h, llm.url)
  try {
    let firstOwner
    const firstApp = await launchApp({ env, command: appCommand })
    try {
      const page = await firstApp.attach((url) => url.startsWith('http://127.0.0.1'))
      await openWorkspace(page)
      await page.press(',', { code: 'Comma', keyCode: 188, modifiers: MODIFIERS.CTRL })
      await page.waitFor(`!!${switchButton}`, { what: 'the compaction settings row' })
      await page.waitFor(`${saveButton}.disabled === false`, { what: 'the initial settings read to finish' })

      await setInput(page, COMPACTION_UI.retain, 90)
      await page.waitFor(`${saveButton}.disabled === true`, { what: 'invalid retention to disable Save' })
      assert.equal(JSON.parse(readFileSync(settingsPath(h), 'utf8')).compaction, undefined)

      await setInput(page, COMPACTION_UI.trigger, 2)
      await setInput(page, COMPACTION_UI.headroom, 32768)
      await setInput(page, COMPACTION_UI.retain, 1)
      await page.evaluate(`${switchButton}.click()`)
      await page.waitFor(`${switchButton}.getAttribute('aria-checked') === 'false'`, { what: 'automatic compaction off' })
      await page.waitFor(`${saveButton}.disabled === false`, { what: 'a valid policy to enable Save' })
      await page.evaluate(`${saveButton}.click()`)
      await page.waitFor(`[...document.querySelectorAll('[role=status]')].some((element) => element.innerText.includes(${JSON.stringify(COMPACTION_UI.saved)}))`, { what: 'the saved restart instruction' })
      const compaction = JSON.parse(readFileSync(settingsPath(h), 'utf8')).compaction
      assert.equal(compaction.auto, false)
      assert.equal(compaction.headroomTokens, 32768)
      assert.ok(Number.isFinite(compaction.thresholdRatio) && Math.abs(compaction.thresholdRatio - 0.02) <= Number.EPSILON)
      assert.ok(Number.isFinite(compaction.retainRatio) && Math.abs(compaction.retainRatio - 0.01) <= Number.EPSILON)
      firstOwner = await readHostHandle(h.home)
    } finally {
      await firstApp.kill()
    }

    const secondApp = await launchApp({ env, command: appCommand })
    try {
      const page = await secondApp.attach((url) => url.startsWith('http://127.0.0.1'))
      await openWorkspace(page)
      // The 200k window and 2% threshold put pressure at 4k tokens. This first
      // exchange exceeds it, so an enabled automatic listener would run before
      // the second request. With auto:false, only the manual command may compact.
      // Matches the Host's chars/4 estimator in dsh-token-meter/token-meter.ts.
      assert.ok(pressurePrompt.length > 4000 * 4, 'the pressure prompt must exceed the 4k-token estimate')
      await send(page, pressurePrompt, 'E2E-FIRST-REPLY')
      await send(page, 'second compaction settings message', 'E2E-SECOND-REPLY')
      const secondOwner = await readHostHandle(h.home)
      assert.notEqual(secondOwner.supervisor.pid, firstOwner.supervisor.pid, 'second launch must start a fresh Host')
      assert.doesNotThrow(() => process.kill(secondOwner.supervisor.pid, 0), 'second Host owner must be alive')
      const secondPrompt = 'second compaction settings message'
      const before = await waitForRequests(log, (requests) => requests.some((request) => hasUserPrompt(request, secondPrompt)))
      const secondIndex = before.findIndex((request) => hasUserPrompt(request, secondPrompt))
      const first = before.find((request) => hasUserPrompt(request, 'first compaction settings message'))
      assert.ok(first && JSON.stringify(first.messages).includes('x'.repeat(4000)), 'the pressure prompt must reach the provider')
      // The second reply proves its request reached the provider. Any automatic
      // pre-step compaction would have completed before that request, not later.
      assert.ok(secondIndex >= 0, 'the second settings request must be logged')
      // The separate auto:true test below proves this pressure path is sensitive.
      assert.equal(before.slice(0, secondIndex).filter(isCompactionRequest).length, 0, 'auto:false must not compact before the second user request')

      await page.typeInto('[contenteditable=true]', '/compact')
      assert.ok(await page.evaluate(clickExpr(COMPACTION_UI.send)))
      await page.waitFor(`/${COMPACTION_UI.compactedPrefix}\\d+ history items/.test(document.body.innerText)`, { what: 'manual compaction with the saved policy' })
      const compactionRequests = readJsonl(log).filter(isCompactionRequest)
      assert.equal(compactionRequests.length, 1)
      // The mock adapter maps maxTokens to max_completion_tokens without clamping.
      assert.equal(compactionRequests[0].max_completion_tokens, 32768)
    } finally {
      await secondApp.kill()
    }
  } finally {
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
    { when: 'retained tail message', reply: { text: 'E2E-TAIL-REPLY' } },
    { when: 'second automatic-compaction message', reply: { text: 'E2E-SECOND-REPLY' } },
  ] })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(settingsPath(h), JSON.stringify({ setupDone: true, compaction: { auto: true, thresholdRatio: 0.01, headroomTokens: 32768, retainRatio: 0.005 } }))
  const env = prepareAppEnv(h, llm.url)
  try {
    const app = await launchApp({ env, command: appCommand })
    try {
      const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
      await openWorkspace(page)
      await send(page, pressurePrompt, 'E2E-FIRST-REPLY')
      await send(page, tailPrompt, 'E2E-TAIL-REPLY')
      await send(page, 'second automatic-compaction message', 'E2E-SECOND-REPLY')
      assert.ok((await readHostHandle(h.home)).supervisor.pid, 'Host lock must record an owner')
      const all = await waitForRequests(log, (requests) => requests.some(isCompactionRequest))
      const requests = all.filter(isCompactionRequest)
      assert.ok(requests.length >= 1, 'at least one automatic compaction request must be logged')
      assert.equal(all.some((request) => request.messages.some((message) => message.role === 'user' && message.content === '/compact')), false, 'the automatic test must not issue /compact')
      const compactionIndex = all.findIndex(isCompactionRequest)
      const secondIndex = all.findIndex((request) => JSON.stringify(request.messages).includes('second automatic-compaction message'))
      assert.ok(compactionIndex >= 0 && secondIndex > compactionIndex, 'automatic compaction must precede the second user request')
    } finally {
      await app.kill()
    }
  } finally {
    await llm.close()
    h.cleanup()
  }
})
