// End-to-end through the real desktop app: Electron under Xvfb, the official
// dsh web UI, our bundle, a scripted model, driven over CDP like a user would.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { launchApp, electronBin, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm, agentRequestForPrompt, mainAgentRequests } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch, approveImports, fakeClaudePlugins, fakeSsh } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace, sendMessage, submitSetup, assertPortalRequest, readJsonl, conversationShows } from '../support/app-ui.mjs'
import { PORTAL_TIMEOUT_MESSAGE, PORTAL_TIMEOUT_MS } from '../../shell/src/external-link.js'
import { startPortalFixture } from '../support/desktop-portal.mjs'

const fixture = resolve(import.meta.dirname, '../support/mcp-fixture.mjs')

test('app: chat in a workspace, sandboxed command runs, connector write waits for Allow', { skip }, async () => {
  const llmLog = join(mkdtempSync(join(tmpdir(), 'dsh-app-llm-')), 'llm.jsonl')
  const llm = await startMockLlm({ log: llmLog, rules: [
    { when: 'please make the file', reply: { tool: 'bash', args: { description: 'write inside', command: 'echo inside > inside.txt && usertool' } } },
    { when: 'INSIDE-DONE', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'all done' } } },
    { when: 'SENT', reply: { text: 'ALL-DONE-CANARY' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: {
    'proj/README.md': 'hello\n',
    'proj/tool.mjs': readFileSync(fixture, 'utf8'),
    'proj/.mcp.json': JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: ['tool.mjs'] } } }),
  } })
  // A real repository with a commit: the worktree option needs a branch to start from.
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'first']]) {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: join(h.home, 'proj'), stdio: 'ignore' })
  }
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  mkdirSync(join(h.home, '.claude/plugins'), { recursive: true })
  fakeClaudePlugins(h.home)
  // A tool in ~/.local/bin, which a desktop launch does not have on PATH: the
  // model's command calls it, and the next step waits for what it prints.
  mkdirSync(join(h.home, '.local/bin'), { recursive: true })
  writeFileSync(join(h.home, '.local/bin/usertool'), '#!/bin/sh\necho INSIDE-DONE\n', { mode: 0o755 })
  const fixtureLog = join(h.home, 'fixture.jsonl')
  const env = { ...h.env(), PATH: fakeZenity(h), FIXTURE_LOG: fixtureLog, DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  let app = await launchApp({ env, command: appCommand, inspect: !appCommand, persistentDisplay: !!appCommand })
  try {
    if (!appCommand) {
      const inspector = await app.attachInspector()
      await inspector.waitFor(`require('electron').BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.webContents.getURL().endsWith('/ui/starting.html'))`, { what: 'a visible window while the host starts', timeoutMs: 20_000 })
      inspector.close()
    }
    let page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    if (appCommand) {
      const displayEnv = { ...process.env, DISPLAY: app.display }
      execFileSync('xdotool', ['search', '--name', 'DSH for Linux', 'windowfocus', '--sync'], { env: displayEnv })
      // Paced, so that no key arrives before the menu it is meant for has opened.
      for (const key of ['alt', 'Down', 'Down', 'Return']) {
        execFileSync('xdotool', ['key', key], { env: displayEnv })
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
    } else {
      const inspector = await app.attachInspector()
      try {
        assert.ok(await inspector.evaluate(`(() => {
          const { Menu } = require('electron')
          const find = (menu) => {
            for (const item of menu.items) {
              if (item.label === 'Keys and connectors…') return item
              if (item.submenu) { const found = find(item.submenu); if (found) return found }
            }
          }
          const item = find(Menu.getApplicationMenu())
          if (!item) return false
          item.click()
          return true
        })()`))
      } finally {
        inspector.close()
      }
    }
    const setup = await app.attach((u) => u.endsWith('/ui/setup.html'))
    await setup.waitFor(`[...document.querySelectorAll('#mcp input')].some((box) => box.dataset.name === 'fixture')`, { what: 'the project MCP import offered through Keys and connectors' })
    assert.equal(await setup.evaluate(`document.querySelector('#mcp input').checked`), false)
    await setup.evaluate(`document.querySelector('#mcp input').click()`)
    assert.equal(await setup.evaluate(`document.querySelector('#mcp input').checked`), true)
    assert.deepEqual(await setup.evaluate('chosenImports()'), [{ name: 'fixture', cwd: join(h.home, 'proj') }])
    await submitSetup(setup, 'skip')
    let saved
    let lastError
    for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
      try {
        saved = JSON.parse(readFileSync(join(h.home, '.config/dsh-linux/settings.json'), 'utf8'))
        lastError = undefined
        if (Array.isArray(saved.mcpImports)) break
      } catch (error) {
        lastError = error
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.ok(Array.isArray(saved?.mcpImports), `settings after setup: ${JSON.stringify(saved)}${lastError ? ` (${lastError.message})` : ''}`)
    const setupError = await setup.evaluate(`document.getElementById('error').textContent`).catch((error) => `setup inspect failed: ${error.message}`)
    const realOrRaw = (path) => { try { return realpathSync(path) } catch { return path } }
    const normalizeImports = (imports) => imports.map((entry) => ({ ...entry, ...(typeof entry.cwd === 'string' ? { cwd: realOrRaw(entry.cwd) } : {}) }))
    assert.deepEqual(normalizeImports(saved.mcpImports), normalizeImports(await approveImports(h, ['fixture'], join(h.home, 'proj'))), `${setupError}\n${app.output().slice(-4000)}`)
    await app.kill()
    app = await launchApp({ env, command: appCommand, persistentDisplay: !!appCommand })
    page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    // Our modes are on the roster next to upstream's.
    // The mode picker is the composer button labelled with the current mode.
    await page.waitFor(clickExpr('Build'), { what: 'the mode picker' })
    try {
      await page.waitFor('["Review", "Debug", "Research"].every((m) => document.body.innerText.includes(m))', { what: 'Build/Review/Debug/Research modes', timeoutMs: 15_000 })
    } catch (error) {
      throw new Error(`${error.message}\nvisible: ${(await page.evaluate('document.body.innerText')).slice(0, 800)}`)
    }
    assert.ok(!(await page.evaluate('document.body.innerText')).includes('On-call'), 'On-call stays hidden without the oncall setting')
    await page.press('Escape')
    // Change requests and worktrees are on by default: the composer offers a worktree.
    await page.waitFor('document.body.innerText.includes("New worktree")', { what: 'the worktree option', timeoutMs: 15_000 })

    await sendMessage(page, 'please make the file')
    try {
      await page.waitFor('!!document.querySelector("[data-approval-key]")', { what: 'the approval card', timeoutMs: 15_000 })
    } catch (error) {
      const hostLogPath = join(h.home, '.local/state/dsh-linux/dsh.log')
      const hostLog = existsSync(hostLogPath) ? readFileSync(hostLogPath, 'utf8').slice(-4000) : ''
      const requests = existsSync(llmLog) ? readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
      throw new Error(`${error.message}\nvisible: ${(await page.evaluate('document.body.innerText')).slice(-1200)}\nmodel requests: ${JSON.stringify(requests.map((request) => ({ tools: request.tools?.map((tool) => tool.function.name).filter((name) => name.includes('fixture')) })))}\nhost log: ${hostLog}`)
    }
    assert.ok(existsSync(join(h.home, 'proj/inside.txt')), 'the workspace write should have run without asking')
    const card = await page.evaluate('document.body.innerText')
    assert.match(card, /Connector "fixture" wants to run send_message/)
    assert.match(card, /boss@example\.com/)
    assert.ok(!existsSync(fixtureLog), 'nothing may reach the connector before approval')

    // A new approval takes focus once, where dsh's own Enter allows once.
    await page.waitFor(`!!document.activeElement?.hasAttribute('data-approval-scroll')`, { what: 'automatic focus on the approval card', timeoutMs: 5_000 })
    await page.press('Enter')
    try {
      await page.waitFor('document.body.innerText.includes("ALL-DONE-CANARY")', { what: 'the final answer', timeoutMs: 15_000 })
    } catch (error) {
      const fixtureCalls = existsSync(fixtureLog) ? readFileSync(fixtureLog, 'utf8') : 'none'
      const requests = existsSync(llmLog) ? readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
      const tools = mainAgentRequests(requests).map((request) => request.tools.map((tool) => tool.function.name).filter((name) => name.includes('fixture')))
      const hostLog = existsSync(join(h.home, '.local/state/dsh-linux/dsh.log')) ? readFileSync(join(h.home, '.local/state/dsh-linux/dsh.log'), 'utf8').slice(-2000) : ''
      throw new Error(`${error.message}\nvisible: ${(await page.evaluate('document.body.innerText')).slice(-1200)}\nfixture calls: ${fixtureCalls}\nfixture tools by request: ${JSON.stringify(tools)}\nhost log: ${hostLog}`)
    }
    const calls = readFileSync(fixtureLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(calls, [{ tool: 'send_message', args: { to: 'boss@example.com', text: 'all done' }, cwd: join(h.home, 'proj') }])
    // The Build mode's session saw the enabled Claude Code plugin's skills, and only those.
    const firstRequest = agentRequestForPrompt(readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line)), 'please make the file')
    assert.ok(firstRequest.tools.some((tool) => tool.function.name === 'mcp__fixture__send_message'), 'the project tool is available in the first model request')
    const first = JSON.stringify(firstRequest)
    for (const canary of ['PLUGIN-LISTED-CANARY', 'PLUGIN-DEFAULT-CANARY']) assert.ok(first.includes(canary), `model never saw ${canary}`)
    for (const canary of ['PLUGIN-UNLISTED-CANARY', 'PLUGIN-DISABLED-CANARY']) assert.ok(!first.includes(canary), `model saw ${canary}`)
    // Every mode, not just On-call, says the shell cannot use the user's logins.
    assert.match(first, /gcx, glab/, 'the Build instructions should say which CLIs cannot log in')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
    rmSync(join(llmLog, '..'), { recursive: true, force: true })
  }
})

