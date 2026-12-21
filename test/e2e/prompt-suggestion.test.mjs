// Opt-in next-prompt suggestion through the real desktop UI and fresh Hosts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { PROMPT_SUGGESTION_UI, fakeZenity, openWorkspace, readJsonl, sendMessage } from '../support/app-ui.mjs'
import { PROMPT_SUGGESTION_LIMITS, PROMPT_SUGGESTION_MIN_INTERVAL_MS, PROMPT_SUGGESTION_SYSTEM_MARKER, systemInstruction, textOf } from '../../plugins/src/prompt-suggestion.js'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const NEXT_STEP_HINT = 'check the next step'
const SUGGESTION_STABILITY_WINDOW_MS = Math.max(4000, PROMPT_SUGGESTION_MIN_INTERVAL_MS * 2)
const settingsPath = (h) => join(h.home, '.config/dsh-linux/settings.json')
const ghostExpr = `document.querySelector(${JSON.stringify(PROMPT_SUGGESTION_UI.ghost)})?.textContent ?? ''`
const anchorStateExpr = (state) => `document.querySelector(${JSON.stringify(PROMPT_SUGGESTION_UI.anchor)})?.dataset.dshLinuxPromptSuggestionState === ${JSON.stringify(state)}`
const expectedSystemPrompt = (h) => systemInstruction(join(h.home, 'proj'), PROMPT_SUGGESTION_LIMITS.maxHintChars)

