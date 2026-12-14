import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classify, decide, parseMcpName, preview, apply, Config } from '../src/connector-approvals.js'

const config = { trustedServers: ['memory'], readTools: [], askTools: [], maxPreviewChars: 600 }

test('classify: verbs decide, unknown names count as writes', () => {
  for (const name of ['search_threads', 'notion-search', 'notion-fetch', 'get_issue', 'list_events', 'slack_read_channel', 'whoami']) {
    assert.equal(classify(name), 'read', name)
  }
  for (const name of ['send_message', 'create_draft', 'notion-update-page', 'delete_event', 'slack_send_message_draft', 'trash_thread', 'frobnicate', 'search_and_delete']) {
    assert.equal(classify(name), 'write', name)
  }
})

test('review cases: spoofed trusted server, hidden write verbs, truncated names', () => {
  // A server named memory__x must not inherit the trusted "memory" server.
  assert.equal(decide({ name: 'mcp__memory__x__send_mail' }, config).action, 'ask')
  assert.equal(decide({ name: 'mcp__memory__mem_save' }, config).action, 'pass')
  assert.equal(classify('resolve_review_thread'), 'write')
  assert.equal(classify('search_and_replace'), 'write')
  assert.equal(classify('list_and_commit'), 'write')
  assert.equal(classify('get_thing_0123456789ab'), 'write', 'a hash-shortened name hides its verb')
  // Reads used constantly stay quiet.
  for (const name of ['query_prometheus', 'check_datasources_health', 'query_loki_logs', 'search_dashboards']) assert.equal(classify(name), 'read', name)
})

test('parseMcpName handles server names with single underscores', () => {
  assert.deepEqual(parseMcpName('mcp__claude_ai_Gmail__send_message'), { server: 'claude_ai_Gmail', tool: 'send_message' })
  assert.deepEqual(parseMcpName('mcp__github__get_me'), { server: 'github', tool: 'get_me' })
  assert.equal(parseMcpName('bash'), undefined)
})

test('decide: built-in tools pass, trusted servers pass, overrides win', () => {
  assert.equal(decide({ name: 'bash' }, config).action, 'pass')
  assert.equal(decide({ name: 'mcp__memory__mem_save' }, config).action, 'pass')
  assert.equal(decide({ name: 'mcp__gmail__send_message' }, config).action, 'ask')
  assert.equal(decide({ name: 'mcp__gmail__search_threads' }, config).action, 'pass')
  assert.equal(decide({ name: 'mcp__gmail__search_threads' }, { ...config, askTools: ['mcp__gmail__search_threads'] }).action, 'ask')
  assert.equal(decide({ name: 'mcp__x__frobnicate' }, { ...config, readTools: ['mcp__x__frobnicate'] }).action, 'pass')
})

test('preview truncates long payloads', () => {
  const text = preview({ body: 'x'.repeat(2000) }, 100)
  assert.ok(text.length < 200)
  assert.match(text, /more characters/)
})

test('apply: the pre-execute hook asks for writes and shows the payload', async () => {
  let hook
  const ctx = { on: (event, fn) => { assert.equal(event, 'tools/pre-execute'); hook = fn } }
  apply(ctx, config)
  const passed = await hook({ name: 'mcp__gmail__list_labels', arguments: {} }, () => 'next')
  assert.equal(passed, 'next')
  const asked = await hook({ name: 'mcp__gmail__send_message', arguments: { to: 'a@example.com', body: 'hi' } }, () => 'next')
  assert.equal(asked.kind, 'ask')
  assert.match(asked.reason, /gmail/)
  assert.match(asked.reason, /a@example\.com/)
})

test('write verbs hidden behind a read verb still ask', () => {
  for (const name of ['list_then_sync', 'fetch_and_acknowledge', 'get_or_open', 'list_and_silence', 'find_and_dismiss']) assert.equal(classify(name), 'write', name)
})

test('the GitLab reads the verb rule gets wrong pass by default; GitLab writes still ask', () => {
  const defaults = Config({})
  for (const tool of ['list_merge_requests', 'get_merge_request', 'get_commit', 'validate_ci_file']) {
    assert.equal(decide({ name: `mcp__gitlab__${tool}` }, defaults).action, 'pass', tool)
  }
  for (const tool of ['accept_merge_request', 'save_merge_request', 'save_merge_request_review', 'add_commit', 'save_note', 'delete_pipeline', 'apply_suggestion']) {
    assert.equal(decide({ name: `mcp__gitlab__${tool}` }, defaults).action, 'ask', tool)
  }
  // The exception is for the GitLab connector only: another server's tool of the same name still asks.
  assert.equal(decide({ name: 'mcp__other__get_merge_request' }, defaults).action, 'ask')
})

test("decide: dsh's on-demand loader passes for every server; the server's own tools still follow the verb rule", () => {
  assert.equal(decide({ name: 'mcp__notion__load_tools', arguments: { tools: ['notion-search'] } }, config).action, 'pass')
  assert.equal(decide({ name: 'mcp__tencent-docs__load_tools' }, config).action, 'pass')
  assert.equal(decide({ name: 'mcp__notion__notion-create-pages' }, config).action, 'ask')
  assert.equal(decide({ name: 'mcp__notion__load_tools_and_send' }, config).action, 'ask')
  // Only the parsed tool name counts: a write whose name merely ends in __load_tools still asks.
  assert.equal(decide({ name: 'mcp__x__delete__load_tools' }, config).action, 'ask')
  assert.equal(decide({ name: 'mcp__notion__load_tools' }, { ...config, askTools: ['mcp__notion__load_tools'] }).action, 'ask')
})

test('apply: with approval prompts off, a write is refused with the real reason', async () => {
  let hook
  const session = { id: 's1' }
  const policies = new Map([[session, 'never']])
  const ctx = {
    on: (event, fn) => { hook = fn },
    approval: { effectivePolicy: (s) => policies.get(s) ?? 'ask' },
  }
  apply(ctx, config)
  const refused = await hook({ name: 'mcp__notion__notion-create-pages', arguments: {}, agent: { session } }, () => 'next')
  assert.equal(refused.kind, 'deny')
  assert.match(refused.reason, /notion-create-pages/)
  assert.match(refused.reason, /approval prompts are off/i)
  assert.doesNotMatch(refused.reason, /user rejected/i)
  // A subagent or teammate can't fix this by switching presets; it must hand the write back.
  assert.match(refused.reason, /Agent Team teammate/)
  assert.match(refused.reason, /hand the write back to the main agent/i)
  // Reads still run, and a session that asks still asks.
  assert.equal(await hook({ name: 'mcp__notion__notion-search', arguments: {}, agent: { session } }, () => 'next'), 'next')
  const asked = await hook({ name: 'mcp__notion__notion-create-pages', arguments: {}, agent: { session: { id: 's2' } } }, () => 'next')
  assert.equal(asked.kind, 'ask')
})