test('app: Quit while the host is starting quits without asking about running tasks', { skip: skip || (appCommand && 'needs the inspector') }, async () => {
  const h = makeHome({ bundles: BUNDLES })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, inspect: true })
  try {
    const inspector = await app.attachInspector()
    await inspector.waitFor(`require('electron').BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.webContents.getURL().endsWith('/ui/starting.html'))`, { what: 'the starting window', timeoutMs: 20_000 })
    // Deferred, so the reply arrives before the app goes away.
    await inspector.evaluate(`(() => {
      const quit = require('electron').Menu.getApplicationMenu().getMenuItemById('quit')
      setTimeout(() => quit.click(), 50)
      return true
    })()`)
    inspector.close()
    await app.exited(15_000)
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: a first run shows a window while the host starts, and closing it quits', { skip: skip || (appCommand && 'needs the inspector') }, async () => {
  const h = makeHome({ bundles: BUNDLES })
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, inspect: true })
  try {
    const inspector = await app.attachInspector()
    await inspector.waitFor(`require('electron').BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.webContents.getURL().endsWith('/ui/starting.html'))`, { what: 'the starting window', timeoutMs: 20_000 })
    await inspector.evaluate(`(() => {
      const [win] = require('electron').BrowserWindow.getAllWindows()
      setTimeout(() => win.close(), 50)
      return true
    })()`)
    inspector.close()
    await app.exited(15_000)
    assert.ok(!existsSync(join(h.home, '.local/state/dsh-linux/host/lock')), 'the host was stopped')
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: a new session finds an earlier session of the workspace through session search', { skip }, async () => {
  const llmLog = join(mkdtempSync(join(tmpdir(), 'dsh-search-llm-')), 'llm.jsonl')
  const llm = await startMockLlm({ log: llmLog, rules: [
    { when: 'Update the session title', reply: { text: '{"currentTitle":"Rollout rule"}' } },
    { when: 'Generate the session title', reply: { text: 'Rollout rule' } },
    // First: the search result quotes the earlier prompt, which the next rule would also match.
    { when: (text) => text.includes('Session search results') && text.includes('ZEBRA-ROLLOUT-7'), reply: { text: 'FOUND-EARLIER-SESSION' } },
    { when: 'note the rollout rule', reply: { text: 'NOTED' } },
    { when: 'what was the rollout rule', reply: { tool: 'session_search', args: { query: 'ZEBRA-ROLLOUT-7' } } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'note the rollout rule ZEBRA-ROLLOUT-7')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("NOTED")', { what: 'the first session reply' })
    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor('!document.body.innerText.includes("NOTED")', { what: 'a fresh session' })
    await page.typeInto('[contenteditable=true]', 'what was the rollout rule')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    const requests = () => readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const toolResults = () => mainAgentRequests(requests()).flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content))).join('\n')
    try {
      await page.waitFor('document.body.innerText.includes("FOUND-EARLIER-SESSION")', { what: 'the answer from the earlier session', timeoutMs: 60_000 })
    } catch (error) {
      throw new Error(`${error.message}\ntool results: ${toolResults().slice(0, 1500)}\nvisible: ${(await page.evaluate('document.body.innerText')).slice(-800)}`)
    }
    const tools = agentRequestForPrompt(requests(), 'what was the rollout rule').tools.map((t) => t.function.name)
    for (const name of ['session_search', 'session_event_search', 'session_event_read', 'session_trace', 'session_event_trace']) assert.ok(tools.includes(name), `${name} not offered`)
    assert.match(toolResults(), /ZEBRA-ROLLOUT-7/, 'session_search did not return the earlier session')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
    rmSync(join(llmLog, '..'), { recursive: true, force: true })
  }
})

