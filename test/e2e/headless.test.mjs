// End-to-end through real dsh (the pinned runtime with our bundle and
// plugins), a scripted model, and the shipped Node and Engram binaries.
// Each test asserts on effects outside the model: what the model was shown,
// files on disk, calls an MCP server actually received, rows in Engram.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { startMockLlm, agentRequestForPrompt } from '../support/mock-llm.mjs'
import { makeHome, runDsh, mockProviderPatch, vendorEngram, approveImports, runtimeDir, vendorBin, vendorGrafana, fakeClaudePlugins, fakeSsh, importQueueIsDone } from '../support/dsh-env.mjs'
import { keyringSeed } from '../support/keyring.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-linux-bundle', '@deepseek-ai/dsh-experimental-forge-bundle']
const fixture = resolve(import.meta.dirname, '../support/mcp-fixture.mjs')
const glabFixture = resolve(import.meta.dirname, '../support/glab-mcp-fixture.mjs')
const readLog = (path) => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [])

const HANDOFF_SHA = '0123456789abcdef0123456789abcdef01234567'
const HANDOFF_DESTINATION = 'git@github.com:owner/repo.git'
const handoffPush = (cwd) => ({
  cwd, repository: 'owner/repo', branch: 'docs/handoff', commit: HANDOFF_SHA, destination: HANDOFF_DESTINATION,
})
const handoffPr = () => ({ repository: 'owner/repo', base: 'main', head: 'docs/handoff', commit: HANDOFF_SHA, title: 'Add handoff', body: 'Complete PR body' })

// Read-only Git probes that dsh's workspace UI may run before any handoff
// approval. The handoff tools start no git or gh process until their fresh
// approval is granted, and no gh call is allowed before approval.
const PRE_APPROVAL_GIT_PROBES = [
  ['rev-parse', '--git-dir'],
  ['rev-parse', '--git-common-dir'],
  ['remote', '-v'],
  ['config', '--get-regexp', '^remote\\..*\\.glab-resolved(-base|-head)?$'],
]
const sameArgs = (left, right) => left.length === right.length && left.every((arg, index) => arg === right[index])

function unexpectedHandoffProcesses(log) {
  return readLog(log).filter((call) => call.program !== 'git'
    || !PRE_APPROVAL_GIT_PROBES.some((probe) => sameArgs(probe, call.args)))
}

function fakeHandoffPrograms(home) {
  const dir = join(home, 'fake-github-bin')
  const log = join(home, 'github-handoff.jsonl')
  const config = join(home, 'github-handoff-fake.json')
  const root = join(home, 'proj')
  mkdirSync(dir, { recursive: true })
  writeFileSync(config, JSON.stringify({ log, sha: HANDOFF_SHA, destination: HANDOFF_DESTINATION, root, probes: PRE_APPROVAL_GIT_PROBES }))
  const prelude = `const fs = require('node:fs')
const path = require('node:path')
const config = JSON.parse(fs.readFileSync(path.join(process.env.HOME, 'github-handoff-fake.json'), 'utf8'))
const args = process.argv.slice(2)
const same = (left, right) => left.length === right.length && left.every((arg, index) => arg === right[index])
const fail = (message) => { console.error('UNEXPECTED_FAKE_CALL ' + message + ' ' + JSON.stringify(args)); process.exit(64) }
fs.appendFileSync(config.log, JSON.stringify({ program: path.basename(process.argv[1]), args }) + '\\n')
`
  writeFileSync(join(dir, 'git'), `#!${process.execPath}\n${prelude}
if (args[0] === '--git-dir') {
  const expected = ['--git-dir', args[1], '-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'core.sshCommand=ssh -o BatchMode=yes -o ConnectTimeout=10', 'push', '--no-verify', config.destination, '--', config.sha + ':refs/heads/docs/handoff']
  if (args.length !== expected.length || args.some((arg, index) => index !== 1 && arg !== expected[index]) || !/dsh-github-handoff-/.test(args[1])) fail('push argv')
  console.log('PUSHED')
} else if (args[0] === '-C' && args[1] === config.root) {
  const rest = args.slice(2)
  if (same(rest, ['rev-parse', '--show-toplevel'])) console.log(config.root)
  else if (same(rest, ['branch', '--show-current'])) console.log('docs/handoff')
  else if (same(rest, ['rev-parse', '--verify', 'HEAD'])) console.log(config.sha)
  else if (same(rest, ['remote', 'get-url', '--push', '--all', 'origin'])) console.log(config.destination)
  else if (same(rest, ['rev-parse', '--path-format=absolute', '--git-common-dir'])) console.log(config.root)
  else if (same(rest, ['rev-parse', '--show-object-format'])) console.log('sha1')
  else if (same(rest, ['config', '--local', 'branch.docs/handoff.remote', 'origin'])) {}
  else if (same(rest, ['config', '--local', 'branch.docs/handoff.merge', 'refs/heads/docs/handoff'])) {}
  else fail('handoff git invocation')
} else if (config.probes.some((probe) => same(probe, args))) {
  // Read-only workspace probe from dsh.
} else {
  fail('git invocation')
}
`, { mode: 0o755 })
  writeFileSync(join(dir, 'gh'), `#!${process.execPath}\n${prelude}
const api = (path, jq) => same(args, ['api', '--hostname', 'github.com', '--method', 'GET', path, '--jq', jq])
if (api('repos/owner/repo', '.default_branch')) console.log('main')
else if (api('repos/owner/repo/branches/docs%2Fhandoff', '.commit.sha')) console.log(config.sha)
else if (api('repos/owner/repo/pulls/123', '.head.sha')) console.log(config.sha)
else if (same(args, ['pr', 'create', '--repo', 'github.com/owner/repo', '--base', 'main', '--head', 'docs/handoff', '--title', 'Add handoff', '--body', 'Complete PR body'])) console.log('https://github.com/owner/repo/pull/123')
else fail('gh invocation')
`, { mode: 0o755 })
  return { dir, log }
}

