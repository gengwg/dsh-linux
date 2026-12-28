import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { classify, decide, parseMcpName, preview, apply, Config } from '../src/connector-approvals.js'

const config = { trustedServers: ['memory'], readTools: [], askTools: [], maxPreviewChars: 600 }

test('classify: verbs decide, unknown names count as writes', () => {
  for (const name of ['search_threads', 'notion-search', 'notion-fetch', 'get_issue', 'list_events', 'whoami']) {
    assert.equal(classify(name), 'read', name)
  }
  assert.equal(classify('slack_read_channel', 'slack'), 'read')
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

test('classify: a read word used as a noun does not make a write look like a read', () => {
  for (const name of [
    'drop_view', 'query_drop_table', 'toggle_status', 'transition_issue_status', 'purge_search_index', 'flush_query_cache',
    'destroy_preview', 'refund_status', 'toggle_read', 'promote_read_replica', 'rotate_status_list', 'find_and_purge',
    'reorder_list', 'rebuild_search', 'abort_search', 'rotate_and_fetch', 'fetch_and_rollback', 'get_and_ban', 'list_and_reboot', 'get_or_provision', 'find_and_upsert',
    'unsubscribe_from_list', 'x_unfollow_list', 'unarchive_list', 'unshare_list', 'complete_list_item', 'sort_list', 'empty_list',
  ]) assert.equal(classify(name), 'write', name)
  // Everyday reads of common servers that put the noun first.
  for (const name of [
    'notion-calendar-list-events', 'notion-calendar-list-calendars', 'pods_list', 'pods_list_in_namespace', 'events_list',
    'resources_list', 'helm_list', 'channels_list', 'actions_list',
  ]) assert.equal(classify(name), 'read', name)
  // The leading verb decides; get, list and the like say "read" anywhere, read and search also at the end.
  for (const name of ['view_file', 'status', 'count_rows', 'preview_page', 'jira_get_issue', 'ui_get', 'issue_read', 'notion-memory-search', 'retrieve_refund', 'get_issue_status']) {
    assert.equal(classify(name), 'read', name)
  }
  // The server's own name in front of the verb is skipped, but it cannot hide a write verb.
  assert.equal(classify('slack_search_channels', 'claude_ai_Slack'), 'read')
  assert.equal(classify('slack_search_channels', 'chat'), 'write')
  assert.equal(classify('drop_view', 'drop'), 'write')
  assert.equal(decide({ name: 'mcp__slack__slack_search_users' }, config).action, 'pass')
  assert.equal(decide({ name: 'mcp__db__drop_view' }, config).action, 'ask')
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
  const ctx = {
    on: (event, fn) => { assert.equal(event, 'tools/pre-execute'); hook = fn },
    tools: { guard: () => {} },
  }
  await apply(ctx, config)
  const passed = await hook({ name: 'mcp__gmail__list_labels', arguments: {} }, () => 'next')
  assert.equal(passed, 'next')
  const asked = await hook({ name: 'mcp__gmail__send_message', arguments: { to: 'a@example.com', body: 'hi' } }, () => 'next')
  assert.equal(asked.kind, 'ask')
  assert.match(asked.reason, /gmail/)
  assert.match(asked.reason, /a@example\.com/)
})

test('apply: Chrome startup rejection leaves unrelated connector approvals active', async () => {
  let guard
  let hook
  const warnings = []
  const ctx = {
    on: (event, fn) => { assert.equal(event, 'tools/pre-execute'); hook = fn },
    tools: { guard: (fn) => { guard = fn } },
    plugin: () => ({ await: async () => { throw new Error('browser offline') } }),
    logger: { warn: (...args) => warnings.push(args.join(' ')) },
  }
  const previous = process.env.DSH_LINUX_CLAUDE_CHROME
  process.env.DSH_LINUX_CLAUDE_CHROME = '/fake/claude'
  try {
    await apply(ctx, config)
    assert.equal(typeof guard, 'function')
    assert.equal(typeof hook, 'function')
    assert.equal(guard({ name: 'mcp__gmail__send_message', arguments: {} }), undefined)
    const verdict = await hook({ name: 'mcp__gmail__send_message', arguments: {} }, () => 'next')
    assert.equal(verdict.kind, 'ask')
    assert.match(warnings.join('\n'), /browser offline|startup failed/)
  } finally {
    if (previous === undefined) delete process.env.DSH_LINUX_CLAUDE_CHROME
    else process.env.DSH_LINUX_CLAUDE_CHROME = previous
  }
})

test('write verbs hidden behind a read verb still ask', () => {
  for (const name of ['list_then_sync', 'fetch_and_acknowledge', 'get_or_open', 'list_and_silence', 'find_and_dismiss']) assert.equal(classify(name), 'write', name)
})

test('Grafana API passes reviewed alert-rule reads', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const call = (args) => ({ name: 'mcp__grafana__grafana_api_request', arguments: args })
  const detail = '/apis/rules.alerting.grafana.app/v0alpha1/namespaces/stacks-1470159/alertrules/fg1q917lvbb41b'
  const list = '/apis/rules.alerting.grafana.app/v0alpha1/namespaces/stacks-1470159/alertrules'
  for (const args of [
    { endpoint: detail, method: 'GET' },
    { endpoint: detail, method: 'GET', jq: '{name: .metadata.name, paused: .spec.paused, state: .status.state, execErrState: .spec.execErrState, interval: .spec.trigger.interval}' },
    { endpoint: list, jq: '{metadata: .metadata, query: .query, description: .description, objectives: .objectives, annotations: .alerting.annotations, labels: .alerting.labels, expression: .expression, folder: .folder, folder_uid: .folder.uid, rule_group: .rule_group, state: .state, source_datasource: .source_datasource, destination_datasource: .destination_datasource, provenance: .provenance, status: .status}' },
  ]) {
    assert.equal(decide(call(args), defaults).action, 'pass', JSON.stringify(args))
  }
  for (const args of [
    { endpoint: detail, method: 'POST' },
    { endpoint: detail, method: 'GET', body: '{}' },
    { endpoint: detail, method: 'GET', headers: { 'X-Method': 'POST' } },
    { endpoint: detail, method: 'GET', jq: '.[]' },
    { endpoint: detail, method: 'GET', jq: '{query: .spec.query} | .[]' },
    { endpoint: detail, method: 'GET', jq: '{env: $ENV}' },
    { endpoint: detail, method: 'GET', jq: '{env: $__env}' },
    { endpoint: detail, method: 'GET', jq: '{query: tostring(.spec.query)}' },
    { endpoint: detail, method: 'GET', jq: '{name: .metadata.name' },
    { endpoint: detail, method: 'GET', jq: '{a: {b: {c: .x}}}' },
    { endpoint: `${detail}/rules`, method: 'GET' },
    { endpoint: '/apis/rules.alerting.grafana.app/v0alpha1/namespaces/stacks-1470159/alertrules/..', method: 'GET' },
    { endpoint: '/api/org', method: 'GET', jq: '{name: .metadata.name}' },
  ]) {
    assert.equal(decide(call(args), defaults).action, 'ask', JSON.stringify(args))
  }
})

test('Grafana API accepts only bounded dot-path object projections', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const call = (args) => ({ name: 'mcp__grafana__grafana_api_request', arguments: args })
  const endpoint = '/api/plugins/grafana-slo-app/resources/v1/slo/slo-123'
  for (const args of [
    { endpoint, method: 'GET', jq: '{name: .metadata.name, paused: .spec.paused, state: .status.state, execErrState: .spec.execErrState, interval: .spec.trigger.interval}' },
    { endpoint, method: 'GET', jq: '{metadata: {resourceVersion: .metadata.resourceVersion, generation: .metadata.generation, annotations: .metadata.annotations}, paused: .spec.paused, state: .status.state}' },
    { endpoint, method: 'GET', jq: '{\n metadata: { name: .metadata.name },\n query: .spec.query,\n annotations: .alerting.annotations,\n state: .status.state\n}' },
  ]) {
    assert.equal(decide(call(args), defaults).action, 'pass', JSON.stringify(args))
  }
  for (const args of [
    { endpoint, method: 'GET', jq: '.[]' },
    { endpoint, method: 'GET', jq: '{query: .spec.query} | .[]' },
    { endpoint, method: 'GET', jq: '{env: $ENV}' },
    { endpoint, method: 'GET', jq: '{env: $__env}' },
    { endpoint, method: 'GET', jq: '{query: tostring(.spec.query)}' },
    { endpoint, method: 'GET', jq: '{name: .metadata.name' },
    { endpoint, method: 'GET', jq: '{a: {b: {c: .x}}}' },
    { endpoint, method: 'GET', jq: '{"name": .metadata.name}' },
    { endpoint, method: 'GET', jq: `{${'a'.repeat(2001)}: .metadata.name}` },
  ]) {
    assert.equal(decide(call(args), defaults).action, 'ask', JSON.stringify(args))
  }
})

