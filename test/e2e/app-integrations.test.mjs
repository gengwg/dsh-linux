// End-to-end through the real desktop app: Electron under Xvfb, the official
// dsh web UI, our bundle, a scripted model, driven over CDP like a user would.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace } from '../support/app-ui.mjs'
import { startPluginIndex, FIXTURE_INDEX_TITLE, FIXTURE_PLUGIN } from '../support/plugin-market.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle', '@deepseek-ai/dsh-experimental-session-titles-bundle', '@deepseek-ai/dsh-experimental-session-search']
const DEFAULT_PLUGIN_INDEX_URL = 'https://raw.githubusercontent.com/gengwg/dsh-linux/main/packaging/plugin-index.json'
const offerRecordPath = (dir) => join(dir, '.plugin-market-default.json')
const have = (b) => spawnSync('sh', ['-c', `command -v ${b}`]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron')))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
// The app under test: the checkout by default, or an installed binary.
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined

// The default Discover source, pointed at a loopback fixture through the
// development override: listed once, an install confirmation that is
// cancelled installs nothing, a restart does not add the source again, and a
// source the user removes stays removed.
test('app: Discover lists the default plugin index once; a cancelled install changes nothing; removal sticks', { skip }, async () => {
  let index
  let h
  let app
  let page
  try {
    index = await startPluginIndex()
    h = makeHome({ bundles: [...BUNDLES, '@deepseek-ai/dsh-experimental-plugin-market-bundle'], files: { 'proj/README.md': 'hello\n' } })
    mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
    const env = { ...h.env({ DSH_LINUX_PLUGIN_INDEX_URL: index.url }), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
    delete env.DISPLAY
    assert.equal(env.DSH_LINUX_PLUGIN_INDEX_URL, index.url)
    assert.notEqual(index.url, DEFAULT_PLUGIN_INDEX_URL)
    const profile = () => JSON.parse(readFileSync(join(h.dir, 'package.json'), 'utf8'))
    const dependencies = () => profile().dependencies ?? {}
    const before = dependencies()
    // Exact visible text or aria-label, so "Plugins" does not match "About plugins".
    const clickExact = (label) => `(() => { const b = [...document.querySelectorAll('button,[role=tab],[role=menuitem],[role=option]')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.innerText.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true })()`
    const removeSource = (url) => `document.querySelectorAll(${JSON.stringify(`[aria-label="Remove ${url}"]`)}).length`
    // The no-key "Get started" dialog can also be open, so find each dialog by its title.
    const dialog = (title) => `[...document.querySelectorAll('[role=dialog]')].find((d) => d.innerText.includes(${JSON.stringify(title)}))`
    const listed = `document.querySelectorAll(${JSON.stringify(`[aria-label="View ${FIXTURE_PLUGIN.title}"]`)}).length`
    const marketMenu = '[aria-label^="Switch plugin index, currently"]'
    const confirmTitle = `Install "${FIXTURE_PLUGIN.title}"?`
    const launch = async () => {
      app = await launchApp({ env, command: appCommand })
      page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
      // Discover is profile-wide; a restored workspace has no initial chooser.
      await page.waitFor(clickExact('Plugins'), { what: 'the Plugins panel' })
      await page.waitFor(clickExact('Discover'), { what: 'the Discover tab' })
    }
    const openDiscover = async () => {
      await launch()
      await page.waitFor(`!!document.querySelector(${JSON.stringify(`[aria-label="Switch plugin index, currently ${FIXTURE_INDEX_TITLE}"]`)})`, { what: 'the fixture index selected in Discover' })
      await page.waitFor(`${listed} > 0`, { what: 'the fixture plugin listed' })
    }
    // The source list as the user manages it: from the index menu, or from the
    // empty state's Add index source when no index is left.
    const openSources = async () => {
      await page.waitFor(`!!document.querySelector(${JSON.stringify(marketMenu)}) || document.body.innerText.includes('No plugin indexes yet')`, { what: 'Discover to settle' })
      if (await page.evaluate(`!!document.querySelector(${JSON.stringify(marketMenu)})`)) {
        assert.ok(await page.evaluate(`(() => { document.querySelector(${JSON.stringify(marketMenu)}).click(); return true })()`))
        await page.waitFor(clickExact('Manage index sources…'), { what: 'Manage index sources' })
      } else {
        await page.waitFor(clickExact('Add index source'), { what: 'Add index source' })
      }
      await page.waitFor(`!!${dialog('Index sources')}`, { what: 'the sources dialog' })
    }
    const closeSources = async () => {
      assert.ok(await page.evaluate(`(() => { const b = ${dialog('Index sources')}?.querySelector('[aria-label="Close"]'); if (!b) return false; b.click(); return true })()`), 'the sources dialog has a Close button')
      await page.waitFor(`!${dialog('Index sources')}`, { what: 'the sources dialog to close' })
    }
    const counts = async () => ({ fixture: await page.evaluate(removeSource(index.url)), production: await page.evaluate(removeSource(DEFAULT_PLUGIN_INDEX_URL)) })
    const sourceCounts = async () => {
      await openSources()
      await page.waitFor(`${removeSource(index.url)} > 0`, { what: 'the default source in Manage index sources' })
      const result = await counts()
      await closeSources()
      return result
    }

    await openDiscover()
    assert.ok(await page.evaluate(clickExact(`Install ${FIXTURE_PLUGIN.title}`)), 'the fixture plugin has an Install action')
    await page.waitFor(`!!${dialog(confirmTitle)}`, { what: 'the install confirmation' })
    const confirmation = await page.evaluate(`${dialog(confirmTitle)}.innerText`)
    for (const fact of [FIXTURE_PLUGIN.version, FIXTURE_PLUGIN.repository, FIXTURE_PLUGIN.commit]) {
      assert.ok(confirmation.includes(fact), `the confirmation names ${fact}:\n${confirmation}`)
    }
    assert.ok(await page.evaluate(`(() => { const b = [...${dialog(confirmTitle)}.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Cancel'); if (!b) return false; b.click(); return true })()`))
    await page.waitFor(`!${dialog(confirmTitle)}`, { what: 'the install confirmation to close' })
    // Give a mistaken install the time it would take to start writing the profile.
    await new Promise((r) => setTimeout(r, 1500))
    assert.deepEqual(dependencies(), before, 'cancelling the confirmation added a profile dependency')
    assert.ok(!existsSync(join(h.dir, 'node_modules', FIXTURE_PLUGIN.name)), 'cancelling the confirmation installed the package')
    assert.equal(await page.evaluate(`document.querySelectorAll(${JSON.stringify(`[aria-label="View ${FIXTURE_PLUGIN.title} in Installed"]`)}).length`), 0, 'Discover marks the fixture installed')

    assert.deepEqual(await sourceCounts(), { fixture: 1, production: 0 })
    const record = JSON.parse(readFileSync(offerRecordPath(h.dir), 'utf8'))
    assert.deepEqual(record, { offered: true, url: index.url })

    await app.kill()
    await openDiscover()
    assert.deepEqual(await sourceCounts(), { fixture: 1, production: 0 }, 'the restart added the default source again')
    assert.deepEqual(JSON.parse(readFileSync(offerRecordPath(h.dir), 'utf8')), record)
    assert.deepEqual(dependencies(), before)

    // Opt out the way the README says: remove the source in Manage index sources.
    await openSources()
    assert.ok(await page.evaluate(`(() => { const b = document.querySelector(${JSON.stringify(`[aria-label="Remove ${index.url}"]`)}); if (!b) return false; b.click(); return true })()`), 'the default source has a Remove action')
    // With no index left, Discover swaps to its empty state and drops the dialog.
    await page.waitFor(`!${dialog('Index sources')} || ${removeSource(index.url)} === 0`, { what: 'the default source to be removed' })
    if (await page.evaluate(`!!${dialog('Index sources')}`)) await closeSources()
    await page.waitFor(`${listed} === 0`, { what: 'Discover to drop the removed index' })

    await app.kill()
    await launch()
    await openSources()
    assert.deepEqual(await counts(), { fixture: 0, production: 0 }, 'the restart added the removed default source again')
    await closeSources()
    assert.equal(await page.evaluate(listed), 0, 'Discover still lists the removed index')
    assert.deepEqual(JSON.parse(readFileSync(offerRecordPath(h.dir), 'utf8')), record, 'removal changed the offer record')
    assert.deepEqual(dependencies(), before, 'removing the source added a profile dependency')

    const requests = index.requests()
    assert.ok(requests.length >= 1 && requests.length <= index.maxRequests, `fixture requests out of bounds: ${requests.length}`)
    assert.deepEqual(new Set(requests.map((r) => `${r.method} ${r.path}`)), new Set(['GET /index.json']))
  } catch (error) {
    const visible = page ? (await page.evaluate('document.body.innerText').catch(() => '')).slice(-2000) : 'no page'
    throw new Error(`${error.message}\nvisible: ${visible}\nfixture requests: ${JSON.stringify(index?.requests())}\napp: ${app?.output().slice(-3000)}`)
  } finally {
    await app?.kill()
    await index?.close()
    h?.cleanup()
  }
})

// Launch-level proof that the claudeChrome setting reaches the MCP process
// through the real shell — not a direct DSH_LINUX_CLAUDE_CHROME test override.
// The enabled launch places a copy of the executable MCP fixture at
// $HOME/.local/bin/claude, starts with { claudeChrome: true }, and scripts a
// read_page so the first model request and the fixture log both show the
// shell started the MCP server. Disabled/inherited controls prove the setting
// is the only gate: absent or false claudeChrome with DSH_LINUX_CLAUDE_CHROME
// inherited must yield no Chrome tools and no fixture process.
//
// Identity: owner.json must carry the absolute fixture path after the enabled
// launch; flipping the setting to false and relaunching through the existing
// recovery path must replace the supervisor identity/start time with an empty
// claudeChrome.
test('app: Claude Chrome opt-in wires the CLI and replacing the setting replaces the host', { skip }, async (t) => {
  const { createHostClient } = await import('../../shell/src/host-client.js')
  const { stopHost } = await import('../../shell/src/host.js')
  const chromeFixtureSrc = resolve(import.meta.dirname, '../support/claude-chrome-mcp-fixture.mjs')
  const statePath = (home) => join(home, '.local/state/dsh-linux/host/lock/owner.json')
  const chromeLogPath = (home) => join(home, 'chrome.jsonl')
  const chromeStartLogPath = (home) => join(home, 'chrome-start.jsonl')
  const readLog = (p) => existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const settingsFile = (home) => join(home, '.config/dsh-linux/settings.json')
  const writeSettings = (home, s) => writeFileSync(settingsFile(home), JSON.stringify(s))
  const llmLog = join(mkdtempSync(join(tmpdir(), 'dsh-chrome-llm-')), 'llm.jsonl')
  const offeredToolNames = () => readFileSync(llmLog, 'utf8').trim().split('\n').filter(Boolean)
    .flatMap((line) => JSON.parse(line).tools ?? []).map((tool) => tool.function.name)
  const chromeToolsOffered = () => offeredToolNames().filter((name) => name.startsWith('mcp__dsh-claude-chrome__')).length
  const waitForModelRequest = async () => {
    for (let i = 0; i < 100; i++) {
      if (existsSync(llmLog) && readFileSync(llmLog, 'utf8').trim()) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('the mock model did not receive a request')
  }

  const llm = await startMockLlm({ log: llmLog, rules: [
    { when: 'browse the page', reply: { tool: 'mcp__dsh-claude-chrome__read_page', args: { tabId: 1 } } },
    { when: 'PAGE-CANARY', reply: { text: 'CHROME-LAUNCH-DONE' } },
    { when: 'hold the turn', reply: { tool: 'bash', args: { description: 'hold', command: 'while [ ! -f release ]; do sleep 0.2; done; echo HELD-DONE' } } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  // Place the fixture as $HOME/.local/bin/claude — the shell discovers it via findClaudeChrome.
  mkdirSync(join(h.home, '.local/bin'), { recursive: true })
  const fixtureBin = join(h.home, '.local/bin/claude')
  copyFileSync(chromeFixtureSrc, fixtureBin)
  chmodSync(fixtureBin, 0o755)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeSettings(h.home, { setupDone: true, claudeChrome: true })
  // No direct DSH_LINUX_CLAUDE_CHROME override: the shell must discover and set it.
  const baseEnv = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file', CLAUDE_CHROME_FIXTURE_LOG: chromeLogPath(h.home), CLAUDE_CHROME_FIXTURE_START_LOG: chromeStartLogPath(h.home) }
  delete baseEnv.DISPLAY
  delete baseEnv.DSH_LINUX_CLAUDE_CHROME

  const apps = []
  const hosts = []
  const launch = async (env) => {
    const a = await launchApp({ env, command: appCommand, persistentDisplay: true })
    apps.push(a)
    return a
  }
  const killAndStop = async (a) => {
    await a.kill()
    try {
      const handle = JSON.parse(readFileSync(statePath(h.home), 'utf8'))
      hosts.push(handle)
      await stopHost(handle, 1000)
    } catch {}
    // Let the single-instance lock fully release before the next launch.
    await new Promise((r) => setTimeout(r, 2000))
  }
  try {
    // --- Step 1: enabled launch proves the shell wires the CLI ---
    const app1 = await launch(baseEnv)
    const page = await app1.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'browse the page')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("CHROME-LAUNCH-DONE")', { what: 'read_page round-trip through the real shell', timeoutMs: 60_000 })

    // The fixture process actually ran: read_page reached the MCP server.
    const calls = readLog(chromeLogPath(h.home))
    assert.ok(calls.some((c) => c.tool === 'read_page'), 'the shell did not start the MCP fixture process (no read_page in fixture log)')

    // --- Step 2: identity contains the absolute fixture path ---
    const enabledHandle = JSON.parse(readFileSync(statePath(h.home), 'utf8'))
    const enabledIdentity = JSON.parse(enabledHandle.identity)
    assert.equal(enabledIdentity.claudeChrome, fixtureBin)
    await killAndStop(app1)

    // --- Step 3: disabled control — claudeChrome absent, DSH_LINUX_CLAUDE_CHROME inherited ---
    rmSync(chromeLogPath(h.home), { force: true })
    rmSync(chromeStartLogPath(h.home), { force: true })
    rmSync(llmLog, { force: true })
    writeSettings(h.home, { setupDone: true })
    const disabledEnv = { ...baseEnv, DSH_LINUX_CLAUDE_CHROME: chromeFixtureSrc }
    const app2 = await launch(disabledEnv)
    const disabledPage = await app2.attach((u) => u.startsWith('http://127.0.0.1'))
    // The workspace persists from the first launch; just wait for the composer.
    await disabledPage.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer in the disabled control', timeoutMs: 90_000 })
    await disabledPage.typeInto('[contenteditable=true]', 'browse the page')
    assert.ok(await disabledPage.evaluate(clickExpr('Send message')))
    // The model has no Chrome tools; it cannot call read_page. Wait briefly.
    await new Promise((r) => setTimeout(r, 5000))
    assert.equal(readLog(chromeLogPath(h.home)).length, 0, 'disabled: no fixture process may start with claudeChrome absent')
    assert.equal(existsSync(chromeStartLogPath(h.home)), false, 'disabled: no fixture process may even start')
    await waitForModelRequest()
    assert.equal(chromeToolsOffered(), 0, 'disabled: no Chrome tools are offered in model tool definitions')
    await killAndStop(app2)

    // --- Step 4: inherited-env control — claudeChrome false, DSH_LINUX_CLAUDE_CHROME inherited ---
    rmSync(chromeLogPath(h.home), { force: true })
    rmSync(chromeStartLogPath(h.home), { force: true })
    rmSync(llmLog, { force: true })
    writeSettings(h.home, { setupDone: true, claudeChrome: false })
    const app3 = await launch(disabledEnv)
    const falsePage = await app3.attach((u) => u.startsWith('http://127.0.0.1'))
    await falsePage.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer in the inherited-env control', timeoutMs: 90_000 })
    await falsePage.typeInto('[contenteditable=true]', 'browse the page')
    assert.ok(await falsePage.evaluate(clickExpr('Send message')))
    await new Promise((r) => setTimeout(r, 5000))
    assert.equal(readLog(chromeLogPath(h.home)).length, 0, 'inherited env: no fixture process may start with claudeChrome false')
    assert.equal(existsSync(chromeStartLogPath(h.home)), false, 'inherited env: no fixture process may even start')
    await waitForModelRequest()
    assert.equal(chromeToolsOffered(), 0, 'inherited env: no Chrome tools are offered in model tool definitions')
    await killAndStop(app3)

    // --- Step 5: identity replacement via the existing recovery path ---
    // Driving Quit through the menu needs the Node inspector, which the
    // packaged app's fuses disable; the installed suite covers steps 1-4.
    if (appCommand) { t.skip('source-only native dialog'); return }
    // Re-enable to get a fresh host with the fixture identity.
    writeSettings(h.home, { setupDone: true, claudeChrome: true })
    const app4 = await launchApp({ env: baseEnv, command: appCommand, inspect: true, persistentDisplay: true })
    apps.push(app4)
    const enablePage = await app4.attach((u) => u.startsWith('http://127.0.0.1'))
    await enablePage.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer in the re-enabled launch', timeoutMs: 90_000 })
    const reEnabledHandle = JSON.parse(readFileSync(statePath(h.home), 'utf8'))
    assert.equal(JSON.parse(reEnabledHandle.identity).claudeChrome, fixtureBin, 're-enabled: identity must contain the fixture path')
    const enabledStartTime = reEnabledHandle.supervisor.startTime
    // Hold a short task so Quit offers preserve mode, then let it finish before replacement.
    await enablePage.typeInto('[contenteditable=true]', 'hold the turn')
    assert.ok(await enablePage.evaluate(clickExpr('Send message')))
    const heldClient = createHostClient(reEnabledHandle.url)
    for (let i = 0; i < 100; i++) {
      if ((await heldClient.listRunning()).length === 1) break
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.equal((await heldClient.listRunning()).length, 1, 'the held session must be running before preserve-mode Quit')
    // Preserve the Host through Quit, as the recovery path requires.
    if (appCommand) {
      const displayEnv = { ...process.env, DISPLAY: app4.display }
      execFileSync('xdotool', ['search', '--name', 'DSH for Linux', 'windowfocus', '--sync'], { env: displayEnv })
      execFileSync('xdotool', ['key', 'ctrl+q'], { env: displayEnv })
      execFileSync('xdotool', ['sleep', '1'], { env: displayEnv })
      execFileSync('xdotool', ['key', 'Return'], { env: displayEnv })
    } else {
      const inspector = await app4.attachInspector()
      await inspector.evaluate(`(async () => {
        const { Menu, dialog } = require('electron')
        dialog.showMessageBox = async () => ({ response: 0 })
        Menu.getApplicationMenu().getMenuItemById('quit').click()
        return true
      })()`)
      inspector.close()
    }
    await app4.exited()
    assert.doesNotThrow(() => process.kill(reEnabledHandle.supervisor.pid, 0), 'preserve-mode Quit must leave the original Host alive')
    writeFileSync(join(h.home, 'proj/release'), 'go')
    for (let i = 0; i < 100; i++) {
      if ((await heldClient.listRunning()).length === 0) break
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.deepEqual(await heldClient.listRunning(), [], 'the held session must finish before host replacement')

    // Flip to false and relaunch: the recovery path replaces the host identity.
    writeSettings(h.home, { setupDone: true, claudeChrome: false })
    const app5 = await launch(baseEnv)
    const replacePage = await app5.attach((u) => u.startsWith('http://127.0.0.1'))
    await replacePage.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer after identity replacement', timeoutMs: 90_000 })
    const newHandle = JSON.parse(readFileSync(statePath(h.home), 'utf8'))
    assert.notEqual(newHandle.supervisor.startTime, enabledStartTime, 'replacing the setting must produce a new supervisor start time')
    const identity = JSON.parse(newHandle.identity)
    assert.equal(identity.claudeChrome, '', 'after disabling claudeChrome the host identity must have an empty claudeChrome')
    await app5.kill()
    await stopHost(newHandle, 1000)
  } finally {
    for (const a of apps) await a.kill().catch(() => {})
    for (const handle of hosts) await stopHost(handle, 1000).catch(() => {})
    // Also try to stop whatever host is current.
    try { await stopHost(JSON.parse(readFileSync(statePath(h.home), 'utf8')), 1000) } catch {}
    await llm.close()
    h.cleanup()
    rmSync(join(llmLog, '..'), { recursive: true, force: true })
  }
})