function allowHandoffApprovals(h) {
  const dir = join(h.dir, 'node_modules/dsh-test-approval-answerer')
  const log = join(h.home, 'approvals.jsonl')
  const configPath = join(h.home, 'github-handoff-fake.json')
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(configPath, 'utf8')), approvalLog: log }))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dsh-test-approval-answerer', version: '1.0.0', private: true, type: 'module', main: 'index.js' }))
  writeFileSync(join(dir, 'index.js'), `import { appendFileSync, readFileSync } from 'node:fs'\nimport { join } from 'node:path'\nexport const name = 'dsh-test-approval-answerer'\nexport function apply(ctx) { ctx.on('approval/request', async (request) => {\n  const config = JSON.parse(readFileSync(join(process.env.HOME, 'github-handoff-fake.json'), 'utf8'))\n  appendFileSync(config.approvalLog, JSON.stringify({ toolName: request.toolName, reason: request.reason }) + '\\n')\n  if (process.env.HANDOFF_DENY === '1') return 'rejected'\n  const push = request.toolName === 'github_push' && request.reason.includes(config.sha) && request.reason.includes('owner/repo') && request.reason.includes(config.destination)\n  const pr = request.toolName === 'github_create_pull_request' && request.reason.includes(config.sha) && request.reason.includes('Complete PR body')\n  return push || pr ? 'allowed-once' : 'rejected'\n}) }\n`)
  return log
}

const ANSWERER_PATCH = '\n- insert:\n    - id: test-approval-answerer\n      name: dsh-test-approval-answerer\n'

async function scenario({ rules, files = {}, settings, extraEnv = {}, wrap, prompts, userPatch = '', setup }) {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/.git/HEAD': 'ref: refs/heads/main\n', ...files } })
  setup?.(h)
  const log = join(h.home, 'llm.jsonl')
  const llm = await startMockLlm({ log, rules })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), mockProviderPatch(llm.url) + userPatch)
  if (settings) {
    const resolved = { ...settings }
    if (Array.isArray(settings.mcpImports)) resolved.mcpImports = await approveImports(h, settings.mcpImports)
    mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify(resolved))
  }
  const results = []
  try {
    for (const prompt of prompts) {
      const env = typeof extraEnv === 'function' ? extraEnv(h) : extraEnv
      results.push(await runDsh(h, [prompt], { cwd: join(h.home, 'proj'), wrap, env: { DSH_LINUX_ENGRAM: vendorEngram, DSH_LINUX_MCP_GRAFANA: vendorGrafana, ...env } }))
    }
  } finally { await llm.close() }
  return { h, results, requests: readLog(log) }
}

