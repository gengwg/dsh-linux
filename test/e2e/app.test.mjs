// End-to-end through the real desktop app: Electron under Xvfb, the official
// dsh web UI, our bundle, a scripted model, driven over CDP like a user would.
import { createServer } from 'node:net'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { launchApp, attach, electronBin, appMainPid, MODIFIERS, ARROW_KEY_CODES } from '../support/cdp.mjs'
import { startMockLlm, agentRequestForPrompt, mainAgentRequests } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch, vendorEngram, approveImports, fakeClaudePlugins, fakeSsh, runtimeDir } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, dismissNotice, openWorkspace, UI } from '../support/app-ui.mjs'
import { PORTAL_TIMEOUT_MESSAGE, PORTAL_TIMEOUT_MS } from '../../shell/src/external-link.js'
import { startPortalFixture } from '../support/desktop-portal.mjs'
import { startPluginIndex, FIXTURE_INDEX_TITLE, FIXTURE_PLUGIN } from '../support/plugin-market.mjs'
import { assertProcessStopped } from '../support/process.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle', '@deepseek-ai/dsh-experimental-session-titles-bundle', '@deepseek-ai/dsh-experimental-session-search']
const DEFAULT_PLUGIN_INDEX_URL = 'https://raw.githubusercontent.com/gengwg/dsh-linux/main/packaging/plugin-index.json'
const offerRecordPath = (dir) => join(dir, '.plugin-market-default.json')
const fixture = resolve(import.meta.dirname, '../support/mcp-fixture.mjs')
const have = (b) => spawnSync('sh', ['-c', `command -v ${b}`]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron')))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
// The app under test: the checkout by default, or an installed binary.
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined

test('app: chat in a workspace, sandboxed command runs, connector write waits for Allow', { skip }, async () => {
  const llmLog = join(mkdtempSync(join(tmpdir(), 'dsh-app-llm-')), 'llm.jsonl')
  const llm = await startMockLlm({ log: llmLog, rules: [
    { when: 'please make the file', reply: { tool: 'bash', args: { description: 'write inside', command: 'echo inside > inside.txt && usertool' } } },
    { when: 'INSIDE-DONE', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'all done' } } },
    { when: 'SENT', reply: { text: 'ALL-DONE-CANARY' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: {
    'proj/README.md': 'hello\n',
    '.claude.json': JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] } } }),
  } })
  // A real repository with a commit: the worktree option needs a branch to start from.
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'first']]) {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: join(h.home, 'proj'), stdio: 'ignore' })
  }
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, mcpImports: await approveImports(h, ['fixture']) }))
  mkdirSync(join(h.home, '.claude/plugins'), { recursive: true })
  fakeClaudePlugins(h.home)
  // A tool in ~/.local/bin, which a desktop launch does not have on PATH: the
  // model's command calls it, and the next step waits for what it prints.
  mkdirSync(join(h.home, '.local/bin'), { recursive: true })
  writeFileSync(join(h.home, '.local/bin/usertool'), '#!/bin/sh\necho INSIDE-DONE\n', { mode: 0o755 })
  const fixtureLog = join(h.home, 'fixture.jsonl')
  const env = { ...h.env(), PATH: fakeZenity(h), FIXTURE_LOG: fixtureLog, DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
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

    await page.typeInto('[contenteditable=true]', 'please make the file')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("Allow once")', { what: 'the approval card' })
    assert.ok(existsSync(join(h.home, 'proj/inside.txt')), 'the workspace write should have run without asking')
    const card = await page.evaluate('document.body.innerText')
    assert.match(card, /Connector "fixture" wants to run send_message/)
    assert.match(card, /boss@example\.com/)
    assert.ok(!existsSync(fixtureLog), 'nothing may reach the connector before approval')

    // A new approval takes focus once, where dsh's own Enter allows once.
    await page.waitFor(`!!document.activeElement?.hasAttribute('data-approval-scroll')`, { what: 'automatic focus on the approval card', timeoutMs: 5_000 })
    await page.press('Enter')
    await page.waitFor('document.body.innerText.includes("ALL-DONE-CANARY")', { what: 'the final answer' })
    const calls = readFileSync(fixtureLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(calls, [{ tool: 'send_message', args: { to: 'boss@example.com', text: 'all done' } }])
    // The Build mode's session saw the enabled Claude Code plugin's skills, and only those.
    const first = JSON.stringify(agentRequestForPrompt(readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line)), 'please make the file'))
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
    await page.waitFor('document.body.innerText.includes("Allow once")', { what: 'the approval card' })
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
    assert.ok(await page.evaluate(clickExpr('Allow once')))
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
    `fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n')`,
    "if (args[0] === 'auth') process.exit(0)",
    "if (args[0] === 'api' && args[1] === 'graphql' && args.some((a) => a.includes('pullRequests(headRefName:'))) {",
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
      .filter((a) => a[0] === 'api' && a.some((x) => x.includes('pullRequests(headRefName:')))
    for (let i = 0; i < 300 && !lookups().length; i++) await new Promise((r) => setTimeout(r, 100))
    const calls = existsSync(ghLog) ? readFileSync(ghLog, 'utf8') : ''
    assert.ok(lookups().length, `the panel never asked gh for the session branch's pull request\ngh calls: ${calls.slice(0, 1200) || 'none'}`)
    const [lookup] = lookups()
    for (const want of ['github.com', 'owner=octo', 'name=demo', 'branch=fix-login']) assert.ok(lookup.includes(want), `head lookup lacks ${want}: ${JSON.stringify(lookup).slice(0, 400)}`)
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
    for (const tool of ['subagent', 'subagent_fork', 'workflow', 'wait_agent', 'send_message', 'list_agents', 'enter_worktree']) {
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
    const actual = await page.evaluate(`[...document.querySelectorAll('button')].map((b) => b.innerText.trim()).find((text) => ['Build', 'Teamwork'].includes(text))`)
    if (actual === next) return
    current = actual || current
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
    await page.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'a fresh Teamwork session' })
    await chooseMode('Build', 'Teamwork')
    await page.typeInto('[contenteditable=true]', 'preset team check')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("PRESET-TEAM-CHECKED")', { what: 'the Teamwork response' })
    assert.ok(names(requestFor('preset team check')).includes('team_task_create'), `Teamwork did not include task tools on its first step\n${readFileSync(join(h.home, '.local/state/dsh-linux/dsh.log'), 'utf8').slice(-4000)}`)

    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'a fresh Build session' })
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

const keyringSeed = [
  'mkdir -p "$XDG_DATA_HOME/keyrings"',
  'printf "[keyring]\\ndisplay-name=Login\\nctime=0\\nmtime=0\\nlock-on-idle=false\\nlock-after=false\\n" > "$XDG_DATA_HOME/keyrings/login.keyring"',
  'echo login > "$XDG_DATA_HOME/keyrings/default"',
  'printf "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1',
  'echo "$DBUS_SESSION_BUS_ADDRESS" > "$HOME/bus-address"',
  'exec "$@"',
].join('; ')