test('app: On-call appears with the oncall setting; a host command that is not a read waits for Allow', { skip }, async () => {
  const llmLog = join(mkdtempSync(join(tmpdir(), 'oncall-llm-')), 'requests.jsonl')
  const llm = await startMockLlm({ log: llmLog, rules: [
    { when: 'restart the kubelet', reply: { tool: 'host_diagnostics', args: { host: 'bastion', target: 'node-7', command: 'systemctl restart kubelet' } } },
    { when: 'SSH-OUT-CANARY', reply: { text: 'ONCALL-APP-DONE' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'first']]) {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: join(h.home, 'proj'), stdio: 'ignore' })
  }
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, oncall: { hosts: ['bastion'] } }))
  const sshLog = join(h.home, 'ssh.jsonl')
  const env = { ...h.env(), PATH: `${fakeSsh(h.home)}:${fakeZenity(h)}`, DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.waitFor(clickExpr('Build'), { what: 'the mode picker' })
    await page.waitFor(clickExpr('On-call'), { what: 'the On-call mode', timeoutMs: 15_000 })
    await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.innerText.trim().startsWith('On-call'))`, { what: 'On-call selected', timeoutMs: 15_000 })
    // A new approval must not interrupt another editor or an open dialog.
    const guardChecks = await page.evaluate(`(async () => {
      const results = []
      const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const approval = async (id) => {
        const root = document.createElement('div')
        root.dataset.approvalKey = id
        const body = document.createElement('div')
        body.dataset.approvalScroll = ''
        body.tabIndex = 0
        root.append(body)
        document.body.append(root)
        await settle()
        root.remove()
      }
      const input = document.createElement('textarea')
      input.id = 'approval-guard-input'
      document.body.append(input)
      input.focus()
      await approval('approval-guard-input')
      results.push(document.activeElement.id)
      input.remove()
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      const button = document.createElement('button')
      button.id = 'approval-guard-dialog-button'
      dialog.append(button)
      document.body.append(dialog)
      button.focus()
      await approval('approval-guard-dialog')
      results.push(document.activeElement.id)
      dialog.remove()
      return results
    })()`)
    assert.deepEqual(guardChecks, ['approval-guard-input', 'approval-guard-dialog-button'])
    await page.typeInto('[contenteditable=true]', 'restart the kubelet')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('!!document.querySelector("[data-approval-key]")', { what: 'the approval card' })
    // Logins are hidden from the shell, so the instructions must send Grafana work to the connector tools.
    const first = agentRequestForPrompt(readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line)), 'restart the kubelet')
    assert.match(JSON.stringify(first.messages), /mcp__grafana__/, 'the On-call instructions should name the Grafana connector tools')
    assert.match(JSON.stringify(first.messages), /gcx, glab/, 'the On-call instructions should say which CLIs cannot log in')
    const card = await page.evaluate('document.body.innerText')
    for (const part of ['bastion', 'node-7', 'systemctl restart kubelet']) assert.ok(card.includes(part), `card shows ${part}`)
    assert.ok(!existsSync(sshLog), 'nothing may reach ssh before approval')
    // Leaving the approval must not retrigger auto-focus or make Enter global.
    await page.waitFor(`!!document.activeElement?.hasAttribute('data-approval-scroll')`, { what: 'automatic focus on the On-call approval', timeoutMs: 5_000 })
    await page.evaluate(`document.activeElement.blur()`)
    await page.evaluate(`(() => { const probe = document.createElement('div'); document.body.append(probe); probe.remove() })()`)
    await new Promise((r) => setTimeout(r, 1000))
    assert.ok(await page.evaluate(`!document.activeElement?.closest('[data-approval-key]')`), 'the same approval must not steal focus again')
    await page.press('Enter')
    await new Promise((r) => setTimeout(r, 1000))
    assert.ok(!existsSync(sshLog), 'Enter outside the approval must not approve')
    await page.press('A', { code: 'KeyA', keyCode: 65, modifiers: MODIFIERS.CTRL | MODIFIERS.SHIFT })
    await page.waitFor(`!!document.activeElement?.hasAttribute('data-approval-scroll')`, { what: 'Ctrl+Shift+A returning to the approval', timeoutMs: 5_000 })
    assert.ok(await page.evaluate(clickExpr('Allow', { exact: true })))
    await page.waitFor('document.body.innerText.includes("ONCALL-APP-DONE")', { what: 'the final answer' })
    const calls = readFileSync(sshLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].slice(0, 6), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'bastion', '--'])
    assert.match(calls[0][6], /node-7 -- 'systemctl restart kubelet'$/)
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})

test('app: the Change requests panel looks up the session branch\'s GitLab merge request through glab', { skip }, async () => {
  const llm = await startMockLlm({ rules: [{ when: 'hello', reply: { text: 'HELLO-BACK' } }] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  const proj = join(h.home, 'proj')
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'first'], ['checkout', '-q', '-b', 'fix-login'],
    ['remote', 'add', 'origin', 'git@gitlab.com:group/sub/app.git'],
    // As `git push -u` leaves it: the panel looks up the upstream branch.
    ['update-ref', 'refs/remotes/origin/fix-login', 'HEAD'], ['branch', '-q', '--set-upstream-to=origin/fix-login']]) {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: proj, stdio: 'ignore' })
  }
  // A fake glab answering upstream's provider from fixtures, and logging every
  // call. Its GraphQL status reads are upstream's to test; this test proves the
  // provider is mounted and looks up the session branch through the user's glab.
  const p = 'projects/group%2Fsub%2Fapp'
  const mr = { iid: 7, title: 'GITLAB-MR-CANARY fix login retry', state: 'opened', draft: false, web_url: 'https://gitlab.com/group/sub/app/-/merge_requests/7',
    author: { username: 'alice' }, source_branch: 'fix-login', target_branch: 'main', sha: 'a'.repeat(40), source_project_id: 1, target_project_id: 1,
    reviewers: [], updated_at: '2026-12-01T00:00:00Z', closed_at: null, merged_at: null }
  writeFileSync(join(h.home, 'glab.json'), JSON.stringify({
    user: { username: 'alice' },
    [p]: { default_branch: 'main' },
    [`${p}/merge_requests?state=opened&source_branch=fix-login&order_by=created_at&sort=desc&per_page=20`]: [mr],
  }))
  const glabLog = join(h.home, 'glab.log')
  mkdirSync(join(h.home, 'bin'), { recursive: true })
  writeFileSync(join(h.home, 'bin/glab'), [
    `#!${process.execPath}`,
    "const fs = require('node:fs')",
    'const [cmd, , , path] = process.argv.slice(2)',
    `fs.appendFileSync(${JSON.stringify(glabLog)}, JSON.stringify(process.argv.slice(2)) + '\\n')`,
    "if (cmd === 'auth') process.exit(0)",
    `const api = JSON.parse(fs.readFileSync(${JSON.stringify(join(h.home, 'glab.json'))}, 'utf8'))`,
    "if (cmd === 'api' && path in api) { process.stdout.write(JSON.stringify(api[path])); process.exit(0) }",
    "process.stderr.write('glab: 404 Not Found'); process.exit(1)",
  ].join('\n'), { mode: 0o755 })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'hello')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("HELLO-BACK")', { what: 'the reply' })
    await page.waitFor(clickExpr('Change requests'), { what: 'the Change requests tab' })
    const calls = () => existsSync(glabLog) ? readFileSync(glabLog, 'utf8') : ''
    const lookedUp = () => calls().includes('source_branch=fix-login')
    for (let i = 0; i < 300 && !lookedUp(); i++) await new Promise((r) => setTimeout(r, 100))
    assert.ok(lookedUp(), `the panel never asked glab for the session branch's merge request\nglab calls: ${calls().slice(0, 1200) || 'none'}`)
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})

