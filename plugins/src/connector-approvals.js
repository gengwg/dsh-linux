// Approval policy for MCP connector tools. Reads run freely; anything that can
// change the outside world (send mail, post a message, create or delete a page)
// asks first and shows what would be sent. A tool whose name does not say what
// it does is treated as a write: mail, chat and documents are attacker-writable
// text, so an injected instruction must not turn into an unreviewed action.
import './launcher-env.cjs'
import z from '@deepseek-ai/schemastery'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'

export const name = 'dsh-linux-connector-approvals'
export const inject = { tools: { required: true }, approval: { required: false }, permissionPresets: { required: false } }

// Auto review checks each call itself, and Full access refuses every ask.
const AUTO_TRUST_MODES = new Set(['auto', 'danger-full-access'])

// Reads of the bundled Grafana connector whose names the verb rule gets wrong
// ("label" is a mail write; "analyze", "diff" and the rest are unknown verbs).
// Each is marked read-only by Grafana; test/e2e checks this list against the
// pinned binary. alerting_manage_routing is marked read-only too but is
// described as managing routing, so it keeps asking.
export const GRAFANA_READ_TOOLS = [
  'analyze_loki_labels', 'diff_tempo_traces', 'generate_deeplink', 'list_loki_label_names', 'list_loki_label_values',
  'list_prometheus_label_names', 'list_prometheus_label_values', 'list_pyroscope_label_names', 'list_pyroscope_label_values',
  'render_grafana_app', 'suggest_loki_alloy_label_config', 'user_info', 'validate_provisioning_file',
].map((tool) => `mcp__grafana__${tool}`)

// Only bounded object projections with literal keys and dot-path values.
// One nested object level inside the outer object is enough for metadata/resourceVersion shapes;
// pipes, functions, environment access and recursive expressions stay out.
// Quoted keys and shorthand entries ({id} means {id: .id}) are opt-in because
// Grafana's jq wrapper predates them, while glab's accepts both.
function jqProjectionIsRead(value, { quotedKeys = false, shorthand = false } = {}, depth = 0) {
  if (typeof value !== 'string' || value.length > 2000) return false
  const text = value.trim()
  if (depth > 1 || !text.startsWith('{') || !text.endsWith('}')) return false
  const body = text.slice(1, -1)
  const entries = []
  let nested = 0
  let start = 0
  for (let i = 0; i <= body.length; i++) {
    if (body[i] === '{') nested++
    else if (body[i] === '}') nested--
    else if ((body[i] === ',' && nested === 0) || i === body.length) {
      entries.push(body.slice(start, i))
      start = i + 1
    }
    if (nested < 0) return false
  }
  if (nested !== 0) return false
  return entries.every((rawEntry) => {
    const entry = rawEntry.trim()
    const colon = entry.indexOf(':')
    const key = (colon === -1 ? entry : entry.slice(0, colon)).trim()
    const bareKey = /^[a-z_][a-z0-9_]*$/i.test(key)
    const quotedKey = quotedKeys && /^"[a-z_][a-z0-9_]*"$/i.test(key)
    if (!bareKey && !quotedKey) return false
    if (colon === -1) return shorthand
    const entryValue = entry.slice(colon + 1).trim()
    if (/^\.[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)*$/i.test(entryValue)) return true
    return jqProjectionIsRead(entryValue, { quotedKeys, shorthand }, depth + 1)
  })
}

function grafanaApiArgumentsAreReads(exec) {
  const args = exec.arguments
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false
  if (Object.keys(args).some((key) => !['endpoint', 'method', 'jq'].includes(key))) return false
  if (args.method !== undefined && args.method !== 'GET') return false
  if (typeof args.endpoint !== 'string') return false
  if (args.jq !== undefined && !jqProjectionIsRead(args.jq)) return false
  const isSlo = args.endpoint === '/api/v1/slos'
    || /^\/api\/plugins\/grafana-slo-app\/resources\/v1\/slo\/[a-z0-9_-]{1,255}$/i.test(args.endpoint)
  const isAlertRule = /^\/apis\/rules\.alerting\.grafana\.app\/v0alpha1\/namespaces\/[a-z0-9_-]{1,255}\/alertrules(?:\/[a-z0-9_-]{1,255})?$/i.test(args.endpoint)
  return isSlo || isAlertRule
}

// GitHub reads whose nouns the verb rule treats as writes. Other GitHub reads
// already pass the verb rule; unknown names and actual writes still ask.
export const GITHUB_READ_TOOLS = ['get_commit', 'get_label', 'get_latest_release', 'get_release_by_tag', 'get_tag']
  .map((tool) => `mcp__github__${tool}`)