test('app: Ctrl+N starts a new session, also from the message box', { skip }, async () => {
  const llm = await startMockLlm({ rules: [
    { when: 'first message', reply: { text: 'FIRST-REPLY-CANARY' } },
    { when: 'second message', reply: { text: 'SECOND-REPLY-CANARY' } },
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
    await page.typeInto('[contenteditable=true]', 'first message')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("FIRST-REPLY-CANARY")', { what: 'the first reply' })
    await page.evaluate(`document.querySelector('[contenteditable=true]').focus()`)
    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    // The sidebar row keeps the first session's title; the conversation itself must be empty.
    await page.waitFor(`![...document.querySelectorAll('body *')].some((n) => n.children.length === 0 && n.textContent.includes('FIRST-REPLY-CANARY') && !n.closest('[role=treeitem]'))`, { what: 'a fresh conversation', timeoutMs: 10_000 })
    await page.typeInto('[contenteditable=true]', 'second message')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("SECOND-REPLY-CANARY")', { what: 'the second reply' })
    // dsh's own session list: two sessions, not one with both messages.
    const sessions = JSON.parse(await page.evaluate(`(async () => {
      const r = await fetch('api/session/list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'probe', method: 'session/list', payload: { args: { _request: {} } } }) })
      return JSON.stringify((await r.json()).result.value.items.filter((s) => !s.blank).length)
    })()`))
    assert.equal(sessions, 2, 'Ctrl+N should have started a second session')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})

// dsh's own strings, in English and in Chinese: the keys must work in both.
const KEY_UI = {
  en: { env: { LANG: 'en_US.UTF-8', LANGUAGE: 'en_US' }, search: 'Search session names', settings: 'Settings', newSession: 'New session' },
  zh: { env: { LANG: 'zh_CN.UTF-8', LANGUAGE: 'zh_CN' }, search: '搜索会话名称', settings: '设置', newSession: '新建会话' },
}

for (const [lang, ui] of Object.entries(KEY_UI)) test(`app (${lang}): desktop keys work on Linux: Ctrl+B, Ctrl+K, Ctrl+O, Ctrl+, and Ctrl+N`, { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), ...ui.env, PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  // Count workspace pickers: openWorkspace uses one, Ctrl+O must open another.
  const calls = join(h.home, 'zenity-calls')
  writeFileSync(join(h.home, 'bin/zenity'), `#!/bin/sh\necho x >> "${calls}"\necho "${h.home}/proj"\n`)
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  const composer = `document.querySelector('[contenteditable=true]')`
  const toggleLabel = `document.querySelector('[data-sidebar-toggle]')?.getAttribute('aria-label')`
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page, UI[lang])
    const toggleOpen = await page.evaluate(toggleLabel)
    await page.typeInto('[contenteditable=true]', 'draft text')
    await page.evaluate(`${composer}.focus(); document.execCommand('selectAll')`)
    await page.press('b', { code: 'KeyB', keyCode: 66, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`${toggleLabel} !== ${JSON.stringify(toggleOpen)}`, { what: 'Ctrl+B to collapse the sidebar' })
    // The key belongs to the sidebar, not to bold text in the message box.
    assert.equal(await page.evaluate(`!!${composer}.querySelector('b,strong') || ${composer}.innerText.trim()`), 'draft text')
    await page.press('b', { code: 'KeyB', keyCode: 66, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`${toggleLabel} === ${JSON.stringify(toggleOpen)}`, { what: 'Ctrl+B to open the sidebar again' })

    await page.evaluate(`${composer}.focus()`)
    await page.press('k', { code: 'KeyK', keyCode: 75, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`document.activeElement?.getAttribute('placeholder') === ${JSON.stringify(ui.search)}`, { what: 'Ctrl+K to focus session search' })
    await page.press('Escape', { code: 'Escape', keyCode: 27 })

    const pickers = () => readFileSync(calls, 'utf8').trim().split('\n').length
    assert.equal(pickers(), 1)
    await page.evaluate(`${composer}.focus()`)
    await page.press('o', { code: 'KeyO', keyCode: 79, modifiers: MODIFIERS.CTRL })
    const deadline = Date.now() + 10_000
    while (pickers() < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200))
    assert.equal(pickers(), 2, 'Ctrl+O should open the workspace picker')

    // Ctrl+N's own test sends messages in English; here it only has to press the button.
    await page.evaluate(`(() => { window.__newSessionPressed = false; for (const b of document.querySelectorAll('button[aria-label=${JSON.stringify(ui.newSession)}]')) b.addEventListener('click', () => { window.__newSessionPressed = true }, true) })()`)
    await page.evaluate(`${composer}.focus()`)
    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor('window.__newSessionPressed === true', { what: 'Ctrl+N to press New session', timeoutMs: 5_000 })

    await page.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the composer' })
    await page.evaluate(`${composer}.focus()`)
    await page.press(',', { code: 'Comma', keyCode: 188, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`[...document.querySelectorAll('[role=dialog]')].some((d) => d.getClientRects().length && d.innerText.startsWith(${JSON.stringify(ui.settings)}))`, { what: 'Ctrl+, to open Settings' })
    // Inside a dialog the keys are left alone, so Ctrl+B does not fold the sidebar behind it.
    await page.waitFor(`document.activeElement?.closest('[role=dialog]') !== null`, { what: 'focus inside Settings' })
    await page.press('b', { code: 'KeyB', keyCode: 66, modifiers: MODIFIERS.CTRL })
    await new Promise((r) => setTimeout(r, 800))
    assert.equal(await page.evaluate(toggleLabel), toggleOpen)
  } finally {
    await app.kill()
    h.cleanup()
  }
})

// English labels are sufficient for this key-behavior test; KEY_UI covers localized desktop keys.
test('app: Alt arrows navigate sessions and workspaces in sidebar order', { skip }, async () => {
  const llm = await startMockLlm({ rules: [
    { when: 'first nav message', reply: { text: 'NAV-FIRST-REPLY' } },
    { when: 'second nav message', reply: { text: 'NAV-SECOND-REPLY' } },
    { when: 'third nav message', reply: { text: 'NAV-THIRD-REPLY' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: {
    'proj/README.md': 'first workspace\n',
    'other/README.md': 'second workspace\n',
  } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const path = fakeZenity(h)
  const chooser = join(h.home, 'chooser-path')
  writeFileSync(chooser, `${join(h.home, 'proj')}\n`)
  writeFileSync(join(h.home, 'bin/zenity'), `#!/bin/sh\ncat "${chooser}"\n`)
  // Isolate credentials from the real keyring and run under Xvfb, not the live display.
  const env = { ...h.env(), PATH: path, DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  const composer = `document.querySelector('[contenteditable=true]')`
  const { ALT, SHIFT } = MODIFIERS
  const NAV_MARKERS = ['NAV-FIRST-REPLY', 'NAV-SECOND-REPLY', 'NAV-THIRD-REPLY']
  let page
  const visible = (marker) => `[...document.querySelectorAll('[data-conversation-content] [data-chat-flow]')].some((root) => root.getClientRects().length > 0 && root.innerText.includes(${JSON.stringify(marker)}))`
  const current = async (present, absent) => {
    await page.waitFor(`${visible(present)} && !${visible(absent)}`, { what: `${present} to be the current conversation`, timeoutMs: 5_000 })
  }
  const send = async (text, marker) => {
    await page.typeInto('[contenteditable=true]', text)
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(visible(marker), { what: marker })
  }
  // Type and clear a sentinel so the key handler runs before checking the conversation is unchanged.
  const stays = async (present, absent) => {
    await current(present, absent)
    await page.typeInto('[contenteditable=true]', 'j')
    await page.waitFor(`${composer}.innerText.trim() === 'j'`, { what: 'the sentinel edit to be processed', timeoutMs: 5_000 })
    await page.evaluate(`${composer}.focus()`)
    await page.press('a', { code: 'KeyA', keyCode: 65, modifiers: MODIFIERS.CTRL })
    await page.press('Backspace', { code: 'Backspace', keyCode: 8 })
    await current(present, absent)
  }
  const visits = () => page.evaluate('JSON.stringify(window.__visited)')
  const pressArrow = (key, modifiers) => {
    const keyCode = ARROW_KEY_CODES[key]
    if (keyCode === undefined) throw new Error(`no key code for ${key}`)
    return page.press(key, { code: key, keyCode, modifiers })
  }
  const pressChord = (key) => pressArrow(key, ALT | SHIFT)
  try {
    page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await send('first nav message', 'NAV-FIRST-REPLY')
    await page.waitFor(`!!document.querySelector('[data-conversation-content] [data-chat-flow]')`, { what: 'conversation markup', timeoutMs: 5_000 })
    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${visible('NAV-FIRST-REPLY')}`, { what: 'a second blank session' })
    await send('second nav message', 'NAV-SECOND-REPLY')

    // Text in the composer is not a message in the current conversation.
    await page.typeInto('[contenteditable=true]', 'NAV-FIRST-REPLY')
    assert.equal(await page.evaluate(visible('NAV-FIRST-REPLY')), false, 'composer text must not count as conversation')
    await page.evaluate(`${composer}.focus()`)
    await page.press('a', { code: 'KeyA', keyCode: 65, modifiers: MODIFIERS.CTRL })
    await page.press('Backspace', { code: 'Backspace', keyCode: 8 })
    await page.waitFor(`${composer}.innerText.trim() === ''`, { what: 'the decoy draft to be cleared', timeoutMs: 5_000 })
    await page.evaluate(`window.__visited = ['NAV-SECOND-REPLY']; window.__visitFrame = false; window.__visitObserver = new MutationObserver(() => {
      if (window.__visitFrame) return
      window.__visitFrame = true
      requestAnimationFrame(() => {
        window.__visitFrame = false
        ${NAV_MARKERS.map((name) => `if (${visible(name)} && window.__visited.at(-1) !== ${JSON.stringify(name)}) window.__visited.push(${JSON.stringify(name)})`).join('\n')}
      })
    }); window.__visitObserver.observe(document.body, { subtree: true, childList: true })`)

    await page.evaluate(`${composer}.focus()`)
    await pressArrow('ArrowDown', ALT)
    await current('NAV-FIRST-REPLY', 'NAV-SECOND-REPLY')
    await page.waitFor(`window.__visited.includes('NAV-FIRST-REPLY')`, { what: 'the observer to record a positive navigation', timeoutMs: 5_000 })
    await pressArrow('ArrowUp', ALT)
    await current('NAV-SECOND-REPLY', 'NAV-FIRST-REPLY')
    await page.waitFor(`window.__visited.at(-1) === 'NAV-SECOND-REPLY'`, { what: 'the return navigation to be logged', timeoutMs: 5_000 })

    // No wrapping at the first or last session.
    const topVisits = await visits()
    await pressArrow('ArrowUp', ALT)
    await stays('NAV-SECOND-REPLY', 'NAV-FIRST-REPLY')
    assert.equal(await visits(), topVisits, 'Alt+Up at the first session must not wrap')
    await pressArrow('ArrowDown', ALT)
    await current('NAV-FIRST-REPLY', 'NAV-SECOND-REPLY')
    await page.waitFor(`window.__visited.at(-1) === 'NAV-FIRST-REPLY'`, { what: 'the older conversation to be logged', timeoutMs: 5_000 })
    const bottomVisits = await visits()
    await pressArrow('ArrowDown', ALT)
    await stays('NAV-FIRST-REPLY', 'NAV-SECOND-REPLY')
    assert.equal(await visits(), bottomVisits, 'Alt+Down at the last session must not wrap')

    // Add a second workspace and derive direction from the actual sidebar order.
    writeFileSync(chooser, `${join(h.home, 'other')}\n`)
    await page.press('o', { code: 'KeyO', keyCode: 79, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${visible('NAV-FIRST-REPLY')}`, { what: 'a blank session in the second workspace' })
    await send('proj third nav message', 'NAV-THIRD-REPLY')
    await page.waitFor(`document.querySelectorAll('[data-row-key^="workspace:"]').length > 0`, { what: 'workspace rows', timeoutMs: 5_000 })
    const workspaces = JSON.parse(await page.evaluate(`JSON.stringify([...document.querySelectorAll('[data-row-key^="workspace:"]')].map((row) => ({
      key: row.dataset.rowKey,
      title: (() => {
        const titles = [...row.querySelectorAll('*')].filter((el) => el.children.length === 0 && ['proj', 'other'].includes(el.textContent.trim())).map((el) => el.textContent.trim())
        return titles.length === 1 ? titles[0] : undefined
      })(),
    })))`))
    for (const row of workspaces) assert.ok(row.title, `workspace row ${row.key} must have exactly one title`)
    const other = workspaces.findIndex((row) => row.title === 'other')
    const proj = workspaces.findIndex((row) => row.title === 'proj')
    assert.ok(other >= 0 && proj >= 0 && other !== proj, `workspace rows: ${JSON.stringify(workspaces)}`)
    const toProj = other < proj ? 'ArrowDown' : 'ArrowUp'
    const toOther = toProj === 'ArrowDown' ? 'ArrowUp' : 'ArrowDown'
    await page.evaluate(`${composer}.focus()`)
    await pressChord(toProj)
    await current('NAV-SECOND-REPLY', 'NAV-THIRD-REPLY')
    await pressChord(toOther)
    await current('NAV-THIRD-REPLY', 'NAV-SECOND-REPLY')

    // A dialog owns its arrows: do not move the conversation behind it.
    await page.waitFor(`window.__visited.at(-1) === 'NAV-THIRD-REPLY'`, { what: 'the second workspace conversation to be logged', timeoutMs: 5_000 })
    const dialogVisits = await visits()
    assert.ok(await page.evaluate(clickExpr('Account menu')))
    await page.waitFor(clickExpr('Settings'), { what: 'the Settings menu item' })
    await page.waitFor(`document.activeElement?.closest('[role=dialog]') !== null`, { what: 'focus inside Settings' })
    await pressChord(toProj)
    await page.press('Escape', { code: 'Escape', keyCode: 27 })
    await stays('NAV-THIRD-REPLY', 'NAV-SECOND-REPLY')
    assert.equal(await visits(), dialogVisits, 'dialog navigation must not change the conversation')
  } finally {
    if (page) await page.evaluate('window.__visitObserver?.disconnect()').catch(() => {})
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})

test('app: with remote access set, Remote connection offers QR sign-in', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  // A fixed port behind an HTTPS origin, as `tailscale serve` provides; the
  // proxy itself is not needed for the page to offer the QR code.
  const port = await new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, remoteAccess: { port, publicUrl: 'https://box.tail.ts.net/' } }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    // The window stays on loopback, at the fixed port.
    const page = await app.attach((u) => u.startsWith(`http://127.0.0.1:${port}/`))
    // No workspace is needed. dsh offers its in-app folder browser rather than
    // the native chooser once a non-loopback host is trusted, by design.
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(UI.en.choose)})`, { what: 'the dsh web UI', timeoutMs: 90_000 })
    await dismissNotice(page)
    assert.ok(await page.evaluate(clickExpr('Account menu')))
    await page.waitFor(clickExpr('Settings'), { what: 'the Settings menu item' })
    await page.waitFor(clickExpr('Remote connection'), { what: 'the Remote connection section' })
    try {
      await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.innerText.includes('Create QR code') && !b.disabled)`, { what: 'the Create QR code button', timeoutMs: 15_000 })
    } catch (error) {
      throw new Error(`${error.message}\nvisible: ${(await page.evaluate('document.body.innerText')).slice(-1200)}`)
    }
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: typing while nothing has focus goes into the message box', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  const composerText = `document.querySelector('[contenteditable=true]').innerText.trim()`
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'draft')
    // Focus on the page itself, then on a sidebar button: typing still lands in the message box, after the draft.
    await page.evaluate('document.activeElement.blur()')
    await page.typeKeys('abc')
    await page.waitFor(`${composerText} === 'draftabc'`, { what: 'typing from the page to reach the message box' })
    await page.evaluate(`document.querySelector('button[aria-label="Add workspace"]').focus()`)
    await page.typeKeys('9z')
    await page.waitFor(`${composerText} === 'draftabc9z'`, { what: 'typing from a button to reach the message box' })
    // Typing in another field stays there.
    await page.evaluate(`document.querySelector('button[aria-label="Search sessions"]').click()`)
    await page.waitFor(`document.activeElement?.getAttribute('placeholder') === 'Search session names'`, { what: 'session search' })
    await page.typeKeys('qq')
    assert.equal(await page.evaluate('document.activeElement.value'), 'qq')
    assert.equal(await page.evaluate(composerText), 'draftabc9z')
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: with typeToFocus off, typing outside a text field stays out of the message box but Ctrl+V pastes into it', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, typeToFocus: false }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  const composerText = `document.querySelector('[contenteditable=true]').innerText.trim()`
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'draft')
    await page.evaluate('document.activeElement.blur()')
    await page.typeKeys('abc')
    assert.equal(await page.evaluate('document.activeElement === document.body'), true, 'focus stays on the page')
    assert.equal(await page.evaluate(composerText), 'draft')
    // Paste has no input-method problem, so it reaches the message box with the switch off.
    await page.evaluate(`navigator.clipboard.writeText('pasted')`)
    await page.press('v', { code: 'KeyV', keyCode: 86, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`${composerText} === 'draftpasted'`, { what: 'Ctrl+V from the page to paste into the message box', timeoutMs: 5_000 })
  } finally {
    await app.kill()
    h.cleanup()
  }
})

// A package upgrade rewrites every client bundle under the running app; dsh's
// development bundle polling then hot-swapped them all into the page and left it blank.
test('app: a client bundle changing on disk is not pushed into the open page', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const bundle = join(runtimeDir, 'node_modules/@deepseek-ai/dsh-api-gateway/lib/client.browser.js')
  const { atime, mtime } = statSync(bundle)
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    // The plugin events stream is an authenticated Remote stream the page cannot
    // read directly, so watch what the swap would do: reload or blank the page.
    await page.evaluate('window.__beforeTouch = true')
    const shown = await page.evaluate('document.body.innerText')
    utimesSync(bundle, new Date(), new Date())
    // Upstream's default poll is 500 ms; wait several of its intervals.
    await new Promise((r) => setTimeout(r, 2500))
    assert.equal(await page.evaluate('window.__beforeTouch === true'), true, 'the page reloaded after the bundle changed')
    assert.equal(await page.evaluate('document.body.innerText'), shown, 'the page changed after the bundle changed')
  } finally {
    utimesSync(bundle, atime, mtime)
    await app.kill()
    h.cleanup()
  }
})