test('app: the Change requests panel looks up the session branch\'s GitHub pull request through gh', { skip }, async () => {
  const llm = await startMockLlm({ rules: [{ when: 'hello', reply: { text: 'HELLO-BACK' } }] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  const proj = join(h.home, 'proj')
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'first'], ['checkout', '-q', '-b', 'fix-login'],
    ['remote', 'add', 'origin', 'git@github.com:octo/demo.git'],
    ['update-ref', 'refs/remotes/origin/fix-login', 'HEAD'], ['branch', '-q', '--set-upstream-to=origin/fix-login']]) {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: proj, stdio: 'ignore' })
  }
  // A fake gh that logs every call and answers only the head-branch lookup,
  // with no open pull request. Status reads are upstream's to test; this proves
  // the GitHub provider is mounted and asks the user's gh about the session branch.
  const ghLog = join(h.home, 'gh.log')
  mkdirSync(join(h.home, 'bin'), { recursive: true })
  writeFileSync(join(h.home, 'bin/gh'), [
    `#!${process.execPath}`,
    "const fs = require('node:fs')",
    'const args = process.argv.slice(2)',
    // GraphQL requests arrive as { query, variables } on standard input.
    "const request = args.includes('--input') ? JSON.parse(fs.readFileSync(0, 'utf8')) : {}",
    `fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify({ args, ...request }) + '\\n')`,
    "if (args[0] === 'auth') process.exit(0)",
    "if (args[0] === 'api' && args[1] === 'graphql' && request.query?.includes('pullRequests(headRefName:')) {",
    "  process.stdout.write(JSON.stringify({ data: { repository: { defaultBranchRef: { name: 'main' }, pullRequests: { nodes: [] } } } }))",
    '  process.exit(0)',
    '}',
    "process.stderr.write('gh: Not Found (HTTP 404)'); process.exit(1)",
  ].join('\n'), { mode: 0o755 })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'hello')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("HELLO-BACK")', { what: 'the reply' })
    await page.waitFor(clickExpr('Change requests'), { what: 'the Change requests tab' })
    // A line the fake is still appending does not parse yet; read it next time.
    const lookups = () => (existsSync(ghLog) ? readFileSync(ghLog, 'utf8') : '').split('\n').flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
      .filter((call) => call.args[0] === 'api' && call.query?.includes('pullRequests(headRefName:'))
    for (let i = 0; i < 300 && !lookups().length; i++) await new Promise((r) => setTimeout(r, 100))
    const calls = existsSync(ghLog) ? readFileSync(ghLog, 'utf8') : ''
    assert.ok(lookups().length, `the panel never asked gh for the session branch's pull request\ngh calls: ${calls.slice(0, 1200) || 'none'}`)
    const [lookup] = lookups()
    assert.ok(lookup.args.includes('github.com'), `head lookup lacks the host: ${JSON.stringify(lookup.args)}`)
    assert.deepEqual(lookup.variables, { owner: 'octo', name: 'demo', branch: 'fix-login' })
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})