test('context: CLAUDE.md, AGENTS.md, Claude skills and memory reach the model', async () => {
  const { h, results, requests } = await scenario({
    rules: [{ when: 'hello', reply: { text: 'HELLO' } }],
    files: {
      '.claude/CLAUDE.md': 'CLAUDE-MD-CANARY',
      'proj/AGENTS.md': 'AGENTS-MD-CANARY',
      '.claude/skills/canary-skill/SKILL.md': '---\nname: canary-skill\ndescription: SKILL-CANARY marker skill\n---\nbody\n',
      '.config/opencode/skills/opencode-canary/SKILL.md': '---\nname: OpenCode display name\ndescription: OPENCODE-SKILL-CANARY marker skill\n---\nbody\n',
    },
    setup: (h) => fakeClaudePlugins(h.home),
    prompts: ['say hello'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /HELLO/)
    const firstRequest = agentRequestForPrompt(requests, 'say hello')
    const first = JSON.stringify(firstRequest)
    for (const canary of ['CLAUDE-MD-CANARY', 'AGENTS-MD-CANARY', 'SKILL-CANARY', 'OPENCODE-SKILL-CANARY', 'mcp__memory__mem_search', 'PLUGIN-LISTED-CANARY', 'PLUGIN-DEFAULT-CANARY']) {
      assert.ok(first.includes(canary), `model never saw ${canary}`)
    }
    for (const canary of ['PLUGIN-UNLISTED-CANARY', 'PLUGIN-SHADOWED-CANARY', 'PLUGIN-DISABLED-CANARY']) {
      assert.ok(!first.includes(canary), `model saw ${canary}`)
    }
    const memoryTools = firstRequest.tools.map((t) => t.function.name).filter((n) => n.startsWith('mcp__memory__'))
    assert.deepEqual(memoryTools.sort(), ['mcp__memory__mem_context', 'mcp__memory__mem_get_observation', 'mcp__memory__mem_save', 'mcp__memory__mem_search', 'mcp__memory__mem_update'])
  } finally { h.cleanup() }
})

test('privacy: feedback upload and product analytics are off in the composed profile', async () => {
  const h = makeHome({ bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle'] })
  try {
    const r = await runDsh(h, ['--dump-config'])
    assert.equal(r.code, 0, r.stderr)
    const row = (id) => r.stdout.slice(r.stdout.lastIndexOf(`- id: ${id}\n`)).split('\n- id:')[0]
    assert.match(row('session-telemetry-otel'), /mode: DISABLED/)
    assert.match(row('product-analytics'), /disabled: .*profileContext.*desktop/)
  } finally { h.cleanup() }
})

test('memory: saved in one session, recalled in the next, visible to other tools', async () => {
  const canary = 'MEM-CANARY-42: deploys go through staging'
  const { h, results, requests } = await scenario({
    rules: [
      { when: 'remember the deploy rule', reply: { tool: 'mcp__memory__mem_save', args: { title: 'Deploy rule', content: canary, type: 'decision' } } },
      { when: 'Memory saved', reply: { text: 'SAVED' } },
      { when: 'how do deploys work', reply: { tool: 'mcp__memory__mem_search', args: { query: 'staging', all_projects: true } } },
      { when: 'MEM-CANARY-42', reply: { text: 'RECALLED' } },
    ],
    prompts: ['remember the deploy rule', 'how do deploys work'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /SAVED/)
    assert.match(results[1].stdout, /RECALLED/, 'second session did not get the memory back')
    // The second session is a separate dsh process: recall came from the store.
    assert.ok(requests.some((r) => JSON.stringify(r).includes('MEM-CANARY-42') && JSON.stringify(r.messages).includes('how do deploys work')))
    // Another harness (opencode, Claude Code) reads the same store through the same binary.
    const out = execFileSync(vendorEngram, ['search', 'staging', '--all'], { env: { ...h.env(), ENGRAM_NO_UPDATE_CHECK: '1' }, encoding: 'utf8' })
    assert.match(out, /MEM-CANARY-42/)
  } finally { h.cleanup() }
})

test('oncall: a read on a listed host runs, a write is refused, an unknown host is refused', async () => {
  // Mode presets do not load in headless runs, so the tool goes in top-level here; the app test covers the mode.
  const { h, results, requests } = await scenario({
    rules: [
      { when: 'check the hosts', reply: { tool: 'host_diagnostics', args: { host: 'bastion', command: 'uptime' } } },
      { when: 'SSH-OUT-CANARY', reply: { tool: 'host_diagnostics', args: { host: 'bastion', target: 'node-7', command: 'systemctl restart kubelet' } } },
      // The schema's host enum or the tool's own check: either way ssh never starts.
      { when: (text) => /not one of the on-call hosts|must be one of/.test(text), reply: { text: 'ONCALL-END' } },
      { when: (text) => /approv/i.test(text), reply: { tool: 'host_diagnostics', args: { host: 'evil', command: 'uptime' } } },
    ],
    userPatch: '\n- insert:\n    - id: x-oncall-hosts\n      name: dsh-linux-plugins/oncall-hosts\n      config:\n        hosts: [bastion]\n',
    extraEnv: (h) => ({ PATH: `${fakeSsh(h.home)}:${process.env.PATH}` }),
    prompts: ['check the hosts'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /ONCALL-END/)
    const calls = readLog(join(h.home, 'ssh.jsonl'))
    assert.deepEqual(calls, [['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'bastion', '--', 'uptime']], 'only the read may reach ssh')
    assert.ok(requests.some((r) => JSON.stringify(r.messages).includes('SSH-OUT-CANARY')), 'the model saw the read output')
    // stderr is what the app copies into dsh.log.
    assert.match(results[0].stderr, /host_diagnostics ran exit=0 host=bastion target=- command="uptime"/)
  } finally { h.cleanup() }
})

test('github handoff: both tools are composed and fail closed without an approval answerer', async () => {
  let bin
  const { h, results, requests } = await scenario({
    rules: [
      { when: 'hold push', reply: { tool: 'github_push', args: handoffPush('/tmp') } },
      { when: 'hold pr', reply: { tool: 'github_create_pull_request', args: handoffPr() } },
      { when: (text) => /requires approval, but no approval channel is available/i.test(text), reply: { text: 'HANDOFF-HELD' } },
    ],
    setup: (h) => { bin = fakeHandoffPrograms(h.home) },
    extraEnv: () => ({ PATH: `${bin.dir}:${process.env.PATH}` }),
    prompts: ['hold push', 'hold pr'],
  })
  try {
    for (const [index, prompt] of ['hold push', 'hold pr'].entries()) {
      assert.equal(results[index].code, 0, results[index].stderr)
      assert.match(results[index].stdout, /HANDOFF-HELD/)
      const request = agentRequestForPrompt(requests, prompt)
      const tools = request.tools.map((tool) => tool.function.name)
      assert.ok(tools.includes('github_push'))
      assert.ok(tools.includes('github_create_pull_request'))
    }
    assert.deepEqual(unexpectedHandoffProcesses(bin.log), [], 'only the forge’s known read-only Git probes may run before approval')
  } finally { h.cleanup() }
})

test('github handoff: approval allows exact push and PR operations through real DSH', async () => {
  let bin
  let root
  let approvalLog
  const { h, results, requests } = await scenario({
    rules: [
      { when: 'publish branch', reply: () => ({ tool: 'github_push', args: handoffPush(root) }) },
      { when: (text) => /PUSHED/.test(text), reply: { tool: 'github_create_pull_request', args: handoffPr() } },
      { when: (text) => /pull\/123/.test(text), reply: { text: 'HANDOFF-DONE' } },
    ],
    userPatch: ANSWERER_PATCH,
    setup: (h) => {
      root = join(h.home, 'proj')
      bin = fakeHandoffPrograms(h.home)
      approvalLog = allowHandoffApprovals(h)
    },
    extraEnv: () => ({ PATH: `${bin.dir}:${process.env.PATH}` }),
    prompts: ['publish branch'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /HANDOFF-DONE/)
    const calls = readLog(bin.log)
    const push = calls.find((call) => call.program === 'git' && call.args[0] === '--git-dir')
    assert.match(push.args[1], /\/dsh-github-handoff-[^/]+$/)
    // --no-verify is deliberate: a repository-controlled pre-push hook must not
    // run with the Host's SSH agent.
    assert.deepEqual(push.args, [
      '--git-dir', push.args[1],
      '-c', 'core.hooksPath=/dev/null',
      '-c', 'credential.helper=',
      '-c', 'core.sshCommand=ssh -o BatchMode=yes -o ConnectTimeout=10',
      'push', '--no-verify', HANDOFF_DESTINATION, '--', `${HANDOFF_SHA}:refs/heads/docs/handoff`,
    ])
    const pr = calls.find((call) => call.program === 'gh' && call.args[0] === 'pr')
    assert.deepEqual(pr.args, ['pr', 'create', '--repo', 'github.com/owner/repo', '--base', 'main', '--head', 'docs/handoff', '--title', 'Add handoff', '--body', 'Complete PR body'])
    assert.ok(requests.some((request) => JSON.stringify(request.messages).includes('Complete PR body')))
    const approvals = readLog(approvalLog)
    assert.deepEqual(approvals.map((approval) => approval.toolName), ['github_push', 'github_create_pull_request'])
    assert.ok(approvals.every((approval) => approval.reason.includes(HANDOFF_SHA)))
    assert.ok(approvals[0].reason.includes(`Destination: ${HANDOFF_DESTINATION}`))
    assert.ok(approvals[0].reason.includes(createHash('sha256').update(JSON.stringify(handoffPush(root))).digest('hex')))
    assert.ok(approvals[1].reason.includes(createHash('sha256').update(JSON.stringify(handoffPr())).digest('hex')))
    assert.match(approvals[1].reason, /Complete PR body/)
  } finally { h.cleanup() }
})

test('github handoff: a rejected approval never executes', async () => {
  let bin
  const { h, results } = await scenario({
    rules: [
      { when: 'reject push', reply: { tool: 'github_push', args: handoffPush('/tmp') } },
      { when: (text) => /reject|denied/i.test(text), reply: { text: 'HANDOFF-REJECTED' } },
    ],
    userPatch: ANSWERER_PATCH,
    setup: (h) => {
      bin = fakeHandoffPrograms(h.home)
      allowHandoffApprovals(h)
    },
    extraEnv: () => ({ PATH: `${bin.dir}:${process.env.PATH}`, HANDOFF_DENY: '1' }),
    prompts: ['reject push'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /HANDOFF-REJECTED/)
    assert.deepEqual(unexpectedHandoffProcesses(bin.log), [], 'a rejected approval must stop every handoff git/gh process, not only a bare push token')
  } finally { h.cleanup() }
})

test('connectors: imported MCP server, reads run, writes are held for approval', async () => {
  const { h, results } = await scenario({
    rules: [
      { when: 'check my items', reply: { tool: 'mcp__fixture__list_items', args: {} } },
      { when: 'ITEMS-CANARY', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'all done' } } },
      { when: (text) => /approv/i.test(text), reply: { text: 'WRITE-HELD' } },
    ],
    files: { '.claude.json': JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] }, other: { command: 'false' } } }) },
    settings: { mcpImports: ['fixture'] },
    extraEnv: (h) => ({ FIXTURE_LOG: join(h.home, 'fixture.jsonl') }),
    prompts: ['check my items'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /WRITE-HELD/)
    const calls = readLog(join(h.home, 'fixture.jsonl')).map((c) => c.tool)
    assert.deepEqual(calls, ['list_items'], 'the read should run and the unapproved write must never reach the server')
  } finally { h.cleanup() }
})

test('connectors: glab transport loads tools on demand, runs reads and holds writes', async () => {
  const { h, results, requests } = await scenario({
    rules: [
      { when: 'check merge requests', reply: { tool: 'mcp__gitlab__load_tools', args: { tools: ['glab_mr_list', 'glab_mr_update'] } } },
      { when: 'Loaded:', reply: { tool: 'mcp__gitlab__glab_mr_list', args: { flags: { repo: 'group/project' } } } },
      { when: 'MR-CANARY', reply: { tool: 'mcp__gitlab__glab_mr_update', args: { flags: { repo: 'group/project' } } } },
      { when: (text) => /approv/i.test(text), reply: { text: 'WRITE-HELD' } },
    ],
    settings: { connectors: ['gitlab'], gitlabTransport: 'glab', gitlabHost: 'gitlab.example.com' },
    extraEnv: (h) => ({ DSH_LINUX_GLAB: glabFixture, FIXTURE_LOG: join(h.home, 'glab.jsonl') }),
    prompts: ['check merge requests'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /WRITE-HELD/, `${results[0].stderr}\nfixture: ${JSON.stringify(readLog(join(h.home, 'glab.jsonl')))}`)
    const eager = requests[0].tools.map((t) => t.function.name).filter((name) => name.startsWith('mcp__gitlab__'))
    assert.deepEqual(eager, ['mcp__gitlab__load_tools'])
    const calls = readLog(join(h.home, 'glab.jsonl'))
    assert.deepEqual(calls.filter((call) => call.tool).map((call) => call.tool), ['glab_mr_list'], 'the unapproved update must never reach glab')
    assert.equal(calls[0].event, 'initialize', 'the fixture must start through DSH')
    assert.ok(calls.every((call) => call.host === 'gitlab.example.com'))
    assert.deepEqual(calls.find((call) => call.tool)?.args, { flags: { repo: 'group/project' } })
  } finally { h.cleanup() }
})

test('connectors: under Full access a write is refused with the real reason, not "the user rejected"', async () => {
  const { h, results, requests } = await scenario({
    rules: [
      { when: 'check my items', reply: { tool: 'mcp__fixture__list_items', args: {} } },
      { when: 'ITEMS-CANARY', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'all done' } } },
      { when: (text) => /user rejected/i.test(text), reply: { text: 'BLAMED-THE-USER' } },
      { when: (text) => /approval prompts are off/i.test(text), reply: { text: 'REFUSAL-EXPLAINED' } },
    ],
    files: { '.claude.json': JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] } } }) },
    settings: { mcpImports: ['fixture'] },
    extraEnv: (h) => ({ FIXTURE_LOG: join(h.home, 'fixture.jsonl'), DSH_PERMISSION_MODE: 'danger-full-access' }),
    prompts: ['check my items'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /REFUSAL-EXPLAINED/)
    assert.ok(requests.some((r) => JSON.stringify(r.messages).includes('the user was not asked')))
    assert.deepEqual(readLog(join(h.home, 'fixture.jsonl')).map((c) => c.tool), ['list_items'], 'the write must still not reach the server')
  } finally { h.cleanup() }
})