test('app: first run, one pasted OpenRouter key, keyring, ready to chat', { skip: skip || !['secret-tool', 'dbus-run-session', 'gnome-keyring-daemon'].every(have) }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: {
    'proj/.git/HEAD': 'ref: refs/heads/main\n',
    '.claude/CLAUDE.md': '# my rules',
    '.claude.json': JSON.stringify({ mcpServers: { grafana: { command: 'mcp-grafana' } } }),
  } })
  // Private runtime dir; no GVFS, whose FUSE mount there outlives the session.
  const runtimeDir = join(h.home, 'run')
  mkdirSync(runtimeDir, { mode: 0o700 })
  const env = { ...h.env(), PATH: fakeZenity(h), XDG_RUNTIME_DIR: runtimeDir, MOCK_API_KEY: '', GIO_USE_VFS: 'local', GVFS_DISABLE_FUSE: '1', NO_AT_BRIDGE: '1' }
  for (const k of ['DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY']) delete env[k]
  const app = await launchApp({
    env, command: appCommand,
    wrap: ['dbus-run-session', '--', 'sh', '-c', keyringSeed, 'sh', 'xvfb-run', '-a', '-s', '-screen 0 1440x920x24'],
  })
  try {
    const setup = await app.attach((u) => u.endsWith('/ui/setup.html'))
    await setup.waitFor('document.getElementById("store").textContent.includes("keyring")', { what: 'keyring detected' })
    const text = await setup.evaluate('document.body.innerText')
    assert.match(text, /~\/\.claude\/CLAUDE\.md/)
    assert.match(text, /grafana/, 'MCP servers from other tools are offered')
    assert.equal(await setup.evaluate('document.querySelector("#mcp input").checked'), false, 'imports must be opt-in')
    assert.equal(await setup.evaluate('document.getElementById("gitlab-transport").value'), 'remote')
    await setup.evaluate('(() => { const select = document.getElementById("gitlab-transport"); select.value = "glab"; select.dispatchEvent(new Event("change")); return true })()')
    assert.equal(await setup.evaluate('document.getElementById("gitlab").hidden'), true)
    assert.equal(await setup.evaluate('document.getElementById("gitlab-glab-hint").hidden'), false)
    await setup.evaluate('(() => { const select = document.getElementById("gitlab-transport"); select.value = "remote"; select.dispatchEvent(new Event("change")); return true })()')
    assert.equal(await setup.evaluate('document.getElementById("gitlab").hidden'), false)
    // Upstream's thin scrollbar, and a bottom bar as wide as the window, not the column.
    assert.equal(await setup.evaluate('innerWidth - document.documentElement.clientWidth'), 5, 'the page scrollbar is not upstream\'s')
    const bar = JSON.parse(await setup.evaluate('JSON.stringify((({ left, right }) => ({ left, right, width: document.documentElement.clientWidth }))(document.querySelector(".actions").parentElement.getBoundingClientRect()))'))
    assert.deepEqual([bar.left, bar.right], [0, bar.width], 'the bottom bar stops short of the window edges')
    // No keys in ~/.dsh/.credentials.yaml here: the copy option must not show, not even as an empty box.
    assert.equal(await setup.evaluate('document.getElementById("legacy").getClientRects().length'), 0, 'the legacy-key option is visible with nothing to copy')
    await setup.typeInto('#key', 'sk-or-v1-0123456789abcdef0123')
    await setup.waitFor('document.getElementById("detected").textContent === "OpenRouter key"')
    await setup.typeInto('#grafana-url', 'https://acme.grafana.net/')
    await setup.typeInto('#grafana', 'glsa_test_0123456789abcdef0123456789')
    assert.ok(await setup.evaluate('(() => { document.getElementById("start").click(); return true })()'))

    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    try {
      await page.waitFor('[...document.querySelectorAll("button")].some((b) => /deepseek/i.test(b.getAttribute("aria-label") || ""))', { what: 'the default OpenRouter DeepSeek model selected' })
    } catch (error) {
      const labels = await page.evaluate('[...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")).filter((l) => l && /model/i.test(l)).join(" | ")')
      let log = ''
      try { log = readFileSync(join(h.home, '.local/state/dsh-linux/dsh.log'), 'utf8').slice(-2000) } catch {}
      throw new Error(`${error.message}\nmodel buttons: ${labels}\ndsh log tail:\n${log}`)
    }

    const settings = JSON.parse(readFileSync(join(h.home, '.config/dsh-linux/settings.json'), 'utf8'))
    assert.equal(settings.setupDone, true)
    assert.deepEqual(settings.providers, ['openrouter'])
    assert.deepEqual(settings.mcpImports, [])
    const bus = readFileSync(join(h.home, 'bus-address'), 'utf8').trim()
    const stored = execFileSync('secret-tool', ['lookup', 'app', 'dsh-linux', 'kind', 'ref', 'name', 'OPENROUTER_API_KEY'], { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: bus }, encoding: 'utf8' })
    assert.equal(stored, 'sk-or-v1-0123456789abcdef0123')
    // The Grafana connector: URL in settings, token only in the keyring.
    assert.deepEqual(settings.connectors, ['grafana'])
    assert.equal(settings.grafanaUrl, 'https://acme.grafana.net')
    const grafanaToken = execFileSync('secret-tool', ['lookup', 'app', 'dsh-linux', 'kind', 'ref', 'name', 'GRAFANA_MCP_TOKEN'], { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: bus }, encoding: 'utf8' })
    assert.equal(grafanaToken, 'glsa_test_0123456789abcdef0123456789')
    assert.ok(!readFileSync(join(h.home, '.config/dsh-linux/settings.json'), 'utf8').includes('glsa_'), 'the token must not land in settings')
    assert.ok(!existsSync(join(h.dshHome, '.credentials.yaml')), 'the key must not land in a plaintext file')
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: first run with keys already saved by dsh starts in one click', { skip: skip || !['secret-tool', 'dbus-run-session', 'gnome-keyring-daemon'].every(have) }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: {
    'proj/.git/HEAD': 'ref: refs/heads/main\n',
    '.dsh/.credentials.yaml': 'version: 1\nrefs:\n  OPENROUTER_API_KEY: sk-or-v1-saved0123456789abcdef\n  SOME_OTHER_TOKEN: x123\n',
  } })
  const runtimeDir = join(h.home, 'run')
  mkdirSync(runtimeDir, { mode: 0o700 })
  const env = { ...h.env(), PATH: fakeZenity(h), XDG_RUNTIME_DIR: runtimeDir, MOCK_API_KEY: '', GIO_USE_VFS: 'local', GVFS_DISABLE_FUSE: '1', NO_AT_BRIDGE: '1' }
  for (const k of ['DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY']) delete env[k]
  const app = await launchApp({ env, command: appCommand, wrap: ['dbus-run-session', '--', 'sh', '-c', keyringSeed, 'sh', 'xvfb-run', '-a', '-s', '-screen 0 1440x920x24'] })
  try {
    const setup = await app.attach((u) => u.endsWith('/ui/setup.html'))
    await setup.waitFor('document.getElementById("start").textContent.includes("saved OpenRouter key") && !document.getElementById("start").disabled', { what: 'the saved-keys start button' })
    assert.ok(await setup.evaluate('(() => { document.getElementById("start").click(); return true })()'))
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.waitFor('[...document.querySelectorAll("button")].some((b) => /deepseek/i.test(b.getAttribute("aria-label") || ""))', { what: 'the OpenRouter default model' })
    const settings = JSON.parse(readFileSync(join(h.home, '.config/dsh-linux/settings.json'), 'utf8'))
    assert.deepEqual(settings.providers, ['openrouter'])
    const bus = readFileSync(join(h.home, 'bus-address'), 'utf8').trim()
    const lookup = (name) => spawnSync('secret-tool', ['lookup', 'app', 'dsh-linux', 'kind', 'ref', 'name', name], { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: bus }, encoding: 'utf8' }).stdout
    assert.equal(lookup('OPENROUTER_API_KEY'), 'sk-or-v1-saved0123456789abcdef')
    assert.equal(lookup('SOME_OTHER_TOKEN'), 'x123', 'every saved key moves to the keyring')
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: --oncall opens the shift session once, also from a second launch', { skip }, async () => {
  const { shiftTitle } = await import('../../shell/src/oncall-launch.js')
  const log = join(mkdtempSync(join(tmpdir(), 'dsh-app-llm-')), 'llm.jsonl')
  const llm = await startMockLlm({ log, rules: [{ when: 'start oncall', reply: { text: 'BRIEFING-CANARY' } }] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'first']]) {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: join(h.home, 'proj'), stdio: 'ignore' })
  }
  const settings = (workspace) => {
    mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, oncall: { hosts: [], workspace } }))
  }
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const title = shiftTitle(new Date())
  const briefings = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter((l) => l.includes('start oncall')).length : 0)
  const shows = (page) => page.waitFor(`document.body.innerText.includes(${JSON.stringify(title)}) && document.body.innerText.includes('BRIEFING-CANARY') && document.body.innerText.includes('On-call')`, { what: 'the shift session with its briefing', timeoutMs: 90_000 })
  const ready = (page) => page.waitFor(`!!document.querySelector('[contenteditable=true]') || document.body.innerText.includes('New Session')`, { what: 'the app page' })
  try {
    // A workspace that does not exist: nothing is created and the model is not called.
    settings(join(h.home, 'missing'))
    let app = await launchApp({ env, command: appCommand, args: ['--oncall'] })
    try {
      const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
      await ready(page)
      await new Promise((r) => setTimeout(r, 10_000))
      assert.equal(briefings(), 0)
      assert.ok(!(await page.evaluate('document.body.innerText')).includes('oncall-'), 'no shift session without a workspace')
    } finally { await app.kill() }

    // Through a symlink: dsh stores the real path, and the reuse check must still match.
    symlinkSync(join(h.home, 'proj'), join(h.home, 'work'))
    settings(join(h.home, 'work'))
    app = await launchApp({ env, command: appCommand, args: ['--oncall'] })
    try {
      await shows(await app.attach((u) => u.startsWith('http://127.0.0.1')))
      assert.equal(briefings(), 1, 'the shift prompt goes out once')
    } finally { await app.kill() }

    // Already running: a second launch hands --oncall to the open window, which reuses the session.
    app = await launchApp({ env, command: appCommand })
    try {
      const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
      await ready(page)
      const second = await launchApp({ env, command: appCommand, args: ['--oncall'] })
      await second.exited()
      await shows(page)
      assert.equal(briefings(), 1, 'a second launch on the same shift day must not prompt again')
    } finally { await app.kill() }

    // First-run setup still open: --oncall waits for the main window instead of failing.
    const appLog = join(h.home, '.local/state/dsh-linux/dsh.log')
    const failures = () => (existsSync(appLog) ? readFileSync(appLog, 'utf8').split('\n').filter((l) => l.includes('on-call launch failed')) : [])
    const before = failures().length
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ oncall: { hosts: [], workspace: join(h.home, 'work') } }))
    app = await launchApp({ env, command: appCommand })
    try {
      const setup = await app.attach((u) => u.endsWith('/ui/setup.html'))
      const second = await launchApp({ env, command: appCommand, args: ['--oncall'] })
      await second.exited()
      await new Promise((r) => setTimeout(r, 2_000))
      assert.deepEqual(failures().slice(before), [], 'an --oncall during setup must not fail before setup ends')
      assert.ok(await setup.evaluate('(() => { document.getElementById("skip").click(); return true })()'))
      await shows(await app.attach((u) => u.startsWith('http://127.0.0.1')))
      assert.deepEqual(failures().slice(before), [], 'an --oncall during setup waits for the window instead of failing')
      assert.equal(briefings(), 1)
    } finally { await app.kill() }
  } finally {
    await llm.close()
    h.cleanup()
    rmSync(join(log, '..'), { recursive: true, force: true })
  }
})