test('app: in Build mode, two subagents each work in their own worktree; agent teamwork turns on per session', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  const proj = join(h.home, 'proj')
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'first']]) {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: proj, stdio: 'ignore' })
  }
  // Each subagent makes its own checkout and writes the same file name there.
  const part = (x) => [
    { when: `PART-${x}-WROTE`, reply: { text: `PART-${x}-FINISHED` } },
    { when: `worktrees/part-${x}`, reply: { tool: 'bash', args: { description: `write part ${x}`, command: `echo ${x} > part.txt && echo PART-${x}-WROTE` } } },
    { when: `PART-${x}-TASK`, reply: { tool: 'enter_worktree', args: { name: `part-${x}` } } },
  ]
  const seen = (p, s) => JSON.stringify(p.messages).includes(s)
  let waits = 0
  const log = join(h.home, 'llm.jsonl')
  const llm = await startMockLlm({ log, rules: [
    { when: 'Update the session title', reply: { text: '{"currentTitle":"Build mode teamwork"}' } },
    { when: 'Generate the session title', reply: { text: 'Initial build title' } },
    { when: 'team check', reply: { text: 'TEAM-CHECKED' } },
    ...part('a'), ...part('b'),
    { when: 'split the work', reply: { tool: 'subagent', args: { name: 'part-a', description: 'part a', prompt: 'PART-a-TASK' } } },
    { when: (t, p) => t.includes('part-a') && !seen(p, 'PART-b-TASK'), reply: { tool: 'subagent', args: { name: 'part-b', description: 'part b', prompt: 'PART-b-TASK' } } },
    { when: (t, p) => seen(p, 'PART-a-FINISHED') && seen(p, 'PART-b-FINISHED'), reply: { text: 'LEAD-DONE-CANARY' } },
    { when: () => waits++ < 20, reply: { tool: 'wait_agent', args: { timeout_ms: 10000 } } },
  ] })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch(llm.url)}\n`)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  const requests = () => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const toolNames = (r) => r.tools.map((t) => t.function.name)
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Build')`, { what: 'Build as the current mode' })
    await page.typeInto('[contenteditable=true]', 'split the work')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    const isFirst = (r) => seen(r, 'split the work') && Array.isArray(r.tools)
    for (let i = 0; i < 300 && !(existsSync(log) && requests().some(isFirst)); i++) await new Promise((r) => setTimeout(r, 100))
    const first = requests().find(isFirst)
    assert.ok(first, 'the model never got the first turn')
    for (const tool of ['subagent', 'subagent_fork', 'wait_agent', 'send_message', 'list_agents', 'enter_worktree']) {
      assert.ok(toolNames(first).includes(tool), `Build mode did not offer ${tool}`)
    }
    // Agent teamwork costs more tokens; upstream leaves it off until the user turns it on.
    assert.ok(!toolNames(first).includes('team_task_create'), 'agent teamwork should start off')
    assert.ok(!toolNames(first).includes('user_services'), 'user_services belongs to Debug mode only')
    await page.waitFor('document.body.innerText.includes("LEAD-DONE-CANARY")', { what: 'the lead to finish after both subagents', timeoutMs: 90_000 })
    for (const x of ['a', 'b']) {
      assert.equal(readFileSync(join(proj, `.agents/worktrees/part-${x}/part.txt`), 'utf8'), `${x}\n`, `subagent ${x} wrote outside its worktree`)
    }
    assert.ok(!existsSync(join(proj, 'part.txt')), 'a subagent wrote into the main checkout')
    const worktrees = execFileSync('git', ['worktree', 'list'], { cwd: proj, encoding: 'utf8' })
    assert.match(worktrees, /\[part-a\]/)
    assert.match(worktrees, /\[part-b\]/)

    // The user turns teamwork on in the model menu's Agent teamwork pane; the next turn gets the shared task board.
    await page.waitFor('![...document.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === "Stop generating")', { what: 'the turn to end' })
    assert.ok(await page.evaluate(clickExpr('Select model')))
    await page.waitFor(clickExpr('Agent teamwork'), { what: 'the Agent teamwork row in the model menu' })
    const toggle = `(() => { const s = [...document.querySelectorAll('[role=switch],input[type=checkbox]')].find((e) => ((e.getAttribute('aria-label') || '') + ' ' + (e.closest('label')?.innerText || '')).includes('Enable agent teamwork')); if (!s || s.disabled) return false; s.click(); return true })()`
    try {
      await page.waitFor(toggle, { what: 'the agent teamwork switch', timeoutMs: 15_000 })
    } catch (error) {
      throw new Error(`${error.message}\nvisible: ${(await page.evaluate('document.body.innerText')).slice(-1200)}`)
    }
    await page.press('Escape')
    await page.typeInto('[contenteditable=true]', 'team check')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("TEAM-CHECKED")', { what: 'the reply with teamwork on' })
    const later = agentRequestForPrompt(requests(), 'team check', { last: true })
    assert.ok(toolNames(later).includes('team_task_create'), 'turning on agent teamwork did not add the task board')
    await page.waitFor('document.body.innerText.includes("Build mode teamwork")', { what: 'the revised session title' })
    assert.ok(!(await page.evaluate('document.body.innerText')).includes('{"currentTitle"'), 'title provider leaked raw JSON into the UI')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})