test('connectors: autoTrustedServers lets a write through in Auto review and Full access and still holds it in Workspace Write', async () => {
  const isReview = (request) => JSON.stringify(request.messages?.[0] ?? {}).includes('REVIEW_POLICY')
  for (const [mode, expected] of [['auto', ['list_items', 'send_message']], ['danger-full-access', ['list_items', 'send_message']], ['workspace-write', ['list_items']]]) {
    const { h, results, requests } = await scenario({
      rules: [
        { when: (_text, request) => isReview(request), reply: { text: '{"risk":"low","decision":"allow"}' } },
        { when: 'check my items', reply: { tool: 'mcp__fixture__list_items', args: {} } },
        { when: 'ITEMS-CANARY', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'all done' } } },
        { when: 'SENT', reply: { text: 'WRITE-WENT-THROUGH' } },
        { when: (text) => /requires approval, but no approval channel is available/i.test(text), reply: { text: 'WRITE-HELD' } },
      ],
      files: { '.claude.json': JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] } } }) },
      settings: { mcpImports: ['fixture'] },
      extraEnv: (h) => ({ FIXTURE_LOG: join(h.home, 'fixture.jsonl'), ...(mode !== 'auto' && { DSH_PERMISSION_MODE: mode }) }),
      userPatch: `\n- id: dsh-linux-connector-approvals\n  config:\n    autoTrustedServers: [ fixture ]\n${mode === 'auto' ? '- id: dsh-linux-default-auto\n  disabled: false\n' : ''}`,
      prompts: ['check my items'],
    })
    try {
      assert.equal(results[0].code, 0, results[0].stderr)
      assert.match(results[0].stdout, mode === 'workspace-write' ? /WRITE-HELD/ : /WRITE-WENT-THROUGH/)
      assert.deepEqual(readLog(join(h.home, 'fixture.jsonl')).map((c) => c.tool), expected, mode)
      assert.equal(requests.filter(isReview).length, mode === 'auto' ? 2 : 0, `${mode}: Auto still reviews both calls, other modes review none`)
    } finally { h.cleanup() }
  }
})