test('app: a turn in progress shows as running until it ends', { skip }, async () => {
  const { runningSessionsScript } = await import('../../shell/src/idle-restart.js')
  const llmLog = join(mkdtempSync(join(tmpdir(), 'dsh-app-llm-')), 'llm.jsonl')
  const llm = await startMockLlm({ log: llmLog, rules: [
    { when: 'hold the turn', reply: { tool: 'bash', args: { description: 'hold', command: 'sleep 8 && echo HELD-DONE' } } },
    { when: 'HELD-DONE', reply: { text: 'HELD-CANARY' } },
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
    assert.deepEqual(JSON.parse(await page.evaluate(runningSessionsScript)), [], 'nothing runs before the prompt')
    await page.typeInto('[contenteditable=true]', 'hold the turn')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(`${runningSessionsScript}.then((j) => JSON.parse(j).length === 1)`, { what: 'the session listed as running', timeoutMs: 8_000 })
    await page.waitFor('document.body.innerText.includes("HELD-CANARY")', { what: 'the end of the turn', timeoutMs: 30_000 })
    await page.waitFor(`${runningSessionsScript}.then((j) => JSON.parse(j).length === 0)`, { what: 'no session running after the turn', timeoutMs: 10_000 })
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
    rmSync(join(llmLog, '..'), { recursive: true, force: true })
  }
})

test('app: preserves a running turn across Quit cancellation and Restart', { skip }, async () => {
  const { runningSessionsScript } = await import('../../shell/src/idle-restart.js')
  const { stopHost } = await import('../../shell/src/host.js')
  const { createHostClient } = await import('../../shell/src/host-client.js')
  const llmLog = join(mkdtempSync(join(tmpdir(), 'dsh-app-restart-llm-')), 'llm.jsonl')
  const llm = await startMockLlm({ log: llmLog, rules: [
    { when: 'hold the turn', reply: { tool: 'bash', args: { description: 'hold', command: 'while [ ! -f release ]; do sleep 0.2; done; echo HELD-DONE' } } },
    { when: 'HELD-DONE', reply: { text: 'HELD-CANARY' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand, inspect: !appCommand, persistentDisplay: true })
  const statePath = join(h.home, '.local/state/dsh-linux/host/lock/owner.json')
  let hostHandle
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'hold the turn')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(`${runningSessionsScript}.then((j) => JSON.parse(j).length === 1)`, { what: 'the held session', timeoutMs: 10_000 })
    hostHandle = JSON.parse(readFileSync(statePath, 'utf8'))
    const hostPid = hostHandle.supervisor.pid
    let taskPid
    let processes = []
    for (let i = 0; i < 100 && !taskPid; i++) {
      processes = readdirSync('/proc').filter((entry) => /^\d+$/.test(entry)).flatMap((entry) => {
        const pid = Number(entry)
        try {
          const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
          return [{ pid, command }]
        } catch { return [] }
      })
      taskPid = processes.find((entry) => entry.command.includes('while [ ! -f release ]'))?.pid
      if (!taskPid) await new Promise((r) => setTimeout(r, 100))
    }
    assert.ok(taskPid > 0, `the real host-side tool process started: ${JSON.stringify(processes)}`)
    const shellPid = appMainPid(app.port)
    const origin = new URL(hostHandle.url).origin
    const sessionId = await page.evaluate(`(async () => {
      const rpcId = crypto.randomUUID()
      const response = await fetch('api/session/list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }) })
      const body = await response.json()
      return body.result.value.items.find((s) => s.running).sessionId
    })()`)
    let inspector
    if (!appCommand) {
      inspector = await app.attachInspector()
      await inspector.evaluate(`(async () => {
        const { Menu, dialog } = require('electron')
        globalThis.__quitDialogCalls = 0
        globalThis.__originalQuitDialog = dialog.showMessageBox
        dialog.showMessageBox = async () => { globalThis.__quitDialogCalls++; return { response: 2 } }
        Menu.getApplicationMenu().getMenuItemById('quit').click()
        return true
      })()`)
      await inspector.waitFor('globalThis.__quitDialogCalls === 1', { what: 'the real Quit dialog' })
      for (const [name, pid] of Object.entries({ shellPid, hostPid, taskPid })) assert.doesNotThrow(() => process.kill(pid, 0), `${name} ${pid} survives cancelled Quit`)
      assert.ok(await page.evaluate('document.body.innerText.includes("hold the turn")'))
      await inspector.evaluate('(async () => { const { dialog } = require("electron"); dialog.showMessageBox = globalThis.__originalQuitDialog; return true })()')
    }
    const requestsBefore = mainAgentRequests(readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).length
    const logPath = join(h.home, '.local/state/dsh-linux/dsh.log')
    const restartLogOffset = readFileSync(logPath, 'utf8').length
    let restartEvaluation
    if (appCommand) {
      const displayEnv = { ...process.env, DISPLAY: app.display }
      execFileSync('xdotool', ['search', '--name', 'DSH for Linux', 'windowfocus', '--sync'], { env: displayEnv })
      execFileSync('xdotool', ['key', 'ctrl+alt+r'], { env: displayEnv })
    }
    else restartEvaluation = await inspector.evaluate(`(async () => { const { Menu } = require('electron'); const item = Menu.getApplicationMenu().getMenuItemById('restart-shell'); if (!item) return 'missing menu item'; item.click(); return 'clicked' })()`).catch((error) => error.message)
    inspector?.close()
    let newShellPid
    for (let i = 0; i < 200 && !newShellPid; i++) {
      const pid = appMainPid(app.port)
      if (pid && pid !== shellPid) newShellPid = pid
      else await new Promise((r) => setTimeout(r, 100))
    }
    assert.ok(newShellPid, `Restart produced a new Electron main process (evaluation: ${restartEvaluation})\n${app.output().slice(-3000)}`)
    let replacementInspector
    let reattached
    let packagedClient
    if (!appCommand) {
      replacementInspector = await app.attachInspector()
      const evaluate = (expression) => replacementInspector.evaluate(`(() => { const w = require('electron').BrowserWindow.getAllWindows()[0]; return w ? w.webContents.executeJavaScript(${JSON.stringify(expression)}) : undefined })()`)
      const waitFor = async (expression, { timeoutMs = 20_000, what = expression } = {}) => {
        for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await new Promise((r) => setTimeout(r, 100))) {
          if (await evaluate(expression)) return
        }
        throw new Error(`timed out waiting for ${what}`)
      }
      reattached = { evaluate, waitFor }
    } else {
      packagedClient = createHostClient(hostHandle.url)
      for (let i = 0; i < 200; i++) {
        if (readFileSync(logPath, 'utf8').slice(restartLogOffset).includes('shell ready')) break
        if (i === 199) throw new Error('packaged replacement did not finish loading its page')
        await new Promise((r) => setTimeout(r, 100))
      }
      assert.equal((await packagedClient.listRunning()).length, 1)
    }
    if (reattached) {
      await reattached.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the reattached session' })
      assert.equal((await reattached.evaluate('location.origin')), origin)
    }
    const currentShellPid = appMainPid(app.port)
    assert.ok(currentShellPid && currentShellPid !== shellPid, 'the live Electron main is not the original shell')
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).supervisor.pid, hostPid)
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).supervisor.startTime, hostHandle.supervisor.startTime)
    assert.doesNotThrow(() => process.kill(taskPid, 0), 'the tool process survived Restart')
    assert.equal(mainAgentRequests(readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).length, requestsBefore, 'no continuation model request occurred')
    if (reattached) {
      const continuedId = await reattached.evaluate(`(async () => {
        const rpcId = crypto.randomUUID()
        const response = await fetch('api/session/list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: {} } } }) })
        const body = await response.json()
        return body.result.value.items.find((s) => s.running).sessionId
      })()`)
      assert.equal(continuedId, sessionId)
    }
    writeFileSync(join(h.home, 'proj/release'), 'go')
    if (reattached) {
      await reattached.waitFor('document.body.innerText.includes("HELD-CANARY")', { what: 'the original turn completed', timeoutMs: 30_000 })
      await reattached.waitFor(`${runningSessionsScript}.then((j) => JSON.parse(j).length === 0)`, { what: 'the original session is idle', timeoutMs: 10_000 })
    } else {
      for (let i = 0; i < 300 && !readFileSync(llmLog, 'utf8').includes('HELD-DONE'); i++) await new Promise((r) => setTimeout(r, 100))
      assert.match(readFileSync(llmLog, 'utf8'), /HELD-DONE/, 'the original tool result reached the model')
      for (let i = 0; i < 100 && (await packagedClient.listRunning()).length; i++) await new Promise((r) => setTimeout(r, 100))
      assert.deepEqual(await packagedClient.listRunning(), [])
    }
    replacementInspector?.close()
    await app.kill()
    await stopHost(hostHandle, 1000)
    assertProcessStopped(hostPid)
    assertProcessStopped(taskPid)
  } finally {
    await app.kill()
    if (hostHandle) await stopHost(hostHandle, 1000)
    await llm.close()
    h.cleanup()
    rmSync(join(llmLog, '..'), { recursive: true, force: true })
  }
})