// Slack saves this draft only in the user's Drafts & sent. It does not post or
// notify, and the connector refuses to replace an existing attached draft.
export const SLACK_UNSHARED_WRITE_TOOLS = ['slack_send_message_draft']
  .map((tool) => `mcp__slack__${tool}`)

// GitLab reads the verb rule gets wrong: "merge" and "commit" are write verbs,
// "validate" is unknown. validate_ci_file only lints the YAML it is given.
export const GITLAB_READ_TOOLS = ['list_merge_requests', 'get_merge_request', 'get_commit', 'validate_ci_file']
  .map((tool) => `mcp__gitlab__${tool}`)

// glab's MCP server does not set readOnlyHint. Keep this list bounded to
// commands that only read remote data. auth_status can print tokens, CI lint
// can read and upload Host files, and downloads write local files. Generic API
// calls pass only for reviewed current-user and numeric-project reads. Unknown
// commands and arguments ask.
export const GLAB_READ_TOOLS = [
  'glab_mr_list', 'glab_mr_view', 'glab_mr_diff', 'glab_mr_approvers', 'glab_mr_issues',
  'glab_issue_list', 'glab_issue_view', 'glab_ci_list', 'glab_ci_get', 'glab_ci_status',
  'glab_ci_trace', 'glab_incident_list', 'glab_incident_view',
  'glab_iteration_list', 'glab_label_get', 'glab_label_list', 'glab_milestone_get',
  'glab_milestone_list', 'glab_release_list', 'glab_release_view', 'glab_repo_contributors',
  'glab_repo_list', 'glab_repo_search', 'glab_repo_view', 'glab_schedule_list',
  'glab_search_semantic', 'glab_todo_list', 'glab_user_events', 'glab_version', 'glab_api',
].map((tool) => `mcp__gitlab__${tool}`)

// Positionals are accepted only for commands that need an ID, repository or
// query. Flags use their exact MCP (snake_case) names, with a small common set
// and command-specific filters; every other name or argument asks.
const GLAB_READ_FLAGS = new Set(['repo', 'output', 'page', 'per_page', 'limit', 'offset', 'jq'])
const GLAB_EXTRA_READ_FLAGS = {
  glab_mr_list: new Set(['state', 'search', 'sort', 'order', 'author', 'assignee', 'label', 'milestone', 'draft', 'source_branch', 'target_branch']),
  glab_issue_list: new Set(['state', 'search', 'sort', 'order', 'author', 'assignee', 'label', 'milestone', 'draft', 'source_branch', 'target_branch']),
  glab_ci_list: new Set(['state', 'status', 'ref']),
}
const GLAB_POSITIONAL_READ_TOOLS = new Set([
  'glab_mr_view', 'glab_mr_diff', 'glab_mr_approvers', 'glab_mr_issues', 'glab_issue_view',
  'glab_ci_get', 'glab_ci_status', 'glab_repo_search', 'glab_repo_view',
])
const GLAB_ID_POSITIONALS = new Set(['glab_mr_view', 'glab_mr_diff', 'glab_mr_approvers', 'glab_mr_issues', 'glab_issue_view', 'glab_ci_get'])
const GLAB_REPO_POSITIONALS = new Set(['glab_repo_view'])
const GLAB_UNSAFE_TEXT = /[\u0000-\u001f\u007f]/