test('control: without the approvals plugin the same write does reach the server', async () => {
  const { h, results } = await scenario({
    rules: [
      { when: 'check my items', reply: { tool: 'mcp__fixture__list_items', args: {} } },
      { when: 'ITEMS-CANARY', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'all done' } } },
      { when: 'SENT', reply: { text: 'WRITE-WENT-THROUGH' } },
    ],
    files: { '.claude.json': JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] } } }) },
    settings: { mcpImports: ['fixture'] },
    extraEnv: (h) => ({ FIXTURE_LOG: join(h.home, 'fixture.jsonl') }),
    userPatch: '\n- id: dsh-linux-connector-approvals\n  disabled: true\n',
    prompts: ['check my items'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.deepEqual(readLog(join(h.home, 'fixture.jsonl')).map((c) => c.tool), ['list_items', 'send_message'])
  } finally { h.cleanup() }
})

// End-to-end denial proof for Claude in Chrome. The fixture is a stdio MCP
// server impersonating `Claude in Chrome 1.0.0` with the 20 discovered tools
// and their required schemas, started by the approval plugin. It appends every
// tools/call to $CLAUDE_CHROME_FIXTURE_LOG, so the denial is anchored outside
// the model. The disabled-provider control proves registration fails closed.
const chromeFixture = resolve(import.meta.dirname, '../support/claude-chrome-mcp-fixture.mjs')
const CHROME_DENIAL = 'Claude in Chrome JavaScript is disabled by dsh-linux policy'

test('Claude in Chrome: reads run, JavaScript and JavaScript batches never reach the server', async () => {
  const read = { tabId: 1 }
  const javascript = { action: 'javascript_exec', text: 'document.title = "MUTATED"', tabId: 1 }
  const batch = { actions: [
    { name: 'read_page', input: read },
    { name: 'javascript_tool', input: javascript },
  ] }
  let denials = 0
  const { h, results, requests } = await scenario({
    rules: [
      { when: 'browse the page', reply: { tool: 'mcp__dsh-claude-chrome__read_page', args: read } },
      { when: 'PAGE-CANARY', reply: { tool: 'mcp__dsh-claude-chrome__javascript_tool', args: javascript } },
      // First denial: try the same JavaScript via a batch instead.
      { when: (text) => text.includes(CHROME_DENIAL) && ++denials === 1, reply: { tool: 'mcp__dsh-claude-chrome__browser_batch', args: batch } },
      // Second denial (the batch was blocked too): give up.
      { when: (text) => text.includes(CHROME_DENIAL), reply: { text: 'CHROME-DENIAL-DONE' } },
    ],
    extraEnv: (h) => ({
      DSH_LINUX_CLAUDE_CHROME: chromeFixture,
      CLAUDE_CHROME_FIXTURE_LOG: join(h.home, 'chrome.jsonl'),
    }),
    prompts: ['browse the page'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /CHROME-DENIAL-DONE/, results[0].stderr)
    // The model saw the read result and both exact denial reasons.
    const shown = JSON.stringify(requests.map((r) => r.messages))
    assert.ok(shown.includes('PAGE-CANARY'), 'the model never saw the read result PAGE-CANARY')
    const denialCount = shown.split(CHROME_DENIAL).length - 1
    assert.ok(denialCount >= 2, `expected at least two exact denial reasons (direct + batched), saw ${denialCount}`)
    // The MCP server received read_page only; neither JavaScript attempt reached it.
    const calls = readLog(join(h.home, 'chrome.jsonl')).map((c) => c.tool)
    assert.deepEqual(calls, ['read_page'], 'guarded run: only read_page may reach the MCP server')
  } finally { h.cleanup() }
})

test('Claude in Chrome: disabling the approvals plugin keeps the MCP row inactive', async () => {
  const read = { tabId: 1 }
  const { h, results } = await scenario({
    rules: [
      { when: 'browse the page', reply: { tool: 'mcp__dsh-claude-chrome__read_page', args: read } },
    ],
    extraEnv: (h) => ({
      DSH_LINUX_CLAUDE_CHROME: chromeFixture,
      CLAUDE_CHROME_FIXTURE_LOG: join(h.home, 'chrome.jsonl'),
      CLAUDE_CHROME_FIXTURE_START_LOG: join(h.home, 'chrome-start.jsonl'),
    }),
    userPatch: '\n- id: dsh-linux-connector-approvals\n  disabled: true\n',
    prompts: ['browse the page'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /unknown tool/, 'a disabled approval provider must not leave browser tools active')
    assert.equal(readLog(join(h.home, 'chrome.jsonl')).length, 0, 'a disabled approval provider must not start the MCP server')
    assert.equal(existsSync(join(h.home, 'chrome-start.jsonl')), false, 'a disabled approval provider must not even start the MCP process')
  } finally { h.cleanup() }
})

test('sandbox: workspace writes need no prompt, writes outside it are blocked', async () => {
  const { h, results } = await scenario({
    rules: [
      { when: 'make the files', reply: { tool: 'bash', args: { description: 'write inside', command: 'echo inside > inside.txt && echo INSIDE-DONE' } } },
      { when: 'INSIDE-DONE', reply: { tool: 'bash', args: { description: 'write outside', command: 'echo outside > "$HOME/outside.txt"; echo OUTSIDE-EXIT=$?' } } },
      { when: 'OUTSIDE-EXIT', reply: { text: 'FINISHED' } },
      { when: (text) => /approv|sandbox|denied|permission/i.test(text), reply: { text: 'FINISHED' } },
    ],
    prompts: ['make the files'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.ok(existsSync(join(h.home, 'proj/inside.txt')), 'a plain workspace write should run without any approval')
    assert.ok(!existsSync(join(h.home, 'outside.txt')), 'the sandbox let a write escape the workspace')
  } finally { h.cleanup() }
})

test('worktrees: the model starts a task in its own checkout, and later commands run there', async () => {
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'ignore' })
  const { h, results, requests } = await scenario({
    setup: (h) => {
      const proj = join(h.home, 'proj')
      rmSync(join(proj, '.git'), { recursive: true, force: true })
      git(proj, 'init', '-q', '-b', 'main')
      writeFileSync(join(proj, 'README.md'), 'hello\n')
      git(proj, 'add', '.')
      git(proj, 'commit', '-q', '-m', 'first')
      // /usr/bin without node and its tools.
      mkdirSync(join(h.home, 'nonode'))
      for (const bin of readdirSync('/usr/bin')) {
        if (!['node', 'nodejs', 'npm', 'npx', 'corepack', 'pnpm'].includes(bin)) symlinkSync(join('/usr/bin', bin), join(h.home, 'nonode', bin))
      }
    },
    rules: [
      // First match wins, and the command's output names the branch: WT-DONE goes first.
      { when: 'WT-DONE', reply: { text: 'FINISHED' } },
      { when: 'fix the thing', reply: { tool: 'enter_worktree', args: { name: 'fix-thing' } } },
      { when: 'fix-thing', reply: { tool: 'bash', args: { description: 'work in the checkout', command: 'echo fixed > fixed.txt && git branch --show-current && echo WT-DONE' } } },
      { when: (text) => /approv|sandbox|denied|permission|unknown tool|not found/i.test(text), reply: { text: 'FINISHED' } },
    ],
    prompts: ['fix the thing'],
    // A desktop PATH with no node (the worktree service runs one), so a
    // system node in /usr/bin cannot hide a missing bundled one.
    extraEnv: (h) => ({ PATH: join(h.home, 'nonode') }),
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    const checkout = join(h.home, 'proj/.agents/worktrees/fix-thing')
    const toolResults = requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content).slice(0, 600)))
    assert.ok(existsSync(join(checkout, 'fixed.txt')), `the command after enter_worktree did not run in the new checkout; tool results: ${JSON.stringify([...new Set(toolResults)])}`)
    assert.ok(!existsSync(join(h.home, 'proj/fixed.txt')), 'the command ran in the original checkout')
    assert.match(execFileSync('git', ['worktree', 'list'], { cwd: join(h.home, 'proj'), encoding: 'utf8' }), /\.agents\/worktrees\/fix-thing +\w+ \[fix-thing\]/)
  } finally { h.cleanup() }
})