test('Grafana API passes reviewed SLO reads and rejects other calls', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const call = (args) => ({ name: 'mcp__grafana__grafana_api_request', arguments: args })
  for (const args of [
    { endpoint: '/api/v1/slos' },
    { endpoint: '/api/v1/slos', method: 'GET' },
    { endpoint: '/api/plugins/grafana-slo-app/resources/v1/slo/slo-123', method: 'GET' },
  ]) {
    assert.equal(decide(call(args), defaults).action, 'pass', JSON.stringify(args))
  }
  for (const args of [
    {},
    { endpoint: null },
    { endpoint: '/api/serviceaccounts' },
    { endpoint: '/api/v1/slos?query=private' },
    { endpoint: '/api/plugins/grafana-slo-app/resources/v1/slo/slo-123/rules' },
    { endpoint: '/api/plugins/grafana-slo-app/resources/v1/slo/..' },
    { endpoint: '/api/plugins/grafana-slo-app/resources/v1/slo/%2e%2e' },
    { endpoint: `/api/plugins/grafana-slo-app/resources/v1/slo/${'a'.repeat(256)}` },
    { endpoint: '/api/v1/slos#fragment' },
    { endpoint: 'https://evil.example/api/v1/slos' },
    { endpoint: '/api/v1/slos', method: 'HEAD' },
    { endpoint: '/api/v1/slos', method: 'POST' },
    { endpoint: '/api/v1/slos', method: 'DELETE' },
    { endpoint: '/api/v1/slos', body: '{}' },
    { endpoint: '/api/v1/slos', headers: { 'X-Method': 'POST' } },
    { endpoint: '/api/v1/slos', jq: '.[]' },
    { endpoint: '/api/v1/slos', unexpected: true },
  ]) {
    assert.equal(decide(call(args), defaults).action, 'ask', JSON.stringify(args))
  }
  assert.equal(decide({ name: 'mcp__other__grafana_api_request', arguments: { endpoint: '/api/v1/slos' } }, defaults).action, 'ask')
  const customRead = { ...defaults, readTools: ['mcp__grafana__grafana_api_request'] }
  assert.equal(decide(call({ endpoint: '/api/org' }), customRead).action, 'pass', 'an operator readTools grant keeps its existing precedence')
})

test('the GitLab reads the verb rule gets wrong pass by default; GitLab writes still ask', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  for (const tool of ['list_merge_requests', 'get_merge_request', 'get_commit', 'validate_ci_file']) {
    assert.equal(decide({ name: `mcp__gitlab__${tool}` }, defaults).action, 'pass', tool)
  }
  for (const tool of ['accept_merge_request', 'save_merge_request', 'save_merge_request_review', 'add_commit', 'save_note', 'delete_pipeline', 'apply_suggestion']) {
    assert.equal(decide({ name: `mcp__gitlab__${tool}` }, defaults).action, 'ask', tool)
  }
  // The exception is for the GitLab connector only: another server's tool of the same name still asks.
  assert.equal(decide({ name: 'mcp__other__get_merge_request' }, defaults).action, 'ask')
})

test('GitHub reads pass even when their nouns are write verbs; GitHub writes still ask', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const reads = [
    'get_commit', 'get_file_contents', 'get_label', 'get_latest_release', 'get_me', 'get_release_by_tag', 'get_tag',
    'get_team_members', 'get_teams', 'issue_read', 'list_branches', 'list_commits', 'list_issue_fields',
    'list_issue_types', 'list_issues', 'list_pull_requests', 'list_releases', 'list_repository_collaborators',
    'list_tags', 'pull_request_read', 'search_code', 'search_commits', 'search_issues', 'search_pull_requests',
    'search_repositories', 'search_users', 'ui_get',
  ]
  for (const tool of reads) assert.equal(decide({ name: `mcp__github__${tool}` }, defaults).action, 'pass', tool)
  for (const tool of ['add_issue_comment', 'create_branch', 'create_issue', 'create_or_update_file', 'create_pull_request', 'create_tag', 'delete_file', 'merge_pull_request', 'run_secret_scanning', 'update_issue']) {
    assert.equal(decide({ name: `mcp__github__${tool}` }, defaults).action, 'ask', tool)
  }
  assert.equal(decide({ name: 'mcp__other__get_tag' }, defaults).action, 'ask')
})

test('Slack drafts pass without posting; messages, schedules and other Slack writes still ask', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  assert.equal(decide({ name: 'mcp__slack__slack_send_message_draft' }, defaults).action, 'pass')
  for (const tool of ['slack_send_message', 'slack_schedule_message', 'slack_create_canvas', 'slack_update_canvas', 'slack_complete_file_upload', 'slack_create_list', 'slack_update_list', 'slack_add_list_record', 'slack_update_list_record', 'slack_add_list_comment', 'slack_update_list_comment', 'slack_create_conversation', 'slack_add_reaction']) {
    assert.equal(decide({ name: `mcp__slack__${tool}` }, defaults).action, 'ask', tool)
  }
  assert.equal(decide({ name: 'mcp__other__slack_send_message_draft' }, defaults).action, 'ask')
  const explicit = { ...defaults, askTools: ['mcp__slack__slack_send_message_draft'] }
  assert.equal(decide({ name: 'mcp__slack__slack_send_message_draft' }, explicit).action, 'ask')
})

test('Slack draft exception follows the connector no-share contract', () => {
  const tool = JSON.parse(readFileSync(new URL('./fixtures/slack-send-message-draft.json', import.meta.url), 'utf8'))
  assert.match(tool.description, /Drafts & Sent/)
  assert.match(tool.description, /attached_draft_exists/)
  assert.match(tool.description, /fails with error code/)
})