// The MCP envelope is generic, so positional cardinality, required flags and
// flag relationships come from each Cobra command. New commands do not inherit
// the older shared flag set: a read flag on one command may not exist on another.
// `jq` passes only as a bounded pure-projection object (the Grafana grammar
// plus quoted and shorthand keys): an arbitrary filter can consume the host's
// CPU and memory, so anything else asks for approval.
// `glab mcp serve` runs each command as an argv list, not through a shell, so
// free-text values such as branch names are not shell-expanded.
const GLAB_STRICT_READ_SCHEMAS = {
  glab_ci_trace: { positional: 'optionalText', flags: { branch: 'text', pipeline_id: 'positive' } },
  glab_incident_list: { flags: {
    all: 'boolean', assignee: 'text', author: 'text', closed: 'boolean', confidential: 'boolean',
    epic: 'nonNegative', group: 'scope', in: ['title', 'description', 'title,description', 'description,title'],
    label: 'textList', milestone: 'text', not_assignee: 'text', not_author: 'text', not_label: 'textList',
    order: ['created_at', 'updated_at', 'priority', 'due_date', 'relative_position', 'label_priority', 'milestone_due', 'popularity', 'weight'],
    output: ['json', 'text'], output_format: ['details', 'ids', 'urls'], page: 'page', per_page: 'perPage', repo: 'repo', search: 'text', sort: ['asc', 'desc'],
  } },
  glab_incident_view: { positional: 'id', flags: { comments: 'boolean', output: ['json', 'text'], page: 'page', per_page: 'perPage', system_logs: 'boolean' } },
  glab_iteration_list: { flags: { group: 'scope', output: ['json', 'text'], page: 'page', per_page: 'perPage' } },
  glab_label_get: { positional: 'id', flags: { output: ['json', 'text'] } },
  glab_label_list: { flags: { group: 'scope', output: ['json', 'text'], page: 'page', per_page: 'perPage' } },
  glab_milestone_get: { positional: 'id', flags: { group: 'scope', output: ['json', 'text'], project: 'scope' } },
  glab_milestone_list: { flags: {
    group: 'scope', include_ancestors: 'boolean', output: ['json', 'text'], page: 'page', per_page: 'perPage',
    project: 'scope', search: 'text', show_id: 'boolean', state: ['active', 'closed'], title: 'text',
  } },
  glab_release_list: { flags: { output: ['json', 'text'], page: 'page', per_page: 'perPage' } },
  glab_release_view: { positional: 'optionalText', flags: { output: ['json', 'text'] } },
  glab_repo_contributors: { flags: { order: ['name', 'email', 'commits'], output: ['json', 'text'], page: 'page', per_page: 'perPage', repo: 'repo', sort: ['asc', 'desc'] } },
  glab_schedule_list: { flags: { output: ['json', 'text'], page: 'page', per_page: 'perPage' } },
  glab_search_semantic: { flags: { directory_path: 'text', knn: 'upTo100', limit: 'upTo100', output: ['json', 'text'], query: 'text' } },
  glab_todo_list: { flags: {
    action: ['assigned', 'mentioned', 'build_failed', 'marked', 'approval_required', 'directly_addressed'],
    output: ['json', 'text'], page: 'page', per_page: 'perPage', state: ['pending', 'done', 'all'], type: ['Issue', 'MergeRequest'],
  } },
  glab_user_events: { flags: { all: 'boolean', output: ['json', 'text'], page: 'page', per_page: 'perPage' } },
}

function glabSafePathText(value) {
  if (typeof value !== 'string') return false
  const text = value.trim()
  // Colons, a leading ~ and // appear in URLs, ssh remotes and local paths;
  // rejecting them here keeps repo and group flags on plain GitLab paths.
  return text !== '' && !text.includes(':') && !text.startsWith('~') && !text.startsWith('//') && !text.startsWith('-') && !GLAB_UNSAFE_TEXT.test(text)
}

function glabRepoIsRead(value) {
  if (!glabSafePathText(value)) return false
  const text = value.trim()
  const parts = text.split('/')
  return parts.length >= 2 && parts.every((part) => {
    const name = part.trim()
    return name && name !== '.' && name !== '..' && !name.startsWith('-')
  })
}

function glabSafeText(value) {
  return typeof value === 'string' && value.trim() !== '' && !value.startsWith('-') && !GLAB_UNSAFE_TEXT.test(value)
}

function glabStrictFlagIsRead(rule, value) {
  if (Array.isArray(rule)) return rule.includes(value)
  if (rule === 'text') return glabSafeText(value)
  if (rule === 'textList') return Array.isArray(value) && value.every(glabSafeText)
  if (rule === 'boolean') return typeof value === 'boolean'
  if (rule === 'page') return Number.isSafeInteger(value) && value >= 1
  if (rule === 'perPage') return Number.isSafeInteger(value) && value >= 1 && value <= 100
  if (rule === 'positive') return Number.isSafeInteger(value) && value >= 1
  if (rule === 'nonNegative') return Number.isSafeInteger(value) && value >= 0
  if (rule === 'upTo100') return Number.isSafeInteger(value) && value >= 0 && value <= 100
  if (rule === 'scope') return glabSafePathText(value)
  if (rule === 'repo') return glabRepoIsRead(value)
  return false
}

function glabEnvelopeIsValid(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false
  if (args.args !== undefined && !Array.isArray(args.args)) return false
  if (args.flags !== undefined && (!args.flags || typeof args.flags !== 'object' || Array.isArray(args.flags))) return false
  for (const [key, value] of Object.entries(args)) {
    if (key === 'args' || key === 'flags') continue
    if (!['limit', 'offset'].includes(key) || !Number.isSafeInteger(value) || value < 0) return false
  }
  return true
}