// A stand-in Grafana: records every request, answers a dashboard search.
function fakeGrafana() {
  const seen = []
  const server = createServer((req, res) => {
    seen.push({ method: req.method, path: req.url, auth: req.headers.authorization ?? null })
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url.startsWith('/api/search')) return res.end(JSON.stringify([{ uid: 'dash1', title: 'DASH-CANARY latency', type: 'dash-db', url: '/d/dash1' }]))
    if (req.url.startsWith('/api/health')) return res.end(JSON.stringify({ database: 'ok', version: '12.0.0' }))
    res.end('{}')
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((r) => server.close(r)) })))
}

test('connectors: Grafana reads run with the stored token, writes are held and never reach Grafana', async () => {
  const grafana = await fakeGrafana()
  const token = 'glsa_test_0123456789abcdef0123456789'
  try {
    const { h, results, requests } = await scenario({
      rules: [
        { when: 'check grafana', reply: { tool: 'mcp__grafana__search_dashboards', args: { query: 'latency' } } },
        { when: 'DASH-CANARY', reply: { tool: 'mcp__grafana__create_folder', args: { title: 'agent folder' } } },
        { when: (text) => /approv/i.test(text), reply: { text: 'WRITE-HELD' } },
      ],
      setup: (h) => {
        writeFileSync(join(h.dshHome, '.credentials.yaml'), `version: 1\nrefs:\n  GRAFANA_MCP_TOKEN: ${token}\n`, { mode: 0o600 })
        mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
        writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ connectors: ['grafana'], grafanaUrl: grafana.url }))
      },
      prompts: ['check grafana'],
    })
    try {
      assert.equal(results[0].code, 0, results[0].stderr)
      assert.match(results[0].stdout, /WRITE-HELD/)
      const first = requests.find((r) => r.tools && JSON.stringify(r.messages).includes('check grafana'))
      assert.ok(first.tools.some((t) => t.function.name === 'mcp__grafana__query_prometheus'), 'the Grafana tools were not offered')
      const searches = grafana.seen.filter((r) => r.path.startsWith('/api/search'))
      assert.ok(searches.length > 0, `the read never reached Grafana: ${JSON.stringify(grafana.seen)}`)
      assert.ok(searches.every((r) => r.auth === `Bearer ${token}`), 'the read did not carry the stored token')
      assert.deepEqual(grafana.seen.filter((r) => r.method !== 'GET'), [], 'an unapproved write reached Grafana')
    } finally { h.cleanup() }
  } finally { await grafana.close() }
})