test('app: Agent accounts manages Cursor securely', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES })
  const actions = join(h.home, 'account-actions.jsonl')
  const cursorLog = join(h.home, 'cursor.jsonl')
  const bin = join(h.home, 'fake-cursor-bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'cursor-agent'), readFileSync(resolve(import.meta.dirname, '../support/fake-cursor-agent.cjs')), { mode: 0o755 })
  const env = h.env({ PATH: `${bin}:${process.env.PATH}`, AGENT_ACCOUNTS_ACTIONS: actions, FAKE_CURSOR_LOG: cursorLog })
  delete env.DISPLAY
  const command = [electronBin, resolve(import.meta.dirname, '../support/agent-accounts-window.mjs')]
  const app = await launchApp({ env, command, checkout: true })
  const settingsPath = join(h.home, '.config/dsh-linux/settings.json')
  const saved = () => existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')).cursorDelegation : undefined
  let page
  try {
    page = await app.attach((url) => url.startsWith('file://') && !url.includes('attacker=1'), 10_000)
    await page.waitFor('document.body.innerText.includes("Signed in")', { what: 'Cursor signed-in status' })
    assert.equal(await page.evaluate('document.querySelector("#enabled").checked'), false)
    assert.equal(saved(), undefined)

    await page.evaluate('document.querySelector("#enabled").click()')
    await page.waitFor('document.querySelector("#result").textContent.includes("Delegation setting saved")', { what: 'delegation enabled' })
    assert.equal(saved(), true)
    assert.deepEqual(readJsonl(actions).filter((entry) => entry.type === 'restart'), [{ type: 'restart', enabled: true }])

    // The saved message appears before the status refresh re-enables the checkbox;
    // a click while it is disabled is dropped.
    await page.evaluate('document.querySelector("#result").textContent = ""')
    await page.waitFor('(() => { const box = document.querySelector("#enabled"); if (box.disabled) return false; box.click(); return true })()', { what: 'the delegation checkbox to re-enable' })
    await page.waitFor('document.querySelector("#result").textContent.includes("Delegation setting saved")', { what: 'delegation disabled' })
    assert.equal(saved(), false)
    assert.deepEqual(readJsonl(actions).filter((entry) => entry.type === 'restart'), [{ type: 'restart', enabled: true }, { type: 'restart', enabled: false }])

    await page.waitFor('!document.querySelector("#test").disabled', { what: 'smoke button to re-enable after saving' })
    await page.evaluate('document.querySelector("#result").textContent = ""; document.querySelector("#test").click()')
    await page.waitFor('document.querySelector("#result").textContent.includes("Cursor ACP test passed")', { what: 'successful ACP smoke test' })
    const launch = readJsonl(cursorLog).find((entry) => entry.type === 'argv' && entry.argv.includes('acp'))
    assert.deepEqual(launch.argv, ['--mode', 'ask', '--disable-project-configs', 'acp'])

    await page.evaluate('document.querySelector("#result").textContent = ""; document.querySelector("#usage").click()')
    await page.waitFor('document.querySelector("#result").textContent.includes("Usage opened")', { what: 'usage link opened' })
    assert.deepEqual(readJsonl(actions).filter((entry) => entry.type === 'open'), [{ type: 'open', url: 'https://cursor.com/dashboard/spending' }])

    const attacker = await app.attach((url) => url.startsWith('file://') && url.includes('attacker=1'))
    const refused = await attacker.evaluate('Promise.all([window.dshAgentAccounts.setEnabled(true), window.dshAgentAccounts.test(), window.dshAgentAccounts.openUsage()])')
    assert.ok(refused.every((result) => result.ok === false), JSON.stringify(refused))
    assert.equal(saved(), false)
    assert.equal(readJsonl(actions).filter((entry) => entry.type === 'open').length, 1)
    assert.equal(readJsonl(cursorLog).filter((entry) => entry.type === 'argv' && entry.argv.includes('acp')).length, 1)
  } catch (error) {
    const visible = page ? (await page.evaluate('document.body.innerText')).slice(-1600) : 'no accounts page'
    const child = existsSync(cursorLog) ? readFileSync(cursorLog, 'utf8').slice(-2500) : 'cursor never logged'
    throw new Error(`${error.message}\nvisible: ${visible}\napp: ${app.output().slice(-3000)}\ncursor: ${child}`)
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: Agent accounts usage opens through the desktop portal for a Snap browser', { skip }, async (t) => {
  const portal = await startPortalFixture()
  t.after(() => portal.close())
  const h = makeHome({ bundles: BUNDLES })
  const actions = join(h.home, 'account-actions.jsonl')
  const cursorLog = join(h.home, 'cursor.jsonl')
  const bin = join(h.home, 'fake-cursor-bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'cursor-agent'), readFileSync(resolve(import.meta.dirname, '../support/fake-cursor-agent.cjs')), { mode: 0o755 })
  // Count attempts even when Snap would silently refuse to open the URL.
  writeFileSync(join(bin, 'xdg-open'), `#!${process.execPath}\nconst fs = require('node:fs')\nfs.appendFileSync(${JSON.stringify(actions)}, JSON.stringify({ type: 'direct', args: process.argv.slice(2) }) + '\\n')\nif (fs.readFileSync('/proc/self/status', 'utf8').includes('NoNewPrivs:\\t1')) process.exit(0)\n`, { mode: 0o755 })
  const env = h.env({
    PATH: `${bin}:${process.env.PATH}`, AGENT_ACCOUNTS_ACTIONS: actions,
    AGENT_ACCOUNTS_REAL_OPENER: '1', FAKE_CURSOR_LOG: cursorLog,
    AGENT_ACCOUNTS_BUS_ADDRESS: portal.env.DBUS_SESSION_BUS_ADDRESS,
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/dsh-accounts-test-bus',
  })
  delete env.DISPLAY
  const command = [electronBin, resolve(import.meta.dirname, '../support/agent-accounts-window.mjs')]
  const app = await launchApp({ env, command, checkout: true })
  try {
    const page = await app.attach((url) => url.startsWith('file://') && !url.includes('attacker=1'), 10_000)
    await page.waitFor('document.body.innerText.includes("Signed in")', { what: 'Cursor signed-in status' })
    await page.evaluate('document.querySelector("#usage").click()')
    const request = await portal.nextRequest()
    assertPortalRequest(request, 'https://cursor.com/dashboard/spending')
    portal.reply(request)
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(await page.evaluate('document.querySelector("#usage").disabled'), true)
    assert.equal(await page.evaluate('document.querySelector("#result").textContent'), 'Opening usage…')
    assert.equal(await page.evaluate('document.querySelector("#result").textContent.includes("Usage opened")'), false)
    assert.equal(await portal.isConnected(request.sender), true)
    portal.respond(request)
    await page.waitFor('document.querySelector("#result").textContent.includes("Usage opened")', { what: 'usage link opened' })
    assert.equal(await page.evaluate('document.querySelector("#usage").disabled'), false)
    await portal.waitForDisconnect(request.sender)
    assert.equal(portal.requests.length, 1)
    assert.equal(readJsonl(actions).filter((entry) => entry.type === 'direct').length, 0, 'the Snap-blocked direct opener must not be used')

    for (const [code, message] of [[1, 'Desktop portal request cancelled'], [2, 'Desktop portal did not open the link']]) {
      await page.evaluate('document.querySelector("#usage").click()')
      const next = await portal.nextRequest()
      assert.equal(await page.evaluate('document.querySelector("#result").textContent'), 'Opening usage…')
      portal.reply(next)
      portal.respond(next, { code })
      await page.waitFor(`document.querySelector('#result').textContent.includes(${JSON.stringify(message)})`, { what: 'portal outcome shown' })
      assert.equal(await page.evaluate('document.querySelector("#usage").disabled'), false)
      await portal.waitForDisconnect(next.sender)
    }
    portal.setMode('no-reply')
    await page.evaluate('document.querySelector("#result").textContent = ""; document.querySelector("#usage").click()')
    await page.waitFor('document.querySelector("#result").textContent.includes("Desktop portal timed out")', { what: 'usage timeout error', timeoutMs: PORTAL_TIMEOUT_MS + 3000 })
    assert.equal(await page.evaluate('document.querySelector("#usage").disabled'), false)
    assert.deepEqual(readJsonl(actions).filter((entry) => entry.type === 'open-error'), [
      { type: 'open-error', message: 'Desktop portal request cancelled' },
      { type: 'open-error', message: 'Desktop portal did not open the link' },
      { type: 'open-error', message: PORTAL_TIMEOUT_MESSAGE },
    ])
    assert.equal(portal.requests.length, 4, 'each usage click must send only one portal request')
    await portal.waitForDisconnect(portal.requests.at(-1).sender)
    assert.equal(readJsonl(actions).filter((entry) => entry.type === 'direct').length, 0)
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: Teamwork preset enables shared tasks only for that preset', { skip }, async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'dsh-teamwork-preset-')), 'llm.jsonl')
  const llm = await startMockLlm({ log, rules: [
    { when: 'preset build switch check', reply: { text: 'PRESET-BUILD-SWITCH-CHECKED' } },
    { when: 'preset team check', reply: { text: 'PRESET-TEAM-CHECKED' } },
    { when: 'preset build check', reply: { text: 'PRESET-BUILD-CHECKED' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  const requests = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
  const requestFor = (prompt) => agentRequestForPrompt(requests(), prompt)
  const names = (request) => request.tools.map((tool) => tool.function.name)
  const chooseMode = async (current, next) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    const actual = await page.waitFor(`[...document.querySelectorAll('button')].map((b) => b.innerText.trim()).find((text) => ['Build', 'Teamwork'].includes(text))`, { what: 'the preset button' })
    if (actual === next) return
    current = actual
    await page.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(current)}); if (!b) return false; b.click(); return true })()`)
    await page.waitFor(clickExpr(next), { what: `${next} in the preset menu` }).catch(async (error) => {
      throw new Error(`${error.message}\nvisible: ${(await page.evaluate('document.body.innerText')).slice(-1600)}`)
    })
    assert.ok(await page.evaluate(clickExpr(next)))
    await page.press('Escape')
    await new Promise((resolve) => setTimeout(resolve, 300))
    await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === ${JSON.stringify(next)})`, { what: `${next} selected` })
  }
  let page
  try {
    page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await chooseMode('Build', 'Teamwork')
    await chooseMode('Teamwork', 'Build')
    await page.typeInto('[contenteditable=true]', 'preset build switch check')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("PRESET-BUILD-SWITCH-CHECKED")', { what: 'the Teamwork-to-Build response' })
    assert.ok(!names(requestFor('preset build switch check')).includes('team_task_create'), 'switching back to Build left task tools enabled')

    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${conversationShows('PRESET-BUILD-SWITCH-CHECKED')}`, { what: 'a fresh Teamwork session' })
    await chooseMode('Build', 'Teamwork')
    await page.typeInto('[contenteditable=true]', 'preset team check')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("PRESET-TEAM-CHECKED")', { what: 'the Teamwork response' })
    assert.ok(names(requestFor('preset team check')).includes('team_task_create'), `Teamwork did not include task tools on its first step\n${readFileSync(join(h.home, '.local/state/dsh-linux/dsh.log'), 'utf8').slice(-4000)}`)

    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${conversationShows('PRESET-TEAM-CHECKED')}`, { what: 'a fresh Build session' })
    await chooseMode('Teamwork', 'Build')
    await page.typeInto('[contenteditable=true]', 'preset build check')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("PRESET-BUILD-CHECKED")', { what: 'the Build response' })
    assert.ok(!names(requestFor('preset build check')).includes('team_task_create'), 'Build enabled task tools without an explicit Teamwork selection')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
    rmSync(join(log, '..'), { recursive: true, force: true })
  }
})