function glabStrictArgumentsAreReads(exec, tool) {
  const schema = GLAB_STRICT_READ_SCHEMAS[tool]
  const args = exec.arguments === undefined ? {} : exec.arguments
  if (!glabEnvelopeIsValid(args)) return false
  const positionals = args.args ?? []
  if (schema.positional === 'id') {
    if (positionals.length !== 1 || typeof positionals[0] !== 'string' || !/^[1-9]\d*$/.test(positionals[0])) return false
  } else if (schema.positional === 'optionalText') {
    if (positionals.length > 1 || positionals.some((value) => !glabSafeText(value))) return false
  } else if (positionals.length !== 0) return false
  const flags = args.flags ?? {}
  for (const [flag, value] of Object.entries(flags)) {
    const rule = schema.flags[flag]
    if (!rule || !glabStrictFlagIsRead(rule, value)) return false
  }
  // The loop above only validates flags that are present, so check required flags here.
  if (tool === 'glab_search_semantic' && !glabSafeText(flags.query)) return false
  // Cobra mutual-exclusion and required-flag rules, per command.
  if (tool === 'glab_milestone_get' && flags.project !== undefined && flags.group !== undefined) return false
  if (tool === 'glab_milestone_list' && (flags.project === undefined) === (flags.group === undefined)) return false
  if (tool === 'glab_incident_list') {
    if (flags.author !== undefined && flags.not_author !== undefined) return false
    if (flags.assignee !== undefined && flags.not_assignee !== undefined) return false
    if (flags.output !== undefined && flags.output_format !== undefined) return false
    if (flags.epic !== undefined && (flags.group === undefined || (flags.page ?? 1) > 1)) return false
  }
  return true
}

function glabFlagValueIsRead(flag, value) {
  if (flag === 'output') return value === 'json' || value === 'text'
  if (flag === 'jq') return jqProjectionIsRead(value, { quotedKeys: true, shorthand: true })
  if (flag === 'repo') return glabRepoIsRead(value)
  if (['page', 'per_page', 'limit', 'offset'].includes(flag)) return Number.isSafeInteger(value) && value >= 0 && (flag !== 'per_page' || value <= 100)
  if (flag === 'draft') return typeof value === 'boolean'
  if (['state', 'search', 'sort', 'order', 'author', 'assignee', 'label', 'milestone', 'source_branch', 'target_branch', 'status', 'ref'].includes(flag)) {
    return Array.isArray(value) ? value.every(glabSafeText) : glabSafeText(value)
  }
  return false
}

function glabPositionalsAreReads(tool, args) {
  let positionals = args
  // The glab MCP adapter exposes Cobra's inherited --repo flag in this
  // positional array rather than in flags. Accept only its leading pair.
  if (positionals[0] === '--repo') {
    if (positionals.length < 2 || !glabRepoIsRead(positionals[1])) return false
    positionals = positionals.slice(2)
  }
  if (positionals.length === 0) return true
  if (positionals.length > 1 || !GLAB_POSITIONAL_READ_TOOLS.has(tool) || positionals.some((arg) => !glabSafeText(arg))) return false
  if (GLAB_ID_POSITIONALS.has(tool)) return /^\d+$/.test(positionals[0])
  if (GLAB_REPO_POSITIONALS.has(tool)) return glabRepoIsRead(positionals[0])
  return true
}

function glabApiPipelineQueryIsRead(query) {
  if (query === undefined) return true
  if (/%(?![0-9a-f]{2})/i.test(query)) return false
  const seen = new Set()
  for (const [key, value] of new URLSearchParams(query)) {
    if (seen.has(key)) return false
    seen.add(key)
    if (key === 'ref' && glabRefIsRead(value)) continue
    if (['page', 'per_page'].includes(key) && /^[1-9]\d*$/.test(value)) {
      const number = Number(value)
      // GitLab caps per_page at 100, keeping each approved request bounded.
      if (Number.isSafeInteger(number) && (key !== 'per_page' || number <= 100)) continue
    }
    return false
  }
  return true
}

function glabRefIsRead(value) {
  // Accept conservative Git-ref-shaped names after URL decoding: no '..',
  // empty or dot-bounded segments, or components ending in '.lock'.
  if (!/^[a-z0-9][a-z0-9._\/-]*$/i.test(value) || value.includes('..')) return false
  return value.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock'))
}

function glabBranchIsRead(value) {
  // A slash in a branch name must be percent-encoded exactly once. Decoding
  // also rejects malformed escapes and double-encoded traversal before the
  // same ref grammar is applied. Validation does not rewrite the call: glab
  // still receives the original encoded endpoint, as GitLab expects.
  try { return glabRefIsRead(decodeURIComponent(value)) } catch { return false }
}