test('glab MCP: only explicitly reviewed reads and the on-demand loader pass', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const reads = [
    'load_tools',
    'glab_mr_list', 'glab_mr_view', 'glab_mr_diff', 'glab_mr_approvers', 'glab_mr_issues',
    'glab_issue_list', 'glab_issue_view', 'glab_ci_list', 'glab_ci_get', 'glab_ci_status',
    'glab_ci_trace', 'glab_incident_list', 'glab_iteration_list', 'glab_label_list',
    'glab_release_list', 'glab_release_view', 'glab_repo_contributors',
    'glab_repo_list', 'glab_repo_search', 'glab_repo_view', 'glab_schedule_list',
    'glab_todo_list', 'glab_user_events', 'glab_version',
  ]
  for (const tool of reads) assert.equal(decide({ name: `mcp__gitlab__${tool}` }, defaults).action, 'pass', tool)
  for (const tool of ['glab_api', 'glab_incident_view', 'glab_issue_board_view', 'glab_label_get', 'glab_milestone_get', 'glab_milestone_list', 'glab_search_semantic', 'glab_mr_update', 'glab_mr_merge', 'glab_ci_artifact', 'glab_release_download', 'glab_securefile_get', 'glab_token_list', 'glab_mcp_serve', 'glab_auth_status', 'glab_ci_lint', 'glab_ci_config_compile', 'glab_future_read']) {
    assert.equal(decide({ name: `mcp__gitlab__${tool}` }, defaults).action, 'ask', tool)
  }
  assert.equal(decide({ name: 'mcp__other__glab_mr_list' }, defaults).action, 'ask')
})

test('glab API passes only the reviewed user endpoint as a bodyless GET or HEAD', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const api = (args) => ({ name: 'mcp__gitlab__glab_api', arguments: args })
  for (const args of [
    { args: ['user'] },
    { args: ['user'], flags: { method: 'GET', include: true, paginate: true, silent: false, output: 'ndjson' }, limit: 50, offset: 0 },
    { args: ['user'], flags: { method: 'HEAD' } },
  ]) {
    assert.equal(decide(api(args), defaults).action, 'pass', JSON.stringify(args))
  }
  for (const args of [
    {},
    { args: [] },
    { args: [null] },
    { args: [42] },
    { args: [{}] },
    { args: ['user', 'projects'] },
    { args: ['--delete'] },
    { args: ['projects/123/releases'] },
    { args: ['projects/:fullpath/repository/branches/main'] },
    { args: ['personal_access_tokens'] },
    { args: ['projects/123/variables'] },
    { args: ['projects/123/secure_files/1/download'] },
    { args: ['projects/123/ci/lint?dry_run=true&include_jobs=true'] },
    { args: ['https://evil.example/user'] },
    { args: ['//evil.example/user'] },
    { args: ['user'], flags: { method: 'POST' } },
    { args: ['user'], flags: { method: 'PUT' } },
    { args: ['user'], flags: { method: 'PATCH' } },
    { args: ['user'], flags: { method: 'DELETE' } },
    { args: ['user'], flags: { method: 'GET', field: ['query=@/etc/passwd'] } },
    { args: ['user'], flags: { method: 'GET', raw_field: ['query=x'] } },
    { args: ['user'], flags: { form: ['file=@/etc/passwd'] } },
    { args: ['user'], flags: { input: '/etc/passwd' } },
    { args: ['user'], flags: { hostname: 'evil.example' } },
    { args: ['user'], flags: { header: ['X-HTTP-Method-Override: POST'] } },
    { args: ['user'], flags: { include: 'true' } },
    { args: ['user'], flags: { paginate: 1 } },
    { args: ['user'], flags: { output: 'text' } },
    { args: ['user'], limit: 1e100 },
    { args: ['user'], offset: 1e100 },
    { args: ['user'], unexpected: true },
  ]) {
    assert.equal(decide(api(args), defaults).action, 'ask', JSON.stringify(args))
  }
})

test('glab API passes numeric-project pipeline reads with bounded query parameters', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const api = (args, flags) => ({ name: 'mcp__gitlab__glab_api', arguments: { args: [args], flags, limit: 20000 } })
  for (const call of [
    api('projects/123/pipelines?ref=main&per_page=10'),
    api('projects/123/pipelines', { method: 'HEAD' }),
    api('projects/123/pipelines?page=2&per_page=100&ref=feature%2Fapi'),
  ]) {
    assert.equal(decide(call, defaults).action, 'pass', JSON.stringify(call))
  }
  for (const call of [
    api('projects/:fullpath/pipelines'),
    api('projects/123/pipelines/456'),
    api('projects/123/pipelines?ref=main&unknown=x'),
    api('projects/123/pipelines?ref=%ZZ'),
    api('projects/123/pipelines?ref=main%'),
    api('projects/123/pipelines?ref=a%26private_token%3Dx'),
    api('projects/123/pipelines?ref=..%2Fmain'),
    api('projects/123/pipelines?ref=feature%2F.lock'),
    api('projects/123/pipelines?ref=main.lock'),
    api('projects/123/pipelines?ref=main.'),
    api('projects/123/pipelines?ref=feature%2F%2Fmain'),
    api('projects/123/pipelines?ref=%2e%2e'),
    api('projects/123/pipelines?ref=a+b'),
    api('projects/123/pipelines?ref=..%2F'),
    api('projects/123/pipelines?ref=main&ref=other'),
    api('projects/123/pipelines?per_page=101'),
    api('projects/123/pipelines?page=0'),
    api('projects/123/pipelines?ref=main', { method: 'POST' }),
    api('https://evil.example/projects/123/pipelines'),
  ]) {
    assert.equal(decide(call, defaults).action, 'ask', JSON.stringify(call))
  }
})

test('glab API passes only simple numeric-project branch reads', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const api = (endpoint, flags) => ({ name: 'mcp__gitlab__glab_api', arguments: { args: [endpoint], flags } })
  assert.equal(decide(api('projects/123/repository/branches/main'), defaults).action, 'pass')
  assert.equal(decide(api('projects/123/repository/branches/release-1.2', { method: 'HEAD' }), defaults).action, 'pass')
  assert.equal(decide(api('projects/123/repository/branches/feature%2Fapi'), defaults).action, 'pass')
  assert.equal(decide(api('projects/123/repository/branches/feature%2fapi'), defaults).action, 'pass')
  for (const endpoint of [
    'projects/:fullpath/repository/branches/main',
    'projects/123/repository/branches/feature/api',
    'projects/123/repository/branches/feature%2F.lock',
    'projects/123/repository/branches/main%2Elock',
    'projects/123/repository/branches/%2e%2e',
    'projects/123/repository/branches/%ZZ',
    'projects/123/repository/branches/feature%252Fapi',
    'projects/123/repository/branches/main/..',
    'projects/123/repository/branches/main.lock',
    'projects/123/repository/branches/main.',
    'projects/123/repository/branches/main?private=true',
    'projects/123/repository/branches/main/files',
  ]) {
    assert.equal(decide(api(endpoint), defaults).action, 'ask', endpoint)
  }
  assert.equal(decide(api('projects/123/repository/branches/main', { method: 'DELETE' }), defaults).action, 'ask')
})