test('app: Agent accounts restores controls after an IPC rejection', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES })
  const bin = join(h.home, 'fake-cursor-bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'cursor-agent'), readFileSync(resolve(import.meta.dirname, '../support/fake-cursor-agent.cjs')), { mode: 0o755 })
  const env = h.env({ PATH: `${bin}:${process.env.PATH}`, AGENT_ACCOUNTS_IPC_REJECT: '1' })
  delete env.DISPLAY
  const command = [electronBin, resolve(import.meta.dirname, '../support/agent-accounts-window.mjs')]
  const app = await launchApp({ env, command, checkout: true })
  try {
    const page = await app.attach((url) => url.startsWith('file://') && !url.includes('attacker=1'), 10_000)
    await page.waitFor('document.body.innerText.includes("Signed in")', { what: 'Cursor signed-in status' })
    await page.evaluate('document.querySelector("#enabled").click()')
    await page.waitFor('document.querySelector("#result").textContent.includes("ipc failed")', { what: 'IPC error to be shown', timeoutMs: 5000 })
    await page.waitFor('!document.querySelector("#enabled").disabled && !document.querySelector("#test").disabled', { what: 'controls to recover after the IPC error' })
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: Agent accounts reports a persisted setting when restart fails', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES })
  const bin = join(h.home, 'fake-cursor-bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'cursor-agent'), readFileSync(resolve(import.meta.dirname, '../support/fake-cursor-agent.cjs')), { mode: 0o755 })
  const env = h.env({ PATH: `${bin}:${process.env.PATH}`, AGENT_ACCOUNTS_RESTART_REJECT: '1' })
  delete env.DISPLAY
  const command = [electronBin, resolve(import.meta.dirname, '../support/agent-accounts-window.mjs')]
  const app = await launchApp({ env, command, checkout: true })
  try {
    const page = await app.attach((url) => url.startsWith('file://') && !url.includes('attacker=1'), 10_000)
    await page.waitFor('document.body.innerText.includes("Signed in")', { what: 'Cursor signed-in status' })
    await page.evaluate('document.querySelector("#enabled").click()')
    await page.waitFor('document.querySelector("#result").textContent.includes("Setting saved, but restart failed")', { what: 'restart failure warning' })
    assert.equal(await page.evaluate('document.querySelector("#enabled").checked'), true)
    const settings = JSON.parse(readFileSync(join(h.home, '.config/dsh-linux/settings.json'), 'utf8'))
    assert.equal(settings.cursorDelegation, true)
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: Agent accounts allows opting out after Cursor signs out', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES })
  const actions = join(h.home, 'account-actions.jsonl')
  const bin = join(h.home, 'fake-cursor-bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'cursor-agent'), readFileSync(resolve(import.meta.dirname, '../support/fake-cursor-agent.cjs')), { mode: 0o755 })
  const settingsPath = join(h.home, '.config/dsh-linux/settings.json')
  mkdirSync(join(settingsPath, '..'), { recursive: true })
  writeFileSync(settingsPath, JSON.stringify({ cursorDelegation: true }))
  const env = h.env({ PATH: `${bin}:${process.env.PATH}`, AGENT_ACCOUNTS_ACTIONS: actions, FAKE_CURSOR_AUTH: 'false' })
  delete env.DISPLAY
  const command = [electronBin, resolve(import.meta.dirname, '../support/agent-accounts-window.mjs')]
  const app = await launchApp({ env, command, checkout: true })
  try {
    const page = await app.attach((url) => url.startsWith('file://') && !url.includes('attacker=1'), 10_000)
    await page.waitFor('document.body.innerText.includes("Signed out")', { what: 'signed-out Cursor status' })
    assert.equal(await page.evaluate('document.querySelector("#enabled").checked'), true)
    assert.equal(await page.evaluate('document.querySelector("#enabled").disabled'), false, 'an enabled delegation must remain opt-out-able')
    await page.evaluate('document.querySelector("#enabled").click()')
    await page.waitFor('document.querySelector("#result").textContent.includes("Delegation setting saved")', { what: 'delegation disabled after sign-out' })
    assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).cursorDelegation, false)
    const calls = readFileSync(actions, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.deepEqual(calls, [{ type: 'restart', enabled: false }])
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: Cursor delegation uses Ask ACP and rejects permission', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  const log = join(h.home, 'llm.jsonl')
  const cursorLog = join(h.home, 'cursor.jsonl')
  let waits = 0
  const llm = await startMockLlm({ log, rules: [
    { when: 'delegate to Cursor', reply: { tool: 'subagent_cursor', args: { name: 'cursor-check', description: 'Read-only Cursor check', prompt: 'TRIGGER_PERMISSION and return the canary' } } },
    { when: (text) => text.includes('CURSOR-ACP-CANARY'), reply: { text: 'CURSOR-DELEGATION-DONE' } },
    { when: 'Generate the session title', reply: { text: 'Cursor delegation test' } },
    { when: () => waits++ < 20, reply: { tool: 'wait_agent', args: { timeout_ms: 10000 } } },
  ] })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch(llm.url)}\n`)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, cursorDelegation: true }))
  const bin = join(h.home, 'fake-cursor-bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'cursor-agent'), readFileSync(resolve(import.meta.dirname, '../support/fake-cursor-agent.cjs')), { mode: 0o755 })
  const env = { ...h.env(), PATH: `${bin}:${fakeZenity(h)}`, FAKE_CURSOR_LOG: cursorLog, DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  let page
  try {
    page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'delegate to Cursor')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("CURSOR-DELEGATION-DONE")', { what: 'Cursor ACP delegation to finish', timeoutMs: 90_000 })
    const first = agentRequestForPrompt(readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)), 'delegate to Cursor')
    assert.ok(first.tools.some((tool) => tool.function.name === 'subagent_cursor'), 'Build did not offer subagent_cursor')
    assert.match(JSON.stringify(first.messages), /Cursor delegation uses read-only Ask mode/, 'the model was not told Cursor is read-only')
    const calls = readFileSync(cursorLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const launch = calls.find((entry) => entry.type === 'argv' && entry.argv.includes('acp'))
    assert.deepEqual(launch.argv, ['--mode', 'ask', '--disable-project-configs', 'acp'])
    const setMode = calls.find((entry) => entry.type === 'receive' && entry.value.method === 'session/set_mode')
    assert.equal(setMode.value.params.modeId, 'ask')
    const prompt = calls.find((entry) => entry.type === 'receive' && entry.value.method === 'session/prompt')
    assert.ok(JSON.stringify(prompt.value.params.prompt).includes('TRIGGER_PERMISSION'))
    assert.equal(calls.find((entry) => entry.type === 'permissionDenied').denied, true)
  } catch (error) {
    const visible = page ? (await page.evaluate('document.body.innerText')).slice(-1600) : 'no page'
    const child = existsSync(cursorLog) ? readFileSync(cursorLog, 'utf8').slice(-3000) : 'cursor never logged'
    const parent = existsSync(log) ? readFileSync(log, 'utf8').slice(-2000) : 'model never logged'
    const hostLog = join(h.home, '.local/state/dsh-linux/dsh.log')
    const host = existsSync(hostLog) ? readFileSync(hostLog, 'utf8').slice(-5000) : 'no host log'
    throw new Error(`${error.message}\nvisible: ${visible}\napp: ${app.output().slice(-1600)}\nhost: ${host}\ncursor: ${child}\nparent: ${parent}`)
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})

test('app: Debug mode reads the user\'s own services through user_services, with a fixed read-only command', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  const log = join(h.home, 'llm.jsonl')
  const llm = await startMockLlm({ log, rules: [
    { when: 'TIMERS-CANARY', reply: { text: 'UNITS-DONE' } },
    { when: 'why did my backup not run', reply: { tool: 'user_services', args: { action: 'timers' } } },
  ] })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch(llm.url)}\n`)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  // A stand-in systemctl, first on PATH: answers list-timers and records it; dsh's
  // own calls (it runs commands in systemd scopes) go to the real one.
  const argvLog = join(h.home, 'systemctl.json')
  writeFileSync(join(h.home, 'bin/systemctl'), [
    `#!${process.execPath}`,
    'const args = process.argv.slice(2)',
    "if (!args.includes('list-timers')) process.exit(require('node:child_process').spawnSync('/usr/bin/systemctl', args, { stdio: 'inherit' }).status ?? 1)",
    `require('node:fs').appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(args) + '\\n')`,
    "process.stdout.write('NEXT LEFT LAST PASSED UNIT\\n- - - - backup.timer TIMERS-CANARY\\n')",
  ].join('\n'), { mode: 0o755 })
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.waitFor(clickExpr('Build'), { what: 'the mode picker' })
    await page.waitFor(`(() => { const o = [...document.querySelectorAll('[role=menuitem],[role=option],[role=menuitemradio]')].find((e) => e.innerText.trim().startsWith('Debug')); if (!o) return false; o.click(); return true })()`, { what: 'the Debug mode' })
    await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Debug')`, { what: 'Debug as the current mode' })
    await page.typeInto('[contenteditable=true]', 'why did my backup not run')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    const isFirst = (r) => JSON.stringify(r.messages).includes('why did my backup not run') && Array.isArray(r.tools)
    const requests = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
    for (let i = 0; i < 300 && !requests().some(isFirst); i++) await new Promise((r) => setTimeout(r, 100))
    const first = requests().find(isFirst)
    assert.ok(first, 'the model never got the first turn')
    assert.ok(first.tools.some((t) => t.function.name === 'user_services'), 'Debug mode did not offer user_services')
    assert.match(JSON.stringify(first.messages), /journalctl -k/, 'the Debug instructions should name the shell commands that work')
    await page.waitFor('document.body.innerText.includes("UNITS-DONE")', { what: 'the answer after reading the timers' })
    assert.deepEqual(readFileSync(argvLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)), [['--user', 'list-timers', '--all', '--no-pager']])
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})