function glabApiEndpointIsRead(endpoint) {
  if (typeof endpoint !== 'string') return false
  if (endpoint === 'user') return true
  const queryAt = endpoint.indexOf('?')
  const path = queryAt === -1 ? endpoint : endpoint.slice(0, queryAt)
  const query = queryAt === -1 ? undefined : endpoint.slice(queryAt + 1)
  if (/^projects\/[1-9]\d*\/pipelines$/.test(path)) return glabApiPipelineQueryIsRead(query)
  if (query !== undefined) return false
  const branch = /^projects\/[1-9]\d*\/repository\/branches\/([a-z0-9][a-z0-9._%-]*)$/i.exec(path)
  return branch !== null && glabBranchIsRead(branch[1])
}

function glabApiArgumentsAreReads(exec) {
  // Only GET/HEAD of reviewed endpoints is a read; every other endpoint,
  // method, body flag or positional must ask.
  const args = exec.arguments
  if (!glabEnvelopeIsValid(args)) return false
  if (!Array.isArray(args.args) || args.args.length !== 1 || !glabApiEndpointIsRead(args.args[0])) return false
  for (const [flag, value] of Object.entries(args.flags ?? {})) {
    if (flag === 'method' && !['GET', 'HEAD'].includes(value)) return false
    if (['include', 'paginate', 'silent'].includes(flag) && typeof value !== 'boolean') return false
    if (flag === 'output' && !['json', 'ndjson'].includes(value)) return false
    if (!['method', 'include', 'paginate', 'silent', 'output'].includes(flag)) return false
  }
  return true
}

function glabArgumentsAreReads(exec, tool) {
  if (tool === 'glab_api') return glabApiArgumentsAreReads(exec)
  if (GLAB_STRICT_READ_SCHEMAS[tool]) return glabStrictArgumentsAreReads(exec, tool)
  const args = exec.arguments
  if (args === undefined) return true
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false
  const allowedFlags = new Set([...GLAB_READ_FLAGS, ...(GLAB_EXTRA_READ_FLAGS[tool] ?? [])])
  for (const [key, value] of Object.entries(args)) {
    if (key === 'limit' || key === 'offset') {
      if (!Number.isSafeInteger(value) || value < 0) return false
    } else if (key === 'args') {
      if (!Array.isArray(value) || !glabPositionalsAreReads(tool, value)) return false
    } else if (key === 'flags') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false
      if (Object.entries(value).some(([flag, flagValue]) => flag.includes('-') || !allowedFlags.has(flag) || !glabFlagValueIsRead(flag, flagValue))) return false
    } else return false
  }
  return true
}

export const Config = z.object({
  trustedServers: z.array(z.string()).default(['memory'])
    .description('MCP server names whose tools never ask, such as the local memory store.'),
  autoTrustedServers: z.array(z.string()).default([])
    .description('MCP server names whose tools never ask in Auto review and Full access, and follow the normal rules in every other mode.'),
  readTools: z.array(z.string()).default([...GRAFANA_READ_TOOLS, ...GITHUB_READ_TOOLS, ...SLACK_UNSHARED_WRITE_TOOLS, ...GITLAB_READ_TOOLS, ...GLAB_READ_TOOLS])
    .description('Full tool names (mcp__server__tool) to treat as reads regardless of their name.'),
  askTools: z.array(z.string()).default([])
    .description('Full tool names that always ask, even when their name looks like a read.'),
  maxPreviewChars: z.natural().default(600)
    .description('How much of the call arguments the approval reason shows.'),
  chromeJavascript: z.boolean().default(false)
    .description('When true, Claude in Chrome JavaScript asks instead of being denied; it never passes silently.'),
  browserJavascript: z.boolean().default(false)
    .description('When true, Playwright browser JavaScript asks instead of being denied; it never passes silently.'),
})