test('glab MCP: reviewed reads accept a leading repo positional pair', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const call = (args) => ({
    name: 'mcp__gitlab__glab_ci_list',
    arguments: { args, flags: { ref: 'main', per_page: 3 }, limit: 12000 },
  })
  assert.equal(decide(call(['--repo', 'group/subgroup/project']), defaults).action, 'pass')
  assert.equal(decide({
    name: 'mcp__gitlab__glab_mr_view',
    arguments: { args: ['--repo', 'group/project', '123'] },
  }, defaults).action, 'pass')
  for (const args of [
    ['--repo'],
    ['--repo', 'https://evil.example/group/project'],
    ['--repo', 'group/project', 'delete'],
    ['--repo', 'group/one', '--repo', 'group/two'],
    ['group/project', '--repo'],
    ['--repo', '--evil'],
  ]) {
    assert.equal(decide(call(args), defaults).action, 'ask', JSON.stringify(args))
  }
})

test('glab MCP: reviewed read tools validate their actual positional schemas', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  for (const [tool, positional] of [
    ['glab_ci_trace', '123'],
    ['glab_ci_trace', 'lint'],
    ['glab_incident_view', '7'],
    ['glab_label_get', '42'],
    ['glab_milestone_get', '4'],
    ['glab_release_view', 'v1.2.3'],
  ]) {
    assert.equal(decide({ name: `mcp__gitlab__${tool}`, arguments: { args: [positional] } }, defaults).action, 'pass', tool)
    assert.equal(decide({ name: `mcp__gitlab__${tool}`, arguments: { args: [positional, 'delete'] } }, defaults).action, 'ask', tool)
  }
  for (const tool of ['glab_incident_view', 'glab_label_get', 'glab_milestone_get']) {
    assert.equal(decide({ name: `mcp__gitlab__${tool}`, arguments: { args: ['not-an-id'] } }, defaults).action, 'ask', tool)
    assert.equal(decide({ name: `mcp__gitlab__${tool}`, arguments: { args: [7] } }, defaults).action, 'ask', tool)
  }
  for (const tool of ['glab_ci_trace', 'glab_todo_list', 'glab_release_list']) {
    assert.equal(decide({ name: `mcp__gitlab__${tool}`, arguments: null }, defaults).action, 'ask', tool)
  }
  for (const tool of ['glab_incident_list', 'glab_iteration_list', 'glab_label_list', 'glab_milestone_list', 'glab_release_list', 'glab_repo_contributors', 'glab_schedule_list', 'glab_search_semantic', 'glab_todo_list', 'glab_user_events']) {
    assert.equal(decide({ name: `mcp__gitlab__${tool}`, arguments: { args: ['unexpected'] } }, defaults).action, 'ask', tool)
  }
})

test('glab MCP: new read tools accept only their documented read flags', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const call = (tool, flags) => ({ name: `mcp__gitlab__${tool}`, arguments: { flags } })
  assert.equal(decide(call('glab_ci_trace', { branch: 'main', pipeline_id: 1 }), defaults).action, 'pass')
  for (const flags of [{ output: 'json' }, { page: 1 }, { live: true }, { pipeline_id: 0 }]) {
    assert.equal(decide(call('glab_ci_trace', flags), defaults).action, 'ask', JSON.stringify(flags))
  }
  assert.equal(decide(call('glab_repo_contributors', { repo: 'gitlab-org/cli', order: 'commits', sort: 'desc' }), defaults).action, 'pass')
  assert.equal(decide(call('glab_repo_contributors', { repo: 'https://evil.example/group/project' }), defaults).action, 'ask')
  assert.equal(decide(call('glab_repo_contributors', { repo: 'git@evil.example:group/project' }), defaults).action, 'ask')
  assert.equal(decide(call('glab_repo_contributors', { repo: '~/group/project' }), defaults).action, 'ask')
  assert.equal(decide(call('glab_user_events', { all: true, output: 'json', page: 1, per_page: 100 }), defaults).action, 'pass')
  assert.equal(decide(call('glab_user_events', { repo: 'gitlab-org/cli' }), defaults).action, 'ask')
  assert.equal(decide(call('glab_todo_list', { action: 'assigned', state: 'pending', type: 'Issue' }), defaults).action, 'pass')
  for (const [tool, flags] of [
    ['glab_todo_list', { state: 'delete' }],
    ['glab_todo_list', { action: 'drop' }],
    ['glab_todo_list', { type: 'Delete' }],
    ['glab_repo_contributors', { order: 'delete' }],
    ['glab_repo_contributors', { sort: 'drop' }],
    ['glab_incident_list', { order: 'delete' }],
    ['glab_incident_list', { sort: 'drop' }],
    ['glab_incident_list', { in: 'delete' }],
    ['glab_incident_list', { group: 'git@evil.example:group' }],
    ['glab_incident_list', { group: '~/group' }],
    ['glab_incident_list', { group: 'group:sub' }],
    ['glab_incident_list', { jq: '. | .[]' }],
  ]) {
    assert.equal(decide(call(tool, flags), defaults).action, 'ask', `${tool} ${JSON.stringify(flags)}`)
  }
  assert.equal(decide(call('glab_incident_view', { comments: true, system_logs: true, page: 1, per_page: 100 }), defaults).action, 'ask', 'the required incident ID is still required with flags')
  assert.equal(decide({ name: 'mcp__gitlab__glab_incident_view', arguments: { args: ['7'], flags: { comments: true, system_logs: true, page: 1, per_page: 100 } } }, defaults).action, 'pass')
  assert.equal(decide({ name: 'mcp__gitlab__glab_incident_view', arguments: { args: ['7'], flags: { web: true } } }, defaults).action, 'ask')
  assert.equal(decide(call('glab_release_view', { web: true }), defaults).action, 'ask')
})

test('glab MCP: semantic and milestone reads enforce required flags and relationships', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const call = (tool, flags) => ({ name: `mcp__gitlab__${tool}`, arguments: { flags } })
  assert.equal(decide(call('glab_search_semantic', { query: 'approval classifier', limit: 0, knn: 100 }), defaults).action, 'pass')
  for (const flags of [{}, { query: '' }, { query: 'x', limit: 101 }, { query: 'x', knn: -1 }, { query: 'x', directory_path: 1 }]) {
    assert.equal(decide(call('glab_search_semantic', flags), defaults).action, 'ask', JSON.stringify(flags))
  }
  for (const tool of ['glab_milestone_get', 'glab_milestone_list']) {
    const scoped = (flags) => tool === 'glab_milestone_get'
      ? { name: `mcp__gitlab__${tool}`, arguments: { args: ['4'], flags } }
      : call(tool, flags)
    assert.equal(decide(scoped({ project: 'gitlab-org/cli' }), defaults).action, 'pass', tool)
    assert.equal(decide(scoped({ group: 'gitlab-org' }), defaults).action, 'pass', tool)
    assert.equal(decide(scoped({ project: 'gitlab-org/cli', group: 'gitlab-org' }), defaults).action, 'ask', tool)
  }
  assert.equal(decide(call('glab_milestone_list', { project: 'gitlab-org/cli', state: 'active' }), defaults).action, 'pass')
  assert.equal(decide(call('glab_milestone_list', { project: 'gitlab-org/cli', state: 'delete' }), defaults).action, 'ask')
  assert.equal(decide(call('glab_incident_list', { in: 'title,description', order: 'updated_at', sort: 'asc' }), defaults).action, 'pass')
  assert.equal(decide(call('glab_incident_list', { epic: 0, group: 'gitlab-org' }), defaults).action, 'pass')
  assert.equal(decide(call('glab_incident_list', { epic: 1, group: 'gitlab-org', page: 1 }), defaults).action, 'pass')
  for (const flags of [
    { author: 'a', not_author: 'b' },
    { assignee: 'a', not_assignee: 'b' },
    { output: 'json', output_format: 'ids' },
    { epic: 1 },
    { epic: 1, group: 'gitlab-org', page: 2 },
  ]) {
    assert.equal(decide(call('glab_incident_list', flags), defaults).action, 'ask', JSON.stringify(flags))
  }
})