test('app: keeps a running turn in the background across Quit and a fresh launch', { skip: appCommand ? 'source-only native dialog' : skip }, async () => {
  const { runningSessionsScript } = await import('../../shell/src/idle-restart.js')
  const { stopHost } = await import('../../shell/src/host.js')
  const llmLog = join(mkdtempSync(join(tmpdir(), 'dsh-app-background-llm-')), 'llm.jsonl')
  const llm = await startMockLlm({ log: llmLog, rules: [
    { when: 'hold the turn', reply: { tool: 'bash', args: { description: 'hold', command: 'while [ ! -f release ]; do sleep 0.2; done; echo HELD-DONE' } } },
    { when: 'HELD-DONE', reply: { text: 'HELD-CANARY' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const statePath = join(h.home, '.local/state/dsh-linux/host/lock/owner.json')
  const first = await launchApp({ env, command: appCommand, inspect: true, persistentDisplay: true })
  let second
  let hostHandle
  try {
    const page = await first.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'hold the turn')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(`${runningSessionsScript}.then((j) => JSON.parse(j).length === 1)`, { what: 'the background session', timeoutMs: 10_000 })
    hostHandle = JSON.parse(readFileSync(statePath, 'utf8'))
    const origin = new URL(hostHandle.url).origin
    const inspector = await first.attachInspector()
    await inspector.evaluate(`(async () => {
      const { Menu, dialog } = require('electron')
      dialog.showMessageBox = async () => ({ response: 0 })
      Menu.getApplicationMenu().getMenuItemById('quit').click()
      return true
    })()`)
    inspector.close()
    await first.exited()
    assert.doesNotThrow(() => process.kill(hostHandle.supervisor.pid, 0), 'Quit leaves the host running')
    const requestsBefore = mainAgentRequests(readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).length
    second = await launchApp({ env, command: appCommand, persistentDisplay: true })
    const reattached = await second.attach((u) => u.startsWith(origin))
    await reattached.waitFor('!!document.querySelector("[contenteditable=true]")', { what: 'the background session after relaunch' })
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).supervisor.pid, hostHandle.supervisor.pid)
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).supervisor.startTime, hostHandle.supervisor.startTime)
    assert.equal(mainAgentRequests(readFileSync(llmLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).length, requestsBefore, 'background reconnection starts no model turn')
    await reattached.waitFor(`${runningSessionsScript}.then((j) => JSON.parse(j).length === 1)`, { what: 'the same running session' })
    writeFileSync(join(h.home, 'proj/release'), 'go')
    await reattached.waitFor('document.body.innerText.includes("HELD-CANARY")', { what: 'the background turn completed', timeoutMs: 30_000 })
  } finally {
    await first.kill()
    if (second) await second.kill()
    if (hostHandle) await stopHost(hostHandle, 1000)
    await llm.close()
    h.cleanup()
    rmSync(join(llmLog, '..'), { recursive: true, force: true })
  }
})

test('app: import a Claude session beside New session and reopen from the desktop event', { skip }, async () => {
  const sourceId = '11111111-1111-4111-8111-111111111111'
  const llm = await startMockLlm({ rules: [] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  const transcript = join(h.home, `.claude/projects/project/${sourceId}.jsonl`)
  mkdirSync(join(transcript, '..'), { recursive: true })
  const rows = [
    { type: 'summary', summary: 'DESKTOP-IMPORT-CANARY' },
    { type: 'user', uuid: 'u1', timestamp: '2026-01-01T00:00:00.000Z', cwd: join(h.home, 'proj'), message: { role: 'user', content: 'desktop import prompt' } },
    { type: 'assistant', uuid: 'a1', timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'desktop import answer' }] } },
  ]
  writeFileSync(transcript, `${rows.map(JSON.stringify).join('\n')}\n`)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  writeFileSync(join(h.home, 'bin/opencode'), '#!/bin/sh\nprintf "unknown command: api\\n" >&2\nexit 1\n', { mode: 0o755 })
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.waitFor(clickExpr('Import sessions'), { what: 'the import action', timeoutMs: 30_000 }).catch(async (error) => {
      const probe = await page.evaluate(`fetch('api/dsh-linux-session-import/limits').then(async (r) => ({ status: r.status, text: await r.text() }))`)
      const boot = await page.evaluate(`JSON.stringify(window.__DSH_BOOT__?.entries?.filter((e) => e.id?.includes('dsh-linux')))`)
      throw new Error(`${error.message}\nvisible: ${(await page.evaluate('document.body.innerText')).slice(0, 1200)}\nprobe: ${JSON.stringify(probe)}\nboot: ${boot}\napp: ${app.output().slice(-2000)}`)
    })
    assert.ok(await page.evaluate(clickExpr('Import sessions')))
    await page.waitFor('document.body.innerText.includes("Import sessions from another agent") && document.body.innerText.includes("DESKTOP-IMPORT-CANARY")', { what: 'the source session picker' })
    assert.ok(await page.evaluate(clickExpr('Import selected')))
    await page.waitFor('document.body.innerText.includes("Imported 1")', { what: 'the import result', timeoutMs: 30_000 })
    assert.ok(await page.evaluate(clickExpr('Done')))
    await page.waitFor('document.body.innerText.includes("DESKTOP-IMPORT-CANARY")', { what: 'the imported session in the sidebar' }).catch(async (error) => {
      const settings = readFileSync(join(h.home, '.config/dsh-linux/settings.json'), 'utf8')
      throw new Error(`${error.message}\nvisible: ${(await page.evaluate('document.body.innerText')).slice(0, 2000)}\nsettings: ${settings}`)
    })
    await page.evaluate(`window.dispatchEvent(new Event('dsh-linux:import-sessions'))`)
    await page.waitFor('document.body.innerText.includes("Import sessions from another agent")', { what: 'the desktop menu import dialog' })
    await page.waitFor('document.querySelectorAll("input[type=checkbox]:disabled").length > 0', { what: 'the imported source row disabled on reopen', timeoutMs: 10_000 })
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})

