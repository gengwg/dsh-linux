// End-to-end proof for the optional upstream browser-use provider. Real dsh
// with our bundle mounts the Playwright MCP provider only when settings.json
// enables browserUse, launches an isolated Chromium per Session, passes read
// tools to the model, denies JavaScript before the browser sees it, and holds
// navigation for approval.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, runDsh, mockProviderPatch, vendorEngram, runtimeDir } from '../support/dsh-env.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-linux-bundle', '@deepseek-ai/dsh-experimental-forge-bundle']
const BROWSER_JS_REASON = 'Playwright browser JavaScript is disabled by dsh-linux policy'
const readLog = (path) => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [])
const requireRuntime = createRequire(join(runtimeDir, 'package.json'))
const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(process.env.HOME ?? '', '.cache/ms-playwright')
// The probe and the spawned dsh must resolve the same Chromium.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsersPath
const playwrightProbe = (() => {
  try {
    const { chromium } = requireRuntime('playwright-core')
    const executable = chromium.executablePath()
    return { ok: existsSync(executable), reason: `Playwright Chromium not found at ${executable}` }
  } catch (error) {
    return { ok: false, reason: `Playwright probe failed: ${error?.message ?? error}` }
  }
})()
const playwrightAvailable = playwrightProbe.ok

async function browserScenario({ settings, rules, prompt }) {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/.git/HEAD': 'ref: refs/heads/main\n' } })
  const log = join(h.home, 'llm.jsonl')
  const llm = await startMockLlm({ log, rules })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), mockProviderPatch(llm.url))
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, ...settings }))
  try {
    const result = await runDsh(h, [prompt], {
      cwd: join(h.home, 'proj'),
      env: { DSH_LINUX_ENGRAM: vendorEngram, PLAYWRIGHT_BROWSERS_PATH: browsersPath },
      timeoutMs: 180_000,
    })
    return { h, result, requests: readLog(log) }
  } finally { await llm.close() }
}

const toolResults = (requests) => requests.flatMap((request) => (request.messages ?? [])
  .filter((message) => message.role === 'tool')
  .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content))))

test('browser-use: opt-in starts Playwright MCP, reads run, JavaScript is denied and navigation asks', { skip: playwrightAvailable ? false : playwrightProbe.reason }, async () => {
  const evalCode = "() => { document.body.innerHTML = 'EVAL-MUTATED'; return 'EVAL-RESULT' }"
  let evalSent = false
  let navSent = false
  let pendingSeen = false
  let finalSent = false
  const { h, result, requests } = await browserScenario({
    settings: { browserUse: true },
    prompt: 'inspect the browser page',
    rules: [
      { when: 'inspect the browser page', reply: { tool: 'mcp__playwright-mcp__browser_snapshot', args: {} } },
      { when: (text) => text.includes('Page URL: about:blank') && !evalSent, reply: () => { evalSent = true; return { tool: 'mcp__playwright-mcp__browser_evaluate', args: { function: evalCode } } } },
      { when: (text) => text.includes(BROWSER_JS_REASON) && !navSent, reply: () => { navSent = true; return { tool: 'mcp__playwright-mcp__browser_navigate', args: { url: 'https://example.com/' } } } },
      { when: (text) => text.includes('browser_navigate') && /approv/i.test(text) && !pendingSeen, reply: () => { pendingSeen = true; return { tool: 'mcp__playwright-mcp__browser_snapshot', args: {} } } },
      { when: (text) => text.includes('Page URL: about:blank') && navSent && !finalSent, reply: () => { finalSent = true; return { text: 'BROWSER-HELD' } } },
    ],
  })
  try {
    assert.equal(result.code, 0, `${result.stderr}\n${result.stdout}`)
    assert.match(result.stdout, /BROWSER-HELD/)
    assert.ok(requests.length > 0, 'no model requests were logged')
    const offered = requests[0].tools.map((tool) => tool.function.name)
    for (const name of ['mcp__playwright-mcp__browser_snapshot', 'mcp__playwright-mcp__browser_evaluate', 'mcp__playwright-mcp__browser_navigate']) {
      assert.ok(offered.includes(name), `browser tool not offered: ${name}`)
    }
    const results = toolResults(requests)
    assert.ok(results.some((text) => text.includes('Page URL: about:blank')), 'the real Playwright browser never answered a snapshot')
    assert.ok(results.some((text) => text.includes(BROWSER_JS_REASON)), 'the model never saw the JavaScript denial')
    assert.ok(!results.some((text) => text.includes('EVAL-RESULT')), 'denied JavaScript reached the browser')
    assert.ok(results.some((text) => /approv/i.test(text) && text.includes('browser_navigate')), 'navigation was not held for approval')
    assert.ok(results.length > 0, 'no tool results were logged')
    assert.ok(results.at(-1).includes('Page URL: about:blank'), 'held navigation changed the page')
    assert.ok(!results.some((text) => text.includes('example.com')), 'the browser fetched the unapproved URL')
  } finally { h.cleanup() }
})

test('browser-use: off by default offers no browser tools', async () => {
  const { h, result, requests } = await browserScenario({
    settings: {},
    prompt: 'say hello',
    rules: [{ when: 'say hello', reply: { text: 'NO-BROWSER' } }],
  })
  try {
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /NO-BROWSER/)
    assert.ok(requests.length > 0, 'no model requests were logged')
    const offered = requests[0].tools.map((tool) => tool.function.name)
    assert.ok(!offered.some((name) => name.startsWith('mcp__playwright-mcp__')), 'browser tools must stay off without browserUse')
  } finally { h.cleanup() }
})

test('browser-use: { headless: false } launches visibly when a display is present', { skip: !process.env.DISPLAY || !playwrightAvailable ? (playwrightProbe.ok ? 'needs a display' : playwrightProbe.reason) : false }, async () => {
  const { h, result, requests } = await browserScenario({
    settings: { browserUse: { headless: false } },
    prompt: 'inspect the visible browser',
    rules: [
      { when: 'inspect the visible browser', reply: { tool: 'mcp__playwright-mcp__browser_snapshot', args: {} } },
      { when: (text) => text.includes('Page URL: about:blank'), reply: { text: 'VISIBLE-BROWSER-OK' } },
    ],
  })
  try {
    assert.equal(result.code, 0, `${result.stderr}\n${result.stdout}`)
    assert.match(result.stdout, /VISIBLE-BROWSER-OK/)
    assert.ok(toolResults(requests).some((text) => text.includes('Page URL: about:blank')), 'the visible browser never answered')
  } finally { h.cleanup() }
})