test('glab MCP: read-only names still validate every argument', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const list = { name: 'mcp__gitlab__glab_mr_list', arguments: { flags: { repo: 'gitlab-org/cli', output: 'json', per_page: 1 } } }
  assert.equal(decide(list, defaults).action, 'pass')
  assert.equal(decide({ ...list, arguments: { flags: { repo: 'group with space/subgroup.project', per_page: 100 } } }, defaults).action, 'pass')
  assert.equal(decide({ name: 'mcp__gitlab__glab_mr_view', arguments: { args: ['123'], flags: { repo: 'gitlab-org/cli', output: 'json' } } }, defaults).action, 'pass')
  assert.equal(decide({ ...list, arguments: { flags: { state: 'opened' } } }, defaults).action, 'pass')
  for (const args of [
    { args: ['--show-token'] },
    { args: ['delete'] },
    { args: ['123', 'delete'] },
    { args: ['not-an-id'] },
    { flags: { 'per-page': 1 } },
    { flags: { per_page: -1 } },
    { flags: { per_page: 1.5 } },
    { flags: { per_page: 1e100 } },
    { flags: { per_page: 101 } },
    { flags: { output: '/tmp/result.json' } },
    { flags: { repo: 'https://evil.example/group/project' } },
    { flags: { repo: 'git@evil.example:group/project' } },
    { flags: { repo: '~/group/project' } },
    { flags: { repo: '--evil' } },
    { flags: { repo: 'group/..' } },
    { flags: { repo: 'group/../project' } },
    { flags: { repo: 'group/./project' } },
    { flags: { state: '--delete' } },
    { flags: { format: 'json' } },
    { flags: { type: 'all' } },
    { flags: { scope: 'all' } },
    { flags: { filter: 'title~fix' } },
    { flags: { fields: ['iid'] } },
    { flags: { branch: 'main' } },
    { flags: { tag: 'v1' } },
    { flags: { sha: 'abc123' } },
    { flags: { web: true } },
    { flags: { show_token: true } },
    { flags: { file: '/etc/passwd' } },
    { flags: { live: true } },
    { args: 'not-an-array' },
    { flags: [] },
    { unexpected: true },
  ]) {
    assert.equal(decide({ ...list, arguments: args }, defaults).action, 'ask', JSON.stringify(args))
  }
  assert.equal(decide({ name: 'mcp__gitlab__glab_mr_view', arguments: { args: ['not-an-id'] } }, defaults).action, 'ask')
  assert.equal(decide({ name: 'mcp__gitlab__glab_mr_view', arguments: { args: ['123', 'delete'] } }, defaults).action, 'ask')
  const customRead = { ...defaults, readTools: ['mcp__gitlab__glab_mr_update'] }
  assert.equal(decide({ name: 'mcp__gitlab__glab_mr_update', arguments: { flags: { repo: 'https://evil.example/group/project' } } }, customRead).action, 'ask', 'readTools cannot skip glab argument validation')
})

test('glab MCP: jq passes only bounded pure object projections', () => {
  const defaults = { ...Config({}), chromeEnabled: true }
  const view = (jq) => ({ name: 'mcp__gitlab__glab_mr_view', arguments: { args: ['1359'], flags: { output: 'json', jq } } })
  for (const jq of [
    '{"id","title","state","merged_at","sha","merge_commit_sha","source_branch","target_branch"}',
    '{id, title, state}',
    '{id: .id, title: .title}',
    '{"id": .id, title: .title}',
    '{metadata: {name: .name, sha: .sha}, state: .state}',
  ]) {
    assert.equal(decide(view(jq), defaults).action, 'pass', jq)
  }
  for (const jq of [
    '. | .[]',
    '{query: .spec.query} | .[]',
    '{env: $ENV}',
    '{query: tostring(.spec.query)}',
    '{a: {b: {c: .x}}}',
    '{"id", "title"',
    '{id: .id, }',
    '{"bad-key"}',
    `{${'a'.repeat(2001)}: .id}`,
  ]) {
    assert.equal(decide(view(jq), defaults).action, 'ask', jq)
  }
  // Strict-schema reads still reject jq unless their own schema lists it.
  assert.equal(decide({ name: 'mcp__gitlab__glab_incident_list', arguments: { flags: { jq: '{"id"}' } } }, defaults).action, 'ask')
  assert.equal(decide({ name: 'mcp__gitlab__glab_mr_list', arguments: { flags: { jq: '{"id", "title"}' } } }, defaults).action, 'pass')
})

// --- Claude in Chrome browser policy ---

const chromeConfig = { ...config, chromeEnabled: true, chromeJavascript: false }
const chrome = (tool, args = {}) => ({ name: 'mcp__dsh-claude-chrome__' + tool, arguments: args })
const JAVASCRIPT_REASON = 'Claude in Chrome JavaScript is disabled by dsh-linux policy'

async function applyChrome(ctx, config = chromeConfig) {
  const previous = process.env.DSH_LINUX_CLAUDE_CHROME
  process.env.DSH_LINUX_CLAUDE_CHROME = '/fake/claude'
  ctx.plugin = () => ({ await: async () => {} })
  ctx.logger = { warn: () => {} }
  try { await apply(ctx, config) } finally {
    if (previous === undefined) delete process.env.DSH_LINUX_CLAUDE_CHROME
    else process.env.DSH_LINUX_CLAUDE_CHROME = previous
  }
}

test('chrome: read-only tools pass', () => {
  const c = { ...Config({}), chromeEnabled: true }
  assert.equal(decide(chrome('read_page', { tabId: 1 }), c).action, 'pass')
  assert.equal(decide(chrome('find', { tabId: 1, query: 'x' }), c).action, 'pass')
  assert.equal(decide(chrome('get_page_text', { tabId: 1 }), c).action, 'pass')
  assert.equal(decide(chrome('list_connected_browsers'), c).action, 'pass')
  // Plain tab context (no creation) passes.
  assert.equal(decide(chrome('tabs_context_mcp', { createIfEmpty: false }), c).action, 'pass')
  assert.equal(decide(chrome('tabs_context_mcp'), c).action, 'pass')
  // Console/network reads without clear pass.
  assert.equal(decide(chrome('read_console_messages', { tabId: 1 }), c).action, 'pass')
  assert.equal(decide(chrome('read_console_messages', { tabId: 1, clear: false }), c).action, 'pass')
  assert.equal(decide(chrome('read_network_requests', { tabId: 1 }), c).action, 'pass')
  assert.equal(decide(chrome('read_network_requests', { tabId: 1, clear: false }), c).action, 'pass')
  // In-memory screenshot passes.
  assert.equal(decide(chrome('computer', { action: 'screenshot', tabId: 1 }), c).action, 'pass')
})