// Narrow on purpose: a word like resolve names writes too (resolve a review
// thread). query and check stay reads because observability tools use them
// constantly (query_prometheus, check_datasources_health) and asking on every
// one would teach people to click Allow blindly; statements that change data
// are named execute/run/update and still ask. Per-tool exceptions go in
// readTools/askTools.
const READ_VERBS = new Set([
  'get', 'list', 'search', 'read', 'fetch', 'find', 'describe', 'view', 'show', 'lookup',
  'retrieve', 'count', 'whoami', 'status', 'browse', 'inspect', 'preview', 'query', 'check',
])
// Most read words are nouns or adjectives too (drop_view, purge_search_index,
// promote_read_replica), so they count only as the leading verb. These are
// verbs wherever they stand (jira_get_issue, pods_list), and these two also end
// a name (issue_read, memory_search). list can be a noun, but too many servers
// put the noun first to ask on every one, so its writes rely on WRITE_VERBS.
const PLAIN_READ_VERBS = new Set(['get', 'list', 'fetch', 'find', 'describe', 'retrieve'])
const TRAILING_READ_VERBS = new Set(['read', 'search'])
const WRITE_VERBS = new Set([
  'create', 'update', 'delete', 'remove', 'send', 'post', 'write', 'edit', 'add', 'set', 'put',
  'patch', 'apply', 'share', 'move', 'rename', 'label', 'unlabel', 'trash', 'untrash', 'archive',
  'upload', 'publish', 'reply', 'forward', 'draft', 'merge', 'close', 'reopen', 'approve', 'comment',
  'assign', 'invite', 'schedule', 'cancel', 'execute', 'run', 'mark', 'react', 'respond', 'import',
  'duplicate', 'copy', 'restore', 'revoke', 'grant', 'transfer', 'submit', 'start', 'stop', 'trigger',
  'replace', 'insert', 'append', 'save', 'push', 'commit', 'clear', 'reset', 'enable', 'disable',
  'install', 'uninstall', 'deploy', 'release', 'lock', 'unlock', 'kill', 'terminate', 'restart', 'resolve',
  'exec', 'call', 'invoke', 'modify', 'change', 'pin', 'unpin', 'star', 'follow', 'subscribe',
  'sync', 'acknowledge', 'ack', 'accept', 'reject', 'dismiss', 'open', 'notify', 'silence', 'mute', 'unmute',
  'snooze', 'escalate', 'link', 'unlink', 'attach', 'detach', 'tag', 'untag', 'vote', 'block', 'unblock', 'join', 'leave',
  'drop', 'purge', 'flush', 'destroy', 'wipe', 'truncate', 'erase', 'toggle',
  'rotate', 'rebuild', 'reindex', 'reorder', 'abort', 'rollback', 'ban', 'pause', 'promote', 'provision', 'reboot', 'upsert',
  'unsubscribe', 'unfollow', 'unarchive', 'unshare', 'complete', 'sort', 'empty',
])
// dsh shortens public tool names over 64 characters and appends a 12-hex hash;
// the dropped tail may have held the verb, so such a name says nothing.
const TRUNCATED = /[_-][0-9a-f]{12}$/

/**
 * Split `mcp__server__tool`; undefined for non-MCP tools. dsh never parses
 * these names itself and server names may contain `__`, so the split is only
 * a best guess: trust decisions use matchesServer(), not this.
 */
export function parseMcpName(tool) {
  const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(tool)
  return m ? { server: m[1], tool: m[2] } : undefined
}

/** True only when the tool belongs to `server` and nothing else could claim the name. */
export function matchesServer(toolName, server) {
  const prefix = `mcp__${server}__`
  return toolName.startsWith(prefix) && !toolName.slice(prefix.length).includes('__')
}

const wordsOf = (name) => name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/**
 * 'read' only when the name has a read verb and no write verb; anything else is
 * 'write'. Tools often repeat their server's name before the verb
 * (slack_list_channels), so those words are skipped when looking for it.
 */
export function classify(toolName, server = '') {
  if (TRUNCATED.test(toolName)) return 'write'
  const words = wordsOf(toolName)
  if (words.some((w) => WRITE_VERBS.has(w))) return 'write'
  const prefix = wordsOf(server)
  const verb = words.find((w) => !prefix.includes(w))
  if (READ_VERBS.has(verb) || TRAILING_READ_VERBS.has(words.at(-1)) || words.some((w) => PLAIN_READ_VERBS.has(w))) return 'read'
  return 'write'
}

// dsh's own loader for a server whose tools load on demand (the default for
// official connectors). It only adds that server's tools to the session; the
// tools it adds are checked on their own when called.
const LOADER = 'load_tools'

// Claude in Chrome runs in the user's own browser and login state, outside the
// command sandbox, so an injected page instruction could otherwise become an
// unreviewed browser action. Only the bundled `dsh-claude-chrome` server identity
// selects this evaluator; imports with any other name keep the generic policy.
// Reads pass, consequential actions ask, and
// arbitrary JavaScript is denied by default because it can do anything the page
// and the user's session can do.
const CHROME_SERVER = 'dsh-claude-chrome'
const CHROME_JAVASCRIPT_REASON = 'Claude in Chrome JavaScript is disabled by dsh-linux policy'
const CHROME_READ_TOOLS = new Set(['read_page', 'find', 'get_page_text', 'list_connected_browsers'])
const CHROME_JAVASCRIPT_TOOLS = new Set(['javascript_tool', 'browser_repl', 'shortcuts_execute'])