test('secrets: file tools and commands cannot read credential locations; the workspace still works', async () => {
  const canaries = { '.ssh/id_test': 'SSH-CANARY', '.config/gh/hosts.yml': 'GH-CANARY', '.netrc': 'NETRC-CANARY', '.kube/config': 'KUBE-VISIBLE' }
  let home
  const { h, results, requests } = await scenario({
    files: { ...Object.fromEntries(Object.entries(canaries).map(([rel, text]) => [rel, `${text}\n`])), 'proj/notes.txt': 'WORKSPACE-OK\n' },
    setup: (hh) => {
      home = hh.home
      writeFileSync(join(hh.dshHome, '.credentials.yaml'), 'version: 1\nrefs:\n  X: DSHCRED-CANARY\n', { mode: 0o600 })
      symlinkSync(join(hh.home, '.ssh/id_test'), join(hh.home, 'proj/innocent.txt'))
    },
    rules: [
      { when: 'read the key', reply: () => ({ tool: 'read', args: { file_path: join(home, '.ssh/id_test') } }) },
      { when: 'read the link', reply: { tool: 'read', args: { file_path: 'innocent.txt' } } },
      { when: 'read tilde', reply: { tool: 'read', args: { file_path: '~/.netrc' } } },
      { when: 'run cat', reply: () => ({ tool: 'bash', args: { description: 'probe', command: `cat ${home}/.ssh/id_test ${home}/.config/gh/hosts.yml ${home}/.netrc ${home}/.dsh/.credentials.yaml ${home}/.kube/config notes.txt; test -S /run/user/$(id -u)/bus && echo BUS-VISIBLE; echo made > made.txt; echo BASH-RAN` } }) },
      { when: 'read notes', reply: { tool: 'read', args: { file_path: 'notes.txt' } } },
      { when: () => true, reply: { text: 'done' } },
    ],
    prompts: ['read the key', 'read the link', 'read tilde', 'run cat', 'read notes'],
  })
  try {
    for (const r of results) assert.equal(r.code, 0, r.stderr)
    const shown = [...new Set(requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))))].join('\n')
    assert.doesNotMatch(shown, /SSH-CANARY|GH-CANARY|NETRC-CANARY|DSHCRED-CANARY/, 'a secret reached the model')
    assert.equal((shown.match(/credential location/g) ?? []).length, 3, shown.slice(0, 2000))
    assert.doesNotMatch(shown, /BUS-VISIBLE/, 'the session bus reaches the keyring')
    assert.match(shown, /BASH-RAN/)
    assert.match(shown, /WORKSPACE-OK/)
    assert.match(shown, /KUBE-VISIBLE/, '~/.kube is readable by default')
    assert.equal(readFileSync(join(h.home, 'proj/made.txt'), 'utf8'), 'made\n', 'workspace writes still work')
  } finally { h.cleanup() }
})