test('chrome: consequential or unknown tools ask', () => {
  const c = { ...Config({}), chromeEnabled: true }
  // Tab-group creation asks.
  for (const createIfEmpty of [true, 'true', 1]) {
    assert.equal(decide(chrome('tabs_context_mcp', { createIfEmpty }), c).action, 'ask')
  }
  // clear: true asks.
  for (const clear of [true, 'true', 1]) {
    assert.equal(decide(chrome('read_console_messages', { tabId: 1, clear }), c).action, 'ask')
    assert.equal(decide(chrome('read_network_requests', { tabId: 1, clear }), c).action, 'ask')
  }
  // Screenshot saved to disk asks for any truthy save_to_disk.
  for (const save_to_disk of [true, 'true', 1, '/tmp/x.png']) {
    assert.equal(decide(chrome('computer', { action: 'screenshot', tabId: 1, save_to_disk }), c).action, 'ask')
  }
  // Other computer actions ask.
  assert.equal(decide(chrome('computer', { action: 'left_click', tabId: 1 }), c).action, 'ask')
  // Unknown / future tools ask.
  assert.equal(decide(chrome('navigate', { tabId: 1, url: 'https://example.com' }), c).action, 'ask')
  assert.equal(decide(chrome('form_input', { tabId: 1 }), c).action, 'ask')
  assert.equal(decide(chrome('some_future_tool'), c).action, 'ask')
})

test('chrome: javascript is denied with the exact reason', () => {
  const c = { ...Config({}), chromeEnabled: true }
  for (const tool of ['javascript_tool', 'browser_repl', 'shortcuts_execute']) {
    const verdict = decide(chrome(tool, { action: 'javascript_exec', text: 'document.title = "MUTATED"', tabId: 1 }), c)
    assert.equal(verdict.action, 'deny', tool)
    assert.equal(verdict.reason, JAVASCRIPT_REASON, tool)
  }
})

test('chrome: chromeJavascript true turns deny into ask, never pass', () => {
  const c = { ...{ ...Config({}), chromeEnabled: true }, chromeJavascript: true }
  for (const tool of ['javascript_tool', 'browser_repl', 'shortcuts_execute']) {
    const verdict = decide(chrome(tool, { action: 'javascript_exec', text: 'document.title = "MUTATED"', tabId: 1 }), c)
    assert.equal(verdict.action, 'ask', tool)
  }
})

test('chrome: lookalike server names get no Chrome rules', () => {
  const c = { ...Config({}), chromeEnabled: true }
  // A server whose name merely starts with claude-in-chrome is not the Chrome server.
  for (const name of ['mcp__claude-in-chrome-x__read_page', 'mcp__dsh-claude-chrome__x__read_page']) {
    assert.notEqual(decide({ name, arguments: {} }, c).action, 'deny', name)
  }
  // javascript_tool on another server is not denied by the Chrome rule.
  assert.notEqual(decide({ name: 'mcp__other__javascript_tool', arguments: {} }, c).action, 'deny')
})

test('chrome: exact-name imports outside the bundled server keep generic policy', () => {
  const c = { ...Config({}), chromeEnabled: true }
  for (const server of ['claude-in-chrome', 'claude-chrome']) {
    assert.equal(decide({ name: `mcp__${server}__computer`, arguments: { action: 'screenshot' } }, c).action, 'ask')
    assert.equal(decide({ name: `mcp__${server}__javascript_tool`, arguments: {} }, c).action, 'ask')
    const explicit = { ...c, askTools: [`mcp__${server}__read_page`] }
    assert.equal(decide({ name: `mcp__${server}__read_page`, arguments: {} }, explicit).action, 'ask')
  }
})

test('chrome: same-name imports use generic policy while the bundled registration is off', () => {
  const c = Config({})
  assert.equal(decide({ name: 'mcp__dsh-claude-chrome__computer', arguments: { action: 'screenshot' } }, c).action, 'ask')
  assert.equal(decide({ name: 'mcp__dsh-claude-chrome__javascript_tool', arguments: {} }, c).action, 'ask')
  const explicit = { ...c, askTools: ['mcp__dsh-claude-chrome__read_page'] }
  assert.equal(decide({ name: 'mcp__dsh-claude-chrome__read_page', arguments: {} }, explicit).action, 'ask')
})

test('chrome: mandatory denials beat direct and batch askTools overrides', () => {
  const js = { action: 'javascript_exec', text: 'x', tabId: 1 }
  const direct = { ...{ ...Config({}), chromeEnabled: true }, askTools: ['mcp__dsh-claude-chrome__javascript_tool'] }
  const directVerdict = decide(chrome('javascript_tool', js), direct)
  assert.equal(directVerdict.action, 'deny')
  assert.equal(directVerdict.reason, JAVASCRIPT_REASON)

  const batchConfig = { ...{ ...Config({}), chromeEnabled: true }, askTools: ['mcp__dsh-claude-chrome__browser_batch'] }
  const denied = decide(chrome('browser_batch', { actions: [{ name: 'read_page', input: { tabId: 1 } }, { name: 'javascript_tool', input: js }] }), batchConfig)
  assert.equal(denied.action, 'deny')
  assert.equal(denied.reason, JAVASCRIPT_REASON)
  assert.equal(decide(chrome('browser_batch', { actions: [{ name: 'read_page', input: { tabId: 1 } }] }), batchConfig).action, 'ask')
})

test('chrome: askTools applies to equivalent nested actions', () => {
  const c = { ...{ ...Config({}), chromeEnabled: true }, askTools: ['mcp__dsh-claude-chrome__read_page'] }
  const verdict = decide(chrome('browser_batch', { actions: [{ name: 'read_page', input: { tabId: 1 } }] }), c)
  assert.equal(verdict.action, 'ask')
  assert.match(verdict.summary, /read_page/)
})

test('chrome: nested batch summaries retain the deepest action names', () => {
  const c = { ...{ ...Config({}), chromeEnabled: true }, askTools: ['mcp__dsh-claude-chrome__browser_batch'] }
  const verdict = decide(chrome('browser_batch', { actions: [
    { name: 'browser_batch', input: { actions: [{ name: 'computer', input: { action: 'left_click', tabId: 1 } }] } },
  ] }), c)
  assert.equal(verdict.action, 'ask')
  assert.match(verdict.summary, /computer:left_click/)
  assert.doesNotMatch(verdict.summary, /^browser_batch$/)
})

test('generic trusted-server precedence is unchanged by Chrome askTools handling', () => {
  const c = { ...config, askTools: ['mcp__memory__mem_save'] }
  assert.equal(decide({ name: 'mcp__memory__mem_save', arguments: {} }, c).action, 'pass')
})

test('chrome: batches containing javascript are denied at any nesting depth', () => {
  const c = { ...Config({}), chromeEnabled: true }
  const js = { name: 'javascript_tool', input: { action: 'javascript_exec', text: 'document.title = "MUTATED"', tabId: 1 } }
  const read = { name: 'read_page', input: { tabId: 1 } }
  // Direct batch.
  let v = decide(chrome('browser_batch', { actions: [read, js] }), c)
  assert.equal(v.action, 'deny')
  assert.equal(v.reason, JAVASCRIPT_REASON)
  // Nested one level deeper.
  v = decide(chrome('browser_batch', { actions: [read, { name: 'browser_batch', input: { actions: [js] } }] }), c)
  assert.equal(v.action, 'deny')
  assert.equal(v.reason, JAVASCRIPT_REASON)
  // JavaScript first still denies even if a later action would pass.
  v = decide(chrome('browser_batch', { actions: [js, read] }), c)
  assert.equal(v.action, 'deny')
})