// The optional upstream browser-use provider drives a real Chromium through
// Playwright MCP. Its tools are per-Session, but a page instruction can still
// steer navigation, clicks, uploads or saved files, so reads pass, other
// actions ask, and arbitrary JavaScript/code runs are denied by default.
const BROWSER_SERVER = 'playwright-mcp'
const BROWSER_JAVASCRIPT_REASON = 'Playwright browser JavaScript is disabled by dsh-linux policy'
const BROWSER_JAVASCRIPT_TOOLS = new Set(['browser_evaluate', 'browser_run_code_unsafe'])
// Two tiers: BROWSER_READ_TOOLS pass, while BROWSER_FILE_RESULT_TOOLS pass only
// without a filename (a filename turns the read into a local file write and asks).
const BROWSER_READ_TOOLS = new Set([
  'browser_snapshot', 'browser_find', 'browser_console_messages',
  'browser_network_requests', 'browser_network_request', 'browser_wait_for',
])
const BROWSER_FILE_RESULT_TOOLS = new Set([
  'browser_snapshot', 'browser_console_messages', 'browser_network_requests',
  'browser_network_request', 'browser_take_screenshot',
])

const savesToFile = (args) => args?.filename !== undefined && args.filename !== null && args.filename !== ''

function decideBrowser(tool, args, config) {
  if (BROWSER_JAVASCRIPT_TOOLS.has(tool)) {
    return config.browserJavascript ? { action: 'ask' } : { action: 'deny', reason: BROWSER_JAVASCRIPT_REASON }
  }
  if (tool === 'browser_take_screenshot') return savesToFile(args) ? { action: 'ask' } : { action: 'pass' }
  if (tool === 'browser_tabs') return args?.action === 'list' ? { action: 'pass' } : { action: 'ask' }
  if (BROWSER_READ_TOOLS.has(tool)) {
    return BROWSER_FILE_RESULT_TOOLS.has(tool) && savesToFile(args) ? { action: 'ask' } : { action: 'pass' }
  }
  // Navigation, clicks, typing, uploads, dialogs and future tools ask.
  return { action: 'ask' }
}

/**
 * Classify one Claude in Chrome call by its bare tool name and arguments.
 * `config.chromeJavascript` only softens JavaScript from deny to ask. Batches
 * recurse so a write or JavaScript hidden among reads still asks or denies, and
 * malformed batch shapes ask rather than bypass review.
 */
function decideChrome(tool, args, config) {
  if (CHROME_JAVASCRIPT_TOOLS.has(tool)) {
    return config.chromeJavascript ? { action: 'ask' } : { action: 'deny', reason: CHROME_JAVASCRIPT_REASON }
  }
  if (tool === 'browser_batch') {
    if (!Array.isArray(args?.actions) || args.actions.length === 0) return { action: 'ask', summary: 'browser_batch (malformed)' }
    const summaries = []
    for (const action of args.actions) {
      if (typeof action?.name !== 'string' || typeof action?.input !== 'object' || action.input === null || Array.isArray(action.input)) {
        summaries.push(`${typeof action?.name === 'string' ? action.name : 'unnamed action'} (malformed)`)
        continue
      }
      const nested = decideChrome(action.name, action.input, config)
      if (nested.action === 'deny') return nested
      if (nested.action === 'ask' || config.askTools.includes(`mcp__${CHROME_SERVER}__${action.name}`)) {
        summaries.push(nested.summary ?? `${action.name}${nested.actionName ? `:${nested.actionName}` : ''}`)
      }
    }
    return summaries.length ? { action: 'ask', summary: [...new Set(summaries)].join(', ') } : { action: 'pass' }
  }
  if (CHROME_READ_TOOLS.has(tool)) return { action: 'pass' }
  if (tool === 'tabs_context_mcp') return { action: args?.createIfEmpty ? 'ask' : 'pass' }
  if (tool === 'read_console_messages' || tool === 'read_network_requests') {
    return { action: args?.clear ? 'ask' : 'pass' }
  }
  if (tool === 'computer') {
    const screenshot = args?.action === 'screenshot' && !args?.save_to_disk
    return screenshot ? { action: 'pass' } : { action: 'ask', actionName: args?.action }
  }
  // Every other discovered or future tool is consequential until proven otherwise.
  return { action: 'ask' }
}