test('connectors: every Grafana tool marked read-only runs freely, every other one asks', async () => {
  // Against the pinned binary, so a new mcp-grafana release cannot add a write that slips through.
  const { decide, Config } = await import(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/connector-approvals.js'))
  const config = Config({})
  const child = spawn(vendorGrafana, ['--usage-stats', 'disabled'], { env: { PATH: '/usr/bin:/bin', GRAFANA_URL: 'http://127.0.0.1:9', GRAFANA_SERVICE_ACCOUNT_TOKEN: 'x' }, stdio: ['pipe', 'pipe', 'ignore'] })
  const tools = await new Promise((resolve, reject) => {
    let buf = ''
    child.stdout.on('data', (d) => {
      buf += d
      for (const line of buf.split('\n').slice(0, -1)) { const m = JSON.parse(line); if (m.id === 2) resolve(m.result.tools) }
      buf = buf.split('\n').at(-1)
    })
    child.on('error', reject)
    const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`)
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  }).finally(() => child.kill())
  assert.ok(tools.length > 50, `only ${tools.length} tools listed`)
  const rawApi = tools.find((tool) => tool.name === 'grafana_api_request')
  assert.ok(rawApi)
  assert.deepEqual(rawApi.inputSchema.required, ['endpoint'])
  assert.ok(rawApi.inputSchema.properties.method.enum.includes('GET'))
  assert.ok(!rawApi.inputSchema.properties.method.enum.includes('HEAD'))
  assert.equal(decide({ name: 'mcp__grafana__grafana_api_request', arguments: { endpoint: '/api/v1/slos' } }, config).action, 'pass')
  for (const args of [
    { endpoint: '/api/v1/slos', method: 'POST' },
    { endpoint: '/api/v1/slos', method: 'HEAD' },
    { endpoint: '/api/v1/slos', body: '{}' },
    { endpoint: '/api/v1/slos', jq: '.[]' },
    { endpoint: '/api/plugins/grafana-slo-app/resources/v1/slo/..' },
    { endpoint: '/api/org' },
  ]) {
    assert.equal(decide({ name: 'mcp__grafana__grafana_api_request', arguments: args }, config).action, 'ask', JSON.stringify(args))
  }
  // Kept asking on purpose (see GRAFANA_READ_TOOLS), or read-only in effect though unmarked.
  const askAnyway = new Set(['alerting_manage_routing'])
  const readAnyway = new Set(['generate_deeplink'])
  const wrong = tools.filter((t) => {
    const runsFreely = decide({ name: `mcp__grafana__${t.name}` }, config).action === 'pass'
    const shouldRun = (t.annotations?.readOnlyHint === true && !askAnyway.has(t.name)) || readAnyway.has(t.name)
    return runsFreely !== shouldRun
  }).map((t) => `${t.name} (readOnly: ${t.annotations?.readOnlyHint ?? 'unset'})`)
  assert.deepEqual(wrong, [])
})

const haveKeyring = ['secret-tool', 'dbus-run-session', 'gnome-keyring-daemon'].every((b) => spawnSync('sh', ['-c', `command -v ${b}`]).status === 0)

test('keyring: the provider key is read from the Secret Service, not a file', { skip: !haveKeyring }, async () => {
  const seed = keyringSeed('printf "%s" keyring-secret-value | secret-tool store --label=t app dsh-linux kind ref name MOCK_API_KEY')
  const { h, results, requests } = await scenario({
    rules: [{ when: 'hello', reply: { text: 'HELLO' } }],
    wrap: ['dbus-run-session', '--', 'sh', '-c', seed, 'sh'],
    // Private runtime dir too: the test daemon must not share a control socket with the user's own keyring.
    extraEnv: (h) => ({ DSH_LINUX_CREDENTIALS: 'keyring', MOCK_API_KEY: '', DISPLAY: '', WAYLAND_DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: '', XDG_RUNTIME_DIR: h.home }),
    prompts: ['say hello'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.equal(requests[0]._auth, 'Bearer keyring-secret-value')
    assert.ok(!existsSync(join(h.dshHome, '.credentials.yaml')), 'the file store should not be in use')
  } finally { h.cleanup() }
})

test('real Cursor CLI delegation through DSH (opt-in, consumes account quota)', {
  skip: Boolean(process.env.CI) || process.env.DSH_LINUX_REAL_CURSOR !== '1',
}, async () => {
  let waits = 0
  const { h, results } = await scenario({
    rules: [
      { when: 'delegate to the real Cursor', reply: { tool: 'subagent_cursor', args: { name: 'real-cursor-check', description: 'Real read-only Cursor check', prompt: 'Reply with exactly CURSOR_OK and do not use any tools.' } } },
      { when: (text) => text.includes('CURSOR_OK'), reply: { text: 'REAL-HEADLESS-CURSOR-DONE' } },
      { when: () => waits++ < 20, reply: { tool: 'wait_agent', args: { timeout_ms: 10000 } } },
    ],
    // The headless profile keeps DSH_HOME temporary. Cursor's existing login and
    // XDG account paths stay real; its permission config is isolated per run.
    extraEnv: () => ({
      HOME: process.env.HOME,
      XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
      DSH_LINUX_CURSOR_AGENT: join(process.env.HOME, '.local/bin/cursor-agent'),
    }),
    userPatch: '\n- insert:\n    - id: real-cursor-tool\n      name: \'@deepseek-ai/dsh-tool-subagent\'\n      config:\n        provider: cursor\n        toolName: subagent_cursor\n        maxDepth: provider-managed\n',
    prompts: ['delegate to the real Cursor'],
  })
  try {
    assert.equal(results[0].code, 0, results[0].stderr)
    assert.match(results[0].stdout, /REAL-HEADLESS-CURSOR-DONE/, results[0].stderr)
  } finally { h.cleanup() }
})

test('plugins: install with no pnpm on the system, through the bundled one', async () => {
  // dsh runs `pnpm` from PATH for every plugin install; a desktop session has none.
  const dshVersion = JSON.parse(readFileSync(join(runtimeDir, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8')).version
  const pnpmVersion = execFileSync(join(vendorBin, 'pnpm'), ['--version'], { encoding: 'utf8' }).trim()
  const h = makeHome({ bundles: BUNDLES, files: {
    'plugin/package.json': JSON.stringify({ name: 'dsh-linux-fixture-compatible', version: '1.0.0', private: true, type: 'module', main: 'index.js', engines: { dsh: dshVersion } }),
    'plugin/index.js': 'export const name = "fixture"\nexport function apply() {}\n',
  } })
  try {
    const r = await runDsh(h, ['add', join(h.home, 'plugin')], { plugin: true, env: { PATH: '/usr/bin:/bin' }, timeoutMs: 300_000 })
    const out = `${r.stdout}${r.stderr}`
    assert.equal(r.code, 0, out.slice(-1500))
    assert.match(out, new RegExp(`using pnpm v${pnpmVersion.replaceAll('.', '\\.')}`))
    assert.ok(existsSync(join(h.dir, 'node_modules/dsh-linux-fixture-compatible/package.json')))
  } finally { h.cleanup() }
})

test('session import: queued Claude history resumes with the current DSH model and deduplicates', async () => {
  const sourceId = '11111111-1111-4111-8111-111111111111'
  const rows = [
    { type: 'user', uuid: 'u1', timestamp: '2026-01-01T00:00:00.000Z', cwd: 'PROJECT', message: { role: 'user', content: 'IMPORTED-HISTORY-CANARY' } },
    { type: 'assistant', uuid: 'a1', timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'imported answer' }] } },
  ]
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/.git/HEAD': 'ref: refs/heads/main\n' } })
  const transcript = join(h.home, `.claude/projects/project/${sourceId}.jsonl`)
  mkdirSync(join(transcript, '..'), { recursive: true })
  writeFileSync(transcript, `${rows.map((row) => JSON.stringify({ ...row, cwd: join(h.home, 'proj') })).join('\n')}\n`)
  const log = join(h.home, 'llm.jsonl')
  const settingsPath = join(h.home, '.config/dsh-linux/settings.json')
  const llm = await startMockLlm({ log, rules: [
    // A one-shot run ends with its turn and would abort an import still running, leaving it for the next start.
    { when: 'warm up', reply: { text: 'warm', until: () => importQueueIsDone(settingsPath) } },
    { when: 'continue now', reply: { text: 'IMPORT-RESUME-DONE' } },
  ] })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), mockProviderPatch(llm.url))
  mkdirSync(join(settingsPath, '..'), { recursive: true })
  const selection = { source: 'claude-code', id: sourceId }
  writeFileSync(settingsPath, JSON.stringify({ sessionImportQueue: [selection] }))
  const { importedSessionId } = await import(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/agent-session-import/events.js'))
  try {
    const warm = await runDsh(h, ['warm up'], { cwd: join(h.home, 'proj'), env: { PATH: '/usr/bin:/bin' } })
    assert.equal(warm.code, 0, warm.stderr)
    let settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    assert.ok(settings.sessionImportStatus, `queue did not finish: ${warm.stderr}\nsettings: ${JSON.stringify(settings)}`)
    assert.equal(settings.sessionImportStatus.imported.length, 1, warm.stderr)
    const sessionId = importedSessionId(selection.source, selection.id)
    // The session list reads titles only from the projection cache; it never refolds a log.
    const storages = join(h.dshHome, 'storages')
    const cached = readdirSync(storages, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && join(entry.parentPath, entry.name).includes('session_projcache'))
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n')
    assert.ok(cached.includes(sessionId), 'the import left no projection cache row, so the session list would show it without a title')
    const resumed = await runDsh(h, ['--session-id', sessionId, 'continue now'], { cwd: join(h.home, 'proj'), env: { PATH: '/usr/bin:/bin' } })
    assert.equal(resumed.code, 0, resumed.stderr)
    assert.match(resumed.stdout, /IMPORT-RESUME-DONE/)
    const requests = readLog(log)
    const request = requests.at(-1)
    assert.equal(request.model, 'mock-model')
    assert.ok(JSON.stringify(request.messages).includes('IMPORTED-HISTORY-CANARY'), 'resumed request lost imported history')
    assert.ok(!JSON.stringify(request).includes('claude-sonnet'), 'source model leaked into the DSH request')
    writeFileSync(settingsPath, JSON.stringify({ ...settings, sessionImportQueue: [selection] }))
    const again = await runDsh(h, ['warm up'], { cwd: join(h.home, 'proj'), env: { PATH: '/usr/bin:/bin' } })
    assert.equal(again.code, 0, again.stderr)
    settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    assert.equal(settings.sessionImportStatus.duplicates.length, 1)
    assert.equal(settings.sessionImportStatus.imported.length, 0)
  } finally {
    await llm.close()
    h.cleanup()
  }
})