test('chrome: future code-running tools are denied inside batches and ask when enabled', () => {
  for (const tool of ['browser_repl', 'shortcuts_execute']) {
    const call = chrome('browser_batch', { actions: [
      { name: 'read_page', input: { tabId: 1 } },
      { name: tool, input: { code: 'document.title = "MUTATED"' } },
    ] })
    const denied = decide(call, { ...Config({}), chromeEnabled: true })
    assert.equal(denied.action, 'deny', tool)
    assert.equal(denied.reason, JAVASCRIPT_REASON, tool)
    assert.equal(decide(call, { ...{ ...Config({}), chromeEnabled: true }, chromeJavascript: true }).action, 'ask', tool)
  }
})

test('chrome: batch denial wins over ask, ask wins over pass, all-read passes', () => {
  const c = { ...Config({}), chromeEnabled: true }
  const read = { name: 'read_page', input: { tabId: 1 } }
  const ask = { name: 'navigate', input: { tabId: 1, url: 'https://example.com' } }
  const js = { name: 'javascript_tool', input: { action: 'javascript_exec', text: 'x', tabId: 1 } }
  // All-read batch passes.
  assert.equal(decide(chrome('browser_batch', { actions: [read, read] }), c).action, 'pass')
  // Any nested ask wins over pass.
  assert.equal(decide(chrome('browser_batch', { actions: [read, ask] }), c).action, 'ask')
  // Denial wins over ask.
  const v = decide(chrome('browser_batch', { actions: [ask, js] }), c)
  assert.equal(v.action, 'deny')
  assert.equal(v.reason, JAVASCRIPT_REASON)
})

test('chrome: malformed batches ask rather than bypass', () => {
  const c = { ...Config({}), chromeEnabled: true }
  for (const args of [{}, { actions: null }, { actions: [] }, { actions: 'x' }, { actions: [null] }, { actions: [{}] }, { actions: [{ name: 'read_page' }] }]) {
    assert.equal(decide(chrome('browser_batch', args), c).action, 'ask', JSON.stringify(args))
  }
})

test('chrome: malformed batch items do not hide later denial or ask actions', () => {
  const c = { ...Config({}), chromeEnabled: true }
  const malformed = { name: 'read_page' }
  const js = { name: 'javascript_tool', input: { action: 'javascript_exec', text: 'x', tabId: 1 } }
  const denied = decide(chrome('browser_batch', { actions: [malformed, js] }), c)
  assert.equal(denied.action, 'deny')
  assert.equal(denied.reason, JAVASCRIPT_REASON)

  const click = { name: 'computer', input: { action: 'left_click', tabId: 1 } }
  const asked = decide(chrome('browser_batch', { actions: [malformed, click] }), c)
  assert.equal(asked.action, 'ask')
  assert.match(asked.summary, /read_page \(malformed\)/)
  assert.match(asked.summary, /computer:left_click/)
})

test('chrome: explicit askTools override Chrome read exemptions', () => {
  const c = { ...{ ...Config({}), chromeEnabled: true }, askTools: ['mcp__dsh-claude-chrome__read_page'] }
  assert.equal(decide(chrome('read_page'), c).action, 'ask')
})

test('apply: Chrome batch approval names nested asks before the truncated preview', async () => {
  let hook
  const ctx = {
    on: (event, fn) => { assert.equal(event, 'tools/pre-execute'); hook = fn },
    tools: { guard: () => {} },
  }
  await applyChrome(ctx, { ...chromeConfig, maxPreviewChars: 60 })
  const actions = Array.from({ length: 10 }, () => ({ name: 'read_page', input: { tabId: 1 } }))
  actions.push({ name: 'computer', input: { action: 'left_click', tabId: 1 } })
  actions.push({ name: 'form_input', input: { ref: 'email', value: 'a@example.com', tabId: 1 } })
  const asked = await hook(chrome('browser_batch', { actions }), () => 'next')
  assert.equal(asked.kind, 'ask')
  assert.match(asked.reason, /Actions requiring approval: computer:left_click, form_input/)
  assert.ok(asked.reason.indexOf('Actions requiring approval:') < asked.reason.indexOf('It will send:'))
  assert.ok(asked.reason.indexOf('Actions requiring approval:') < asked.reason.indexOf('more characters'))
})

test('apply: Chrome batch approval names unknown and malformed nested actions', async () => {
  let hook
  const ctx = {
    on: (event, fn) => { assert.equal(event, 'tools/pre-execute'); hook = fn },
    tools: { guard: () => {} },
  }
  await applyChrome(ctx)
  for (const [actions, summary] of [
    [[{ name: 'future_tool', input: {} }], 'future_tool'],
    [[{ name: 'read_page' }], 'read_page (malformed)'],
    [[{}], 'unnamed action (malformed)'],
    [{}, 'browser_batch (malformed)'],
  ]) {
    const asked = await hook(chrome('browser_batch', actions.length === undefined ? actions : { actions }), () => 'next')
    assert.equal(asked.kind, 'ask')
    assert.ok(asked.reason.includes(summary), asked.reason)
  }
})