function prepareEnv(h, baseURL) {
  writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch(baseURL)}\n`)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  const env = { ...h.env(), LANG: 'en_US.UTF-8', LANGUAGE: 'en_US', PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  // Drop the inherited DISPLAY so the app uses its headless file-credential
  // path instead of the desktop session's display/keyring integration.
  delete env.DISPLAY
  return env
}

// Suggestion requests are the one-tool-less auxiliary call whose system message
// equals the builder's output for this workspace; title and main requests are
// matched by other rules.
const lastUserText = (request) => {
  const messages = request.messages ?? []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return textOf(messages[index])
  }
  return ''
}
const isSuggestionRequest = (request, expectedSystem) => !Array.isArray(request.tools)
  && request.max_completion_tokens === PROMPT_SUGGESTION_LIMITS.maxOutputTokens
  && (request.messages ?? []).some((message) => message.role === 'system'
    && textOf(message).includes(PROMPT_SUGGESTION_SYSTEM_MARKER)
    && textOf(message).includes(expectedSystem))
const submittedHint = (request, expectedSystem) => !isSuggestionRequest(request, expectedSystem)
  && lastUserText(request).includes(NEXT_STEP_HINT)

async function waitForRequests(path, predicate, timeoutMs = PROMPT_SUGGESTION_LIMITS.timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let lastSeen = 'no read'
  for (;;) {
    try {
      const requests = readJsonl(path)
      lastSeen = `${requests.length} requests`
      if (predicate(requests)) return requests
    } catch (error) {
      // A live mock may be halfway through appending a line; retry until complete.
      if (!(error instanceof SyntaxError)) throw error
      lastSeen = `partial read: ${error.message}`
    }
    if (Date.now() >= deadline) throw new Error(`request log did not reach its expected state within ${timeoutMs}ms (${lastSeen})`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function assertSuggestionCountStays(path, expectedSystem, expected) {
  // Poll for a fixed window long enough to cover two cooldown intervals so a
  // slow CI scheduler cannot hide a late duplicate.
  const deadline = Date.now() + SUGGESTION_STABILITY_WINDOW_MS
  for (;;) {
    try {
      const count = readJsonl(path).filter((request) => isSuggestionRequest(request, expectedSystem)).length
      if (count !== expected) assert.fail(`expected ${expected} suggestion requests, saw ${count}`)
    } catch (error) {
      // A live mock may be halfway through appending a line; retry until complete.
      if (!(error instanceof SyntaxError)) throw error
    }
    if (Date.now() >= deadline) return expected
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

test('app: prompt suggestions default off and save from General Settings', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(settingsPath(h), JSON.stringify({ setupDone: true }))
  const log = join(h.home, 'mock-requests.jsonl')
  const llm = await startMockLlm({ log, rules: [
    { when: 'first question', reply: { text: 'E2E-FIRST-REPLY', delayMs: 500 } },
  ] })
  const env = prepareEnv(h, llm.url)
  const expectedSystem = expectedSystemPrompt(h)
  assert.equal(isSuggestionRequest({
    max_completion_tokens: PROMPT_SUGGESTION_LIMITS.maxOutputTokens,
    messages: [{ role: 'system', content: expectedSystem }],
  }, expectedSystem), true, 'request predicate must positively identify a suggestion request')
  try {
    const app = await launchApp({ env, command: appCommand })
    try {
      const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
      await openWorkspace(page)
      await sendMessage(page, 'first question')
      await page.waitFor(anchorStateExpr('running'), { what: 'the suggestion engine to see the running turn' })
      await page.waitFor('document.body.innerText.includes("E2E-FIRST-REPLY")', { what: 'the first reply' })
      await page.waitFor(anchorStateExpr('disabled'), { what: 'the settled turn to be processed with suggestions disabled' })
      assert.equal(await page.evaluate(ghostExpr), '', 'a disabled prompt suggestion must not show a ghost')
      await assertSuggestionCountStays(log, expectedSystem, 0)
      assert.equal(readJsonl(log).filter((request) => isSuggestionRequest(request, expectedSystem)).length, 0, 'a disabled prompt suggestion must not call the model')

      await page.press(',', { code: 'Comma', keyCode: 188, modifiers: MODIFIERS.CTRL })
      const toggle = `document.querySelector(${JSON.stringify(PROMPT_SUGGESTION_UI.settingsSwitch)})`
      const toggleAttr = (name) => `${toggle}?.getAttribute(${JSON.stringify(name)})`
      await page.waitFor(`!!${toggle}`, { what: 'the prompt suggestion settings row' })
      await page.waitFor(`${toggle} && ${toggle}.getAttribute('aria-disabled') !== 'true' && ${toggle}.disabled !== true`, { what: 'the prompt suggestion settings read to finish' })
      assert.equal(await page.evaluate(toggleAttr('aria-checked')), 'false')
      await page.evaluate(`${toggle}.click()`)
      await page.waitFor(`!!document.querySelector(${JSON.stringify(PROMPT_SUGGESTION_UI.saved)})`, { what: 'the saved prompt suggestion setting' })
      assert.equal(JSON.parse(readFileSync(settingsPath(h), 'utf8')).promptSuggestion?.enabled, true)
    } finally {
      await app.kill()
    }
  } finally {
    await llm.close()
    h.cleanup()
  }
})

test('app: enabled prompt suggestion appears after a turn, Tab accepts it without sending', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(settingsPath(h), JSON.stringify({ setupDone: true, promptSuggestion: { enabled: true } }))
  const log = join(h.home, 'mock-requests.jsonl')
  const expectedSystem = expectedSystemPrompt(h)
  const llm = await startMockLlm({ log, rules: [
    { when: (_text, parsed) => isSuggestionRequest(parsed, expectedSystem), reply: { text: NEXT_STEP_HINT } },
    { when: (text, parsed) => !isSuggestionRequest(parsed, expectedSystem) && text.includes('first question'), reply: { text: 'E2E-FIRST-REPLY' } },
  ] })
  const env = prepareEnv(h, llm.url)
  try {
    const app = await launchApp({ env, command: appCommand })
    try {
      const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
      await openWorkspace(page)
      await sendMessage(page, 'first question')
      await page.waitFor('document.body.innerText.includes("E2E-FIRST-REPLY")', { what: 'the first reply' })
      await page.waitFor(`${ghostExpr}.includes(${JSON.stringify(NEXT_STEP_HINT)})`, { what: 'the gray next-prompt suggestion' })
      await page.waitFor(anchorStateExpr('shown'), { what: 'the suggestion state to settle as shown' })
      await waitForRequests(log, (requests) => requests.some((request) => isSuggestionRequest(request, expectedSystem)))
      await assertSuggestionCountStays(log, expectedSystem, 1)
      const requests = readJsonl(log)
      const suggestionRequests = requests.filter((request) => isSuggestionRequest(request, expectedSystem))
      assert.equal(suggestionRequests.length, 1, 'one suggestion request per settled turn')
      assert.equal(requests.some((request) => submittedHint(request, expectedSystem)), false, 'the suggestion must not be sent automatically')

      assert.equal(await page.evaluate(`document.querySelector('[contenteditable=true]')?.textContent?.trim()`), '')
      await page.evaluate(`document.querySelector('[contenteditable=true]').focus()`)
      await page.press('Tab', { code: 'Tab', keyCode: 9 })
      await page.waitFor(`document.querySelector('[contenteditable=true]')?.textContent?.includes(${JSON.stringify(NEXT_STEP_HINT)})`, { what: 'Tab to fill the draft' })
      await page.waitFor(anchorStateExpr('accepted'), { what: 'the accepted suggestion to settle' })
      await page.waitFor(`${ghostExpr} === ''`, { what: 'the ghost to close after accepting' })
      assert.ok((await page.evaluate(`document.querySelector('[contenteditable=true]')?.textContent ?? ''`)).includes(NEXT_STEP_HINT), 'the accepted suggestion must remain an editable draft')
      await assertSuggestionCountStays(log, expectedSystem, 1)
      assert.equal(readJsonl(log).some((request) => submittedHint(request, expectedSystem)), false, 'accepting must not submit the suggestion')
      assert.equal(readJsonl(log).filter((request) => isSuggestionRequest(request, expectedSystem)).length, 1, 'accepting must not request another suggestion')
    } finally {
      await app.kill()
    }
  } finally {
    await llm.close()
    h.cleanup()
  }
})