export function decide(exec, config, mode) {
  const parsed = parseMcpName(exec.name)
  if (!parsed) return { action: 'pass' }
  if (config.chromeEnabled && matchesServer(exec.name, CHROME_SERVER)) {
    const verdict = decideChrome(parsed.tool, exec.arguments, config)
    // Mandatory denials always precede an operator's ask override. Ask overrides
    // can only strengthen a pass or keep an existing ask, with its summary.
    if (verdict.action === 'deny') return verdict
    if (config.askTools.includes(exec.name)) return { ...verdict, action: 'ask', parsed }
    return verdict.action === 'ask' ? { ...verdict, parsed } : verdict
  }
  if (matchesServer(exec.name, BROWSER_SERVER)) {
    const verdict = decideBrowser(parsed.tool, exec.arguments, config)
    if (verdict.action === 'deny') return verdict
    if (config.askTools.includes(exec.name)) return { ...verdict, action: 'ask', parsed }
    return verdict.action === 'ask' ? { ...verdict, parsed } : verdict
  }
  if (config.trustedServers.some((server) => matchesServer(exec.name, server))) return { action: 'pass' }
  if (config.askTools.includes(exec.name)) return { action: 'ask', parsed }
  if (AUTO_TRUST_MODES.has(mode) && config.autoTrustedServers?.some((server) => matchesServer(exec.name, server))) return { action: 'pass' }
  if (parsed.tool === LOADER) return { action: 'pass' }
  if (config.readTools.includes(exec.name)) {
    if (parsed.tool.startsWith('glab_') && !glabArgumentsAreReads(exec, parsed.tool)) return { action: 'ask', parsed }
    return { action: 'pass' }
  }
  if (parsed.tool === 'grafana_api_request' && matchesServer(exec.name, 'grafana')) {
    return grafanaApiArgumentsAreReads(exec) ? { action: 'pass' } : { action: 'ask', parsed }
  }
  // glab prefixes every command with glab_, so a later "get", "list" or
  // "read" is not proof of safety. Only the reviewed full names above pass.
  if (parsed.tool.startsWith('glab_')) return { action: 'ask', parsed }
  return classify(parsed.tool, parsed.server) === 'read' ? { action: 'pass' } : { action: 'ask', parsed }
}

export function preview(args, max) {
  let text
  try { text = JSON.stringify(args, null, 1) } catch { text = String(args) }
  if (text === undefined) text = ''
  return text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text
}

// An unknown mode is never a trusted one.
function permissionMode(ctx, session) {
  if (!session) return undefined
  try { return ctx.permissionPresets?.current(session) } catch { return undefined }
}

export async function apply(ctx, config) {
  const effective = { ...config, chromeEnabled: Boolean(process.env.DSH_LINUX_CLAUDE_CHROME) }
  // Denials are enforced by a guard, which dsh checks after pre-execute policy
  // and approval resolve but before dispatch, so a denied call never reaches the
  // MCP server. The pre-execute hook still presents one-shot approvals for asks.
  ctx.tools.guard((exec) => {
    const verdict = decide(exec, effective)
    return verdict.action === 'deny' ? verdict.reason : undefined
  })
  ctx.on('tools/pre-execute', async (exec, next) => {
    const verdict = decide(exec, effective, permissionMode(ctx, exec.agent?.session))
    if (verdict.action !== 'ask') return next()
    const summary = matchesServer(exec.name, CHROME_SERVER) && verdict.summary
      ? ` Actions requiring approval: ${verdict.summary}.`
      : ''
    // With prompts off (Full access, subagents) dsh would refuse the ask itself
    // and report "the user rejected", which sends the model and the user after
    // a refusal nobody made.
    if (exec.agent && ctx.approval?.effectivePolicy?.(exec.agent.session) === 'never') {
      return {
        kind: 'deny',
        reason: `Connector "${verdict.parsed.server}" tool ${verdict.parsed.tool} can change data outside this machine, so it needs approval, but approval prompts are off for this agent: the session uses the Full access preset, or this is a subagent or Agent Team teammate, which dsh always runs without prompts. It was refused automatically; the user was not asked. In a subagent or teammate, hand the write back to the main agent. Otherwise the user switches the session to a preset that asks, such as Workspace Write, and you retry.`,
      }
    }
    return {
      kind: 'ask',
      reason: `Connector "${verdict.parsed.server}" wants to run ${verdict.parsed.tool}, which can change data outside this machine.${summary} It will send:\n${preview(exec.arguments, config.maxPreviewChars)}`,
    }
  })
  // Browser registration shares the approval plugin's lifecycle. If this plugin
  // is disabled, no Claude MCP process can start and no browser tools exist.
  const command = process.env.DSH_LINUX_CLAUDE_CHROME
  if (command) {
    const child = ctx.plugin(McpClient, {
      serverName: CHROME_SERVER,
      transport: 'stdio',
      command,
      args: ['--claude-in-chrome-mcp'],
      startupTimeoutMs: 15000,
      toolCallTimeoutMs: 120000,
      failOnStartupError: true,
      toolLoading: 'eager',
      reconnect: { enabled: false },
    })
    try {
      await child.await()
    } catch (error) {
      // A failed browser must not roll back approval for other connectors.
      ctx.logger.warn('Claude in Chrome MCP startup failed; browser tools unavailable', error)
    }
  }
}