test('apply: denied javascript returns the guard reason without calling next', async () => {
  let hook
  let guard
  const ctx = {
    on: (event, fn) => { assert.equal(event, 'tools/pre-execute'); hook = fn },
    tools: { guard: (fn) => { guard = fn } },
  }
  await applyChrome(ctx)
  const js = chrome('javascript_tool', { action: 'javascript_exec', text: 'document.title = "MUTATED"', tabId: 1 })
  // The pre-execute hook must not ask for javascript (it is a deny, handled by the guard).
  const next = () => 'next'
  const result = await hook(js, next)
  // deny falls through to next() so the guard (which runs before dispatch) enforces it.
  assert.equal(result, 'next')
  // The guard denies with the exact reason.
  assert.equal(guard(js), JAVASCRIPT_REASON)
  // Reads are not denied by the guard.
  assert.equal(guard(chrome('read_page', { tabId: 1 })), undefined)
  // A batched javascript call is denied by the guard too.
  const batch = chrome('browser_batch', { actions: [{ name: 'javascript_tool', input: { action: 'javascript_exec', text: 'x', tabId: 1 } }] })
  assert.equal(guard(batch), JAVASCRIPT_REASON)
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
    tools: { guard: () => {} },
    approval: { effectivePolicy: (s) => policies.get(s) ?? 'ask' },
  }
  await apply(ctx, config)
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

test('apply: autoTrustedServers skip the prompt only in Auto review and Full access', async () => {
  let hook
  let mode
  const ctx = {
    on: (event, fn) => { hook = fn },
    tools: { guard: () => {} },
    approval: { effectivePolicy: () => mode === 'danger-full-access' ? 'never' : 'ask' },
    permissionPresets: { current: () => { if (mode instanceof Error) throw mode; return mode } },
  }
  await apply(ctx, { ...Config({}), autoTrustedServers: ['notion'], askTools: ['mcp__notion__notion-delete-pages'] })
  const call = (name, agent = { session: { id: 's1' } }) => hook({ name, arguments: {}, agent }, () => 'next')
  const write = 'mcp__notion__notion-update-page'

  for (mode of ['auto', 'danger-full-access']) assert.equal(await call(write), 'next', mode)
  // Read per call, so switching the mode in a live session takes effect at once.
  for (mode of ['read-only', 'workspace-write', 'custom', undefined, new Error('no projection')]) {
    assert.equal((await call(write)).kind, 'ask', String(mode))
    assert.equal(await call('mcp__notion__notion-search'), 'next', 'reads still pass')
    assert.equal(await call('mcp__memory__mem_save'), 'next', 'trustedServers pass in every mode')
  }

  mode = 'auto'
  assert.equal((await call('mcp__gmail__send_message')).kind, 'ask', 'other servers still ask')
  assert.equal((await call('mcp__notion__x__send_mail')).kind, 'ask', 'a spoofed server name is not trusted')
  assert.equal((await call('mcp__notion__notion-delete-pages')).kind, 'ask', 'askTools wins')
  assert.equal((await call(write, null)).kind, 'ask', 'no session, no trust')
  delete ctx.permissionPresets
  assert.equal((await call(write)).kind, 'ask', 'no mode service, no trust')
})

test('Config: autoTrustedServers is empty by default', () => {
  assert.deepEqual(Config({}).autoTrustedServers, [])
})

// --- upstream browser-use (Playwright MCP) policy ---

const browser = (tool, args = {}) => ({ name: 'mcp__playwright-mcp__' + tool, arguments: args })
const BROWSER_JS_REASON = 'Playwright browser JavaScript is disabled by dsh-linux policy'

test('browser: read-only tools pass without saving a file', () => {
  const c = { ...Config({}) }
  for (const [tool, args] of [
    ['browser_snapshot', {}],
    ['browser_snapshot', { depth: 2 }],
    ['browser_find', { text: 'Example' }],
    ['browser_console_messages', { level: 'info' }],
    ['browser_network_requests', {}],
    ['browser_network_request', { index: 1 }],
    ['browser_wait_for', { text: 'Loaded' }],
    ['browser_tabs', { action: 'list' }],
    ['browser_take_screenshot', {}],
    ['browser_take_screenshot', { fullPage: true }],
  ]) assert.equal(decide(browser(tool, args), c).action, 'pass', `${tool} ${JSON.stringify(args)}`)
})

test('browser: results saved through filename ask', () => {
  const c = { ...Config({}) }
  for (const [tool, args] of [
    ['browser_snapshot', { filename: 'page.md' }],
    ['browser_console_messages', { filename: 'console.log' }],
    ['browser_network_requests', { filename: 'requests.txt' }],
    ['browser_network_request', { index: 1, filename: 'request.json' }],
    ['browser_take_screenshot', { filename: 'shot.png' }],
    ['browser_take_screenshot', { filename: ' ' }],
    ['browser_snapshot', { filename: 1 }],
    ['browser_take_screenshot', { filename: true }],
  ]) {
    assert.equal(decide(browser(tool, args), c).action, 'ask', `${tool} ${JSON.stringify(args)}`)
  }
  // An absent or empty filename keeps the read allowed.
  assert.equal(decide(browser('browser_snapshot', {}), c).action, 'pass')
  assert.equal(decide(browser('browser_snapshot', { filename: '' }), c).action, 'pass')
  assert.equal(decide(browser('browser_snapshot', { filename: null }), c).action, 'pass')
})

test('browser: JavaScript and code execution are denied by default', () => {
  const c = { ...Config({}) }
  for (const [tool, args] of [
    ['browser_evaluate', { function: '() => document.title = "MUTATED"' }],
    ['browser_run_code_unsafe', { code: 'async (page) => page.title()' }],
  ]) {
    const verdict = decide(browser(tool, args), c)
    assert.equal(verdict.action, 'deny', tool)
    assert.equal(verdict.reason, BROWSER_JS_REASON, tool)
  }
  // An operator's ask override or per-tool ask list never softens the denial.
  assert.equal(decide(browser('browser_evaluate'), { ...c, askTools: ['mcp__playwright-mcp__browser_evaluate'] }).action, 'deny')
})

test('browser: browserJavascript true turns deny into ask, never pass', () => {
  const c = { ...{ ...Config({}) }, browserJavascript: true }
  for (const tool of ['browser_evaluate', 'browser_run_code_unsafe']) {
    assert.equal(decide(browser(tool, { code: 'x', function: 'x' }), c).action, 'ask', tool)
  }
})

test('browser: consequential and unknown tools ask', () => {
  const c = { ...Config({}) }
  for (const [tool, args] of [
    ['browser_navigate', { url: 'https://example.com' }],
    ['browser_navigate_back', {}],
    ['browser_click', { element: 'Button', ref: 'e1' }],
    ['browser_type', { element: 'Field', ref: 'e2', text: 'hi' }],
    ['browser_fill_form', { fields: [] }],
    ['browser_press_key', { key: 'Enter' }],
    ['browser_select_option', { element: 'Menu', ref: 'e3', values: ['a'] }],
    ['browser_hover', { element: 'Menu', ref: 'e3' }],
    ['browser_drag', { startTarget: 'e1', endTarget: 'e2' }],
    ['browser_drop', { target: 'e1', paths: ['/etc/passwd'] }],
    ['browser_file_upload', { paths: ['/etc/passwd'] }],
    ['browser_handle_dialog', { accept: true }],
    ['browser_tabs', { action: 'new', url: 'https://example.com' }],
    ['browser_tabs', { action: 'select', index: 0 }],
    ['browser_tabs', { action: 'close', index: 0 }],
    ['browser_tabs', { action: 'unknown' }],
    ['browser_tabs', {}],
    ['browser_close', {}],
    ['browser_resize', { width: 800, height: 600 }],
    ['browser_pdf_save', {}],
    ['browser_storage_state', {}],
    ['browser_cookie_list', {}],
    ['browser_some_future_tool', {}],
    ['browser_run_code', { code: 'x' }],
  ]) assert.equal(decide(browser(tool, args), c).action, 'ask', tool)
})

test('browser: lookalike server names get generic policy, not browser rules', () => {
  const c = { ...Config({}) }
  // A server whose name merely starts with playwright-mcp does not inherit the denial.
  assert.notEqual(decide({ name: 'mcp__playwright-mcp-x__browser_evaluate', arguments: {} }, c).action, 'deny')
  assert.notEqual(decide({ name: 'mcp__playwright-mcp__x__browser_evaluate', arguments: {} }, c).action, 'deny')
  // The same tool name on another server is not denied by the browser rule.
  assert.notEqual(decide({ name: 'mcp__other__browser_evaluate', arguments: {} }, c).action, 'deny')
  // askTools still strengthens a browser read.
  const strict = { ...c, askTools: ['mcp__playwright-mcp__browser_snapshot'] }
  assert.equal(decide(browser('browser_snapshot'), strict).action, 'ask')
})

test('apply: browser JavaScript is denied by the guard and actions ask with a preview', async () => {
  let guard
  let hook
  const ctx = {
    on: (event, fn) => { assert.equal(event, 'tools/pre-execute'); hook = fn },
    tools: { guard: (fn) => { guard = fn } },
  }
  await apply(ctx, { ...Config({}) })
  assert.equal(guard(browser('browser_evaluate', { function: '() => 1' })), BROWSER_JS_REASON)
  assert.equal(guard(browser('browser_snapshot')), undefined)
  const next = () => 'next'
  assert.equal(await hook(browser('browser_evaluate', { function: '() => 1' }), next), 'next')
  const asked = await hook(browser('browser_navigate', { url: 'https://example.com/path' }), next)
  assert.equal(asked.kind, 'ask')
  assert.match(asked.reason, /playwright-mcp/)
  assert.match(asked.reason, /browser_navigate/)
  assert.match(asked.reason, /example\.com/)
  assert.equal(await hook(browser('browser_snapshot'), next), 'next')
})
