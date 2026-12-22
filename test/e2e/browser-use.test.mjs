// End-to-end proof for the optional upstream browser-use provider. Real dsh
// with our bundle mounts the Playwright MCP provider only when settings.json
// enables browserUse, launches an isolated Chromium per Session, passes read
// tools to the model, denies JavaScript before the browser sees it, and holds
// navigation for approval.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { startMockLlm } from '../support/mock-llm.mjs'
import { HEADLESS_E2E_BUNDLES, readJsonl, makeHome, runDsh, mockProviderPatch, vendorEngram, runtimeDir } from '../support/dsh-env.mjs'

const BROWSER_JS_REASON = 'Playwright browser JavaScript is disabled by dsh-linux policy'
const requireRuntime = createRequire(join(runtimeDir, 'package.json'))
const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(process.env.HOME ?? '', '.cache/ms-playwright')
// Resolve the browser in a child with the same PLAYWRIGHT_BROWSERS_PATH the
// spawned dsh gets, without mutating this test process's environment.
const playwrightProbe = (() => {
  try {
    const resolved = requireRuntime.resolve('playwright-core')
    const script = `console.log(require(${JSON.stringify(resolved)}).chromium.executablePath())`
    const executable = execFileSync(process.execPath, ['-e', script], { env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath }, encoding: 'utf8', timeout: 15_000 }).trim()
    return { ok: existsSync(executable), reason: `Playwright Chromium not found at ${executable}` }
  } catch (error) {
    return { ok: false, reason: `Playwright probe failed: ${error?.message ?? error}` }
  }
})()
const playwrightAvailable = playwrightProbe.ok
const visibleBrowserSkip = playwrightProbe.ok ? (process.env.DISPLAY ? false : 'needs a display') : playwrightProbe.reason

async function browserScenario({ settings, rules, prompt }) {
  const h = makeHome({ bundles: HEADLESS_E2E_BUNDLES, files: { 'proj/.git/HEAD': 'ref: refs/heads/main\n' } })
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
    return { h, result, requests: readJsonl(log) }
  } finally { await llm.close() }
}

const toolResults = (requests) => requests.flatMap((request) => (request.messages ?? [])
  .filter((message) => message.role === 'tool')
  .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content))))

test('browser-use: opt-in starts Playwright MCP, reads run, JavaScript is denied and navigation asks', { skip: playwrightAvailable ? false : playwrightProbe.reason }, async () => {
  const evalCode = "() => { document.body.innerHTML = 'EVAL-MUTATED'; return 'EVAL-RESULT' }"
  // Emitted by dsh-tools when no approval answerer exists (headless run).
  const HELD = 'requires approval, but no approval channel is available'
  const { h, result, requests } = await browserScenario({
    settings: { browserUse: true },
    prompt: 'inspect the browser page',
    rules: [
      { when: 'inspect the browser page', reply: { tool: 'mcp__playwright-mcp__browser_console_messages', args: { level: 'info' } } },
      { when: (text) => text.includes('Total messages: 0'), reply: { tool: 'mcp__playwright-mcp__browser_evaluate', args: { function: evalCode } } },
      { when: (text) => text.includes(BROWSER_JS_REASON), reply: { tool: 'mcp__playwright-mcp__browser_snapshot', args: {} } },
      { when: (text) => text.includes('### Snapshot'), reply: { tool: 'mcp__playwright-mcp__browser_navigate', args: { url: 'https://example.com/' } } },
      { when: (text) => text.includes(HELD) && text.includes('browser_navigate'), reply: { text: 'BROWSER-HELD' } },
    ],
  })
  try {
    assert.equal(result.code, 0, `${result.stderr}\n${result.stdout}`)
    assert.match(result.stdout, /BROWSER-HELD/)
    assert.ok(requests.length > 0, 'no model requests were logged')
    const offered = requests[0].tools.map((tool) => tool.function.name)
    for (const name of ['mcp__playwright-mcp__browser_console_messages', 'mcp__playwright-mcp__browser_evaluate', 'mcp__playwright-mcp__browser_snapshot', 'mcp__playwright-mcp__browser_navigate']) {
      assert.ok(offered.includes(name), `browser tool not offered: ${name}`)
    }
    const results = toolResults(requests)
    assert.ok(results.length > 0, 'no tool results were logged')
    assert.ok(requests.some((request) => JSON.stringify(request.messages ?? []).includes('mcp__playwright-mcp__browser_evaluate')), 'browser_evaluate was never issued')
    assert.ok(results.some((text) => text.includes('Total messages: 0')), 'the real Playwright browser never answered a read')
    assert.ok(results.some((text) => text.includes(BROWSER_JS_REASON)), 'the model never saw the JavaScript denial')
    const snapshots = results.filter((text) => text.includes('### Snapshot'))
    assert.ok(snapshots.length > 0, 'no post-denial page snapshot was logged')
    assert.ok(!snapshots.some((text) => text.includes('EVAL-MUTATED')), 'denied JavaScript modified the page DOM')
    assert.ok(!results.some((text) => text.includes('EVAL-RESULT') || text.includes('EVAL-MUTATED')), 'denied JavaScript ran')
    const held = results.filter((text) => text.includes(HELD) && text.includes('browser_navigate'))
    assert.equal(held.length, 1, 'navigation was not held for approval exactly once')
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

test('browser-use: { headless: false } launches visibly when a display is present', { skip: visibleBrowserSkip }, async () => {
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