const chatLinkUrl = 'https://example.com/path?q=1&x=a%20b#frag'

function assertPortalRequest(request, url) {
  assert.equal(request.uri, url)
  assert.equal(request.parentWindow, '')
  assert.equal(request.signature, 'ssa{sv}')
  assert.match(request.options.handle_token, /^dsh_[a-f0-9]+$/)
}

function readJsonl(path) {
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
}

async function waitForOpenCalls(path, count = 1, timeoutMs = 8000) {
  let previous = ''
  let stableSince = 0
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await new Promise((r) => setTimeout(r, 100))) {
    const calls = readJsonl(path)
    const serialized = JSON.stringify(calls)
    if (calls.length >= count) {
      if (serialized !== previous) { previous = serialized; stableSince = Date.now() }
      else if (Date.now() - stableSince >= 250) return calls
    }
  }
  return readJsonl(path)
}

async function withChatLink(t, { mode, direct }, run) {
  const url = chatLinkUrl
  const portal = await startPortalFixture({ mode })
  t.after(() => portal.close())
  const llm = await startMockLlm({ rules: [{ when: 'show a link', reply: { text: url } }] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), ...portal.env, PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  const openLog = join(h.home, 'open.jsonl')
  // Count attempts even when Snap cannot launch from the no-new-privs process tree.
  writeFileSync(join(h.home, 'bin/xdg-open'), `#!${process.execPath}\nconst fs = require('node:fs')\nfs.appendFileSync(${JSON.stringify(openLog)}, JSON.stringify({ opener: 'direct', args: process.argv.slice(2) }) + '\\n')\nif (${direct === 'snap'} && fs.readFileSync('/proc/self/status', 'utf8').includes('NoNewPrivs:\\t1')) process.exit(0)\n`, { mode: 0o755 })
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  const appLog = join(h.home, '.local/state/dsh-linux/dsh.log')
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'show a link')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(`!!document.querySelector('a[href="${url}"]')`, { what: 'the rendered chat link' })
    const point = await page.evaluate(`(() => { const r = document.querySelector('a[href="${url}"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
    await run({ openLog, page, appLog, portal })
  } catch (error) {
    error.message += `\napp output: ${app.output().slice(-1000)}\napp log: ${existsSync(appLog) ? readFileSync(appLog, 'utf8').slice(-1500) : '<missing>'}`
    throw error
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
}

test('app: clicking a chat URL opens it through the desktop portal for a Snap browser', { skip }, async (t) => {
  await withChatLink(t, { mode: 'manual', direct: 'snap' }, async ({ openLog, portal }) => {
    const request = await portal.nextRequest()
    assertPortalRequest(request, chatLinkUrl)
    portal.reply(request)
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(await portal.isConnected(request.sender), true)
    assert.deepEqual(readJsonl(openLog), [])
    portal.respond(request)
    await portal.waitForDisconnect(request.sender)
    assert.deepEqual(await waitForOpenCalls(openLog, 0), [])
    assert.equal(portal.requests.length, 1)
  })
})

test('app: clicking a chat URL falls back to the direct opener when the portal method is unavailable', { skip }, async (t) => {
  await withChatLink(t, { mode: 'unknown-method', direct: 'ok' }, async ({ openLog, portal }) => {
    assert.deepEqual(await waitForOpenCalls(openLog), [{ opener: 'direct', args: [chatLinkUrl] }])
    assert.equal(portal.requests.length, 1)
    assertPortalRequest(portal.requests[0], chatLinkUrl)
  })
})

test('app: clicking a chat URL does not open twice when the portal reply times out', { skip }, async (t) => {
  await withChatLink(t, { mode: 'no-reply', direct: 'ok' }, async ({ openLog, appLog, portal }) => {
    const request = await portal.nextRequest()
    assertPortalRequest(request, chatLinkUrl)
    let timedOut = false
    for (const deadline = Date.now() + PORTAL_TIMEOUT_MS + 3000; Date.now() < deadline && !timedOut; await new Promise((r) => setTimeout(r, 100))) {
      if (readJsonl(openLog).length) break
      timedOut = existsSync(appLog) && readFileSync(appLog, 'utf8').includes(PORTAL_TIMEOUT_MESSAGE)
    }
    assert.equal(timedOut, true, 'the portal timeout callback must run before checking for a duplicate open')
    await portal.waitForDisconnect(request.sender)
    await new Promise((r) => setTimeout(r, 1000))
    assert.deepEqual(await waitForOpenCalls(openLog, 0), [])
    assert.equal(portal.requests.length, 1)
  })
})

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
