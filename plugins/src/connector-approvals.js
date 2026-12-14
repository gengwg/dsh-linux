// Approval policy for MCP connector tools. Reads run freely; anything that can
// change the outside world (send mail, post a message, create or delete a page)
// asks first and shows what would be sent. A tool whose name does not say what
// it does is treated as a write: mail, chat and documents are attacker-writable
// text, so an injected instruction must not turn into an unreviewed action.
import z from '@deepseek-ai/schemastery'

export const name = 'dsh-linux-connector-approvals'
export const inject = { approval: { required: false } }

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

// GitLab reads the verb rule gets wrong: "merge" and "commit" are write verbs,
// "validate" is unknown. validate_ci_file only lints the YAML it is given.
export const GITLAB_READ_TOOLS = ['list_merge_requests', 'get_merge_request', 'get_commit', 'validate_ci_file']
  .map((tool) => `mcp__gitlab__${tool}`)

export const Config = z.object({
  trustedServers: z.array(z.string()).default(['memory'])
    .description('MCP server names whose tools never ask, such as the local memory store.'),
  readTools: z.array(z.string()).default([...GRAFANA_READ_TOOLS, ...GITLAB_READ_TOOLS])
    .description('Full tool names (mcp__server__tool) to treat as reads regardless of their name.'),
  askTools: z.array(z.string()).default([])
    .description('Full tool names that always ask, even when their name looks like a read.'),
  maxPreviewChars: z.natural().default(600)
    .description('How much of the call arguments the approval reason shows.'),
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

/** 'read' only when the name has a read verb and no write verb; anything else is 'write'. */
export function classify(toolName) {
  if (TRUNCATED.test(toolName)) return 'write'
  const words = toolName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  if (words.some((w) => WRITE_VERBS.has(w))) return 'write'
  if (words.some((w) => READ_VERBS.has(w))) return 'read'
  return 'write'
}

// dsh's own loader for a server whose tools load on demand (the default for
// official connectors). It only adds that server's tools to the session; the
// tools it adds are checked on their own when called.
const LOADER = 'load_tools'

export function decide(exec, config) {
  const parsed = parseMcpName(exec.name)
  if (!parsed) return { action: 'pass' }
  if (config.trustedServers.some((server) => matchesServer(exec.name, server))) return { action: 'pass' }
  if (config.askTools.includes(exec.name)) return { action: 'ask', parsed }
  if (config.readTools.includes(exec.name) || parsed.tool === LOADER) return { action: 'pass' }
  return classify(parsed.tool) === 'read' ? { action: 'pass' } : { action: 'ask', parsed }
}

export function preview(args, max) {
  let text
  try { text = JSON.stringify(args, null, 1) } catch { text = String(args) }
  if (text === undefined) text = ''
  return text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text
}

export function apply(ctx, config) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const verdict = decide(exec, config)
    if (verdict.action !== 'ask') return next()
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
      reason: `Connector "${verdict.parsed.server}" wants to run ${verdict.parsed.tool}, which can change data outside this machine. It will send:\n${preview(exec.arguments, config.maxPreviewChars)}`,
    }
  })
}