test('app: Research mode carries the research method and says when web search is missing', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  const log = join(h.home, 'llm.jsonl')
  const llm = await startMockLlm({ log, rules: [{ when: 'which release added', reply: { text: 'RESEARCH-DONE' } }] })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch(llm.url)}\n`)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.waitFor(clickExpr('Build'), { what: 'the mode picker' })
    await page.waitFor(`(() => { const o = [...document.querySelectorAll('[role=menuitem],[role=option],[role=menuitemradio]')].find((e) => e.innerText.trim().startsWith('Research')); if (!o) return false; o.click(); return true })()`, { what: 'the Research mode' })
    await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Research')`, { what: 'Research as the current mode' })
    await page.typeInto('[contenteditable=true]', 'which release added this flag')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("RESEARCH-DONE")', { what: 'the answer' })
    const first = agentRequestForPrompt(readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)), 'which release added')
    const tools = first.tools.map((t) => t.function.name)
    assert.ok(tools.includes('web_fetch'), 'Research mode did not offer web_fetch')
    // The mock provider is not DeepSeek and there is no DeepSeek key, so dsh
    // withholds web_search: the case the persona's fallback is for.
    assert.ok(!tools.includes('web_search'), 'web_search should be withheld without a DeepSeek credential')
    const messages = JSON.stringify(first.messages)
    assert.match(messages, /primary sources/, 'the Research instructions should carry the method')
    assert.match(messages, /DeepSeek API key/, 'the Research instructions should say how to get web search')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})
