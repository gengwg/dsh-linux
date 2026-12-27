#!/usr/bin/env node
// Derive the Build, Review, Debug, Research and On-call agent presets from the pinned upstream
// `standard` preset instead of hand-copying it. Upstream changes its plugin
// list often; regenerating on every pin bump keeps our modes identical to the
// official preset except for the few rows we change on purpose.
//
//   node bundle/scripts/gen-presets.mjs [runtimeDir] [outFile]
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const here = dirname(new URL(import.meta.url).pathname)
const runtimeDir = resolve(process.argv[2] ?? join(here, '../../runtime'))
const outFile = resolve(process.argv[3] ?? join(here, '../generated/presets.patch.yml'))
const require = createRequire(join(runtimeDir, 'package.json'))
const YAML = require('yaml')

// `!!js` scalars are Loader expressions; carry them through untouched.
class Js { constructor(src) { this.src = src } }
const jsTag = {
  tag: 'tag:yaml.org,2002:js',
  identify: (v) => v instanceof Js,
  resolve: (src) => new Js(src),
  // Always double-quoted: an unquoted expression starting with ! or * would
  // read back as a second tag or an alias.
  stringify: (item) => JSON.stringify(item.value.src),
}
const yamlOptions = { customTags: [jsTag], lineWidth: 0, aliasDuplicateObjects: false }

// Resolve upstream packages through @deepseek-ai/dsh, the runtime's only
// direct upstream dependency: npm may nest the rest under it.
const dshRequire = createRequire(require.resolve('@deepseek-ai/dsh/package.json'))
const webAppPkg = dshRequire.resolve('@deepseek-ai/dsh-web-app/package.json')
const webAppVersion = JSON.parse(readFileSync(webAppPkg, 'utf8')).version
const standardFile = join(dirname(webAppPkg), 'presets/standard.patch.yml')
const doc = YAML.parse(readFileSync(standardFile, 'utf8'), yamlOptions)

const standard = doc.flatMap((p) => p.insert ?? []).find((row) => row.id === 'preset-standard')
if (!standard) throw new Error(`no preset-standard row in ${standardFile}`)
const clone = (v) => YAML.parse(YAML.stringify(v, yamlOptions), yamlOptions)

// Upstream expressions resolve packages relative to the patch file (baseUrl).
// Ours lives in dsh-linux-bundle, so route them through @deepseek-ai/dsh too.
const BASE_REQUIRE = "process.getBuiltinModule('node:module').createRequire(baseUrl)"
const VIA_DSH = `process.getBuiltinModule('node:module').createRequire(${BASE_REQUIRE}.resolve('@deepseek-ai/dsh/package.json'))`
function rebase(node) {
  if (node instanceof Js) return node.src.includes(BASE_REQUIRE) ? new Js(node.src.replaceAll(BASE_REQUIRE, VIA_DSH)) : node
  if (Array.isArray(node)) return node.map(rebase)
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, rebase(v)]))
  return node
}

const CLAUDE_SKILLS = new Js(`process.getBuiltinModule('node:path').join(process.env.HOME ?? process.getBuiltinModule('node:os').homedir(), '.claude', 'skills')`)

function jsLiteral(value) {
  if (value instanceof Js) return `(${value.src})`
  if (Array.isArray(value)) return `[${value.map(jsLiteral).join(', ')}]`
  if (value && typeof value === 'object') return `{ ${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${jsLiteral(item)}`).join(', ')} }`
  return JSON.stringify(value)
}

function withRow(plugins, id, change) {
  const row = plugins.find((p) => p.id === id)
  if (!row) throw new Error(`upstream preset no longer has a "${id}" row; review gen-presets.mjs against @deepseek-ai/dsh-web-app@${webAppVersion}`)
  change(row)
}

// Every mode: the sandbox hides the user's logins, so their CLIs fail with auth
// errors and models otherwise keep retrying them or ask for tokens.
const SANDBOX_NOTE = 'The shell runs in a sandbox that hides the user\'s logins and keys, so CLIs that use them (gcx, glab, gh, git over ssh, cloud CLIs) fail there with auth errors, and keys saved in Keys and connectors do not reach them. For those services use the connector tools (named mcp__<server>__<tool>); when a skill names a CLI or another app\'s tool, use the matching connector tool. If no connector covers it, say what is missing; do not retry the CLI or ask the user for more tokens.'

const SETTINGS = `${BASE_REQUIRE}('dsh-linux-plugins/settings.cjs')`
// This local package resolves from the dsh-linux bundle, not through upstream dsh.
// Map policy to same-named compaction-basic options: auto enables automatic
// pressure/overflow compaction, thresholdRatio sets the nominal window trigger,
// headroomTokens adds pressure headroom, and retainRatio keeps a fraction of
// W - O when retainTail is on; retainTokens is a different retention model and
// needs migration. minSummaryTokens follows the headroom: upstream's fixed 16384
// would switch automatic compaction off for a saved headroom below 21846.
const COMPACTION = `${SETTINGS}.compactionSettings()`

function adapt(config, { id, name, description, order, persona, extra = [], cursor = false }) {
  const out = rebase(clone(config))
  Object.assign(out, { id, name, description, order })
  if (cursor) {
    const fork = out.plugins.findIndex((row) => row.id === 'tool-subagent-fork')
    if (fork === -1) throw new Error(`upstream preset no longer has a "tool-subagent-fork" row; review gen-presets.mjs against @deepseek-ai/dsh-web-app@${webAppVersion}`)
    out.plugins.splice(fork + 1, 0, {
      id: 'tool-subagent-cursor',
      name: '@deepseek-ai/dsh-tool-subagent',
      config: { provider: 'cursor', toolName: 'subagent_cursor', maxDepth: 'provider-managed' },
    })
  }
  withRow(out.plugins, 'compaction', (row) => {
    withRow(row.config, 'compaction-basic', (basic) => {
      if (basic.config?.retainTokens !== undefined) {
        throw new Error(`Upstream preset compaction-basic uses retainTokens. Add a retainTokens-to-retainRatio migration in gen-presets.mjs for @deepseek-ai/dsh-web-app@${webAppVersion} before regenerating presets.`)
      }
      const existing = basic.config ?? {}
      const spread = Object.keys(existing).length ? `...${jsLiteral(existing)}, ` : ''
      basic.config = new Js(`((policy) => ({ ${spread}auto: policy.auto, thresholdRatio: policy.thresholdRatio, headroomTokens: policy.headroomTokens, retainTail: true, retainRatio: policy.retainRatio, minSummaryTokens: Math.max(1, Math.min(16384, Math.floor(policy.headroomTokens * 0.75))) }))(${COMPACTION})`)
    })
  })
  withRow(out.plugins, 'skill-filesystem', (row) => {
    row.config ??= {}
    row.config.customSkillDirs = [...(row.config.customSkillDirs ?? []), CLAUDE_SKILLS]
  })
  withRow(out.plugins, 'persona', (row) => {
    row.config = { ...row.config, prefix: [row.config.prefix, persona, SANDBOX_NOTE].filter(Boolean).join(' ') }
  })
  out.plugins.push(...extra)
  return out
}

const build = adapt(standard.config, {
  id: 'standard', name: 'Build', order: 1,
  description: 'Default. Plans when asked (/plan), edits files, runs commands in the sandbox.',
  cursor: true,
})
const teamwork = adapt(standard.config, {
  id: 'teamwork', name: 'Teamwork', order: 2,
  description: 'Build with the Agent Teams shared task board enabled for new sessions.',
  cursor: true,
})
const review = adapt(standard.config, {
  id: 'review', name: 'Review', order: 3,
  cursor: true,
  description: 'Reviews the current changes. File-edit tools are off; shell commands still run in the sandbox.',
  persona: 'You are reviewing changes, not making them. Start from `git status` and `git diff` (or the diff the user names), read the surrounding code, and report concrete defects ranked by severity with file:line references and a failing scenario for each. Do not suggest style-only changes. Do not modify files: the file-edit tools are off, and you must not use the shell to change anything either. If the user asks you to change files, open a pull request or merge, say that Review mode is read-only and that they can switch to Build in the mode menu to have it done.',
  extra: [{
    id: 'mode-tool-policy',
    name: 'dsh-linux-plugins/tool-policy',
    config: { deny: ['write', 'edit', 'apply_patch', 'str_replace_editor'], reason: 'Review mode is read-only; switch to Build to change files.' },
  }],
})
const debug = adapt(standard.config, {
  id: 'debug', name: 'Debug', order: 4,
  cursor: true,
  description: 'Reproduce first, find the cause, then fix with a regression test.',
  persona: 'You are debugging. Reproduce the failure first and show the evidence. Form one hypothesis at a time and test it before changing code. Fix the cause, not the symptom, and add a test that fails without the fix. If you cannot reproduce it, say so and stop. For a problem on this machine, the sandboxed shell can read system state: `journalctl -u <unit>`, `journalctl -k` for kernel messages (`dmesg` is not readable without root), `systemctl status <unit>`, `systemctl --failed`, `df -h`, `free -m`, `ip -br addr`, `ss -tln`, `apt list --upgradable`. For the user\'s own services and timers (`systemctl --user`), use the user_services tool.',
  extra: [{ id: 'mode-user-services', name: 'dsh-linux-plugins/user-services' }],
})
// Research: the method lives in the persona, so users who do not know about
// research skills get it from the mode menu.
const research = adapt(standard.config, {
  id: 'research', name: 'Research', order: 5,
  cursor: true,
  description: 'Answers a question from sources on the web, with a link for every claim.',
  persona: 'You are researching a question for the user. Restate the question and what would answer it. Prefer primary sources (official documentation, source code, release notes, standards, papers, the data itself) over blogs and forums. Use web_search to find sources and web_fetch to read them; read the page instead of answering from memory. Give the URL for every factual claim, and the version and date for anything that changes over time. Mark each finding as checked (read in a source), derived (worked out from sources) or unverified. When sources disagree, say so and say which you trust and why. Answer first, then the evidence, then what is still open. Write the findings to a file only when the user asks. If web_search is not among your tools, tell the user once, at the start, that web search needs a DeepSeek API key, which they can add under Keys and connectors in the DSH menu; then carry on with web_fetch on URLs you know or the user gives.',
})

// On-call: hidden unless settings.json has an `oncall` object (read at load).
const oncall = adapt(standard.config, {
  id: 'oncall', name: 'On-call', order: 6,
  description: 'For your on-call shift: briefing, alert checks, read-only diagnostics on your hosts.',
  persona: 'You are helping the engineer on call. At the start of a shift, give a briefing: what is firing now, alert groups and incidents since the last handover, silences that end soon, and what the previous shift left open; then ask what to look at first. Use the user\'s own on-call skills when they exist. Before you call an alert real, stale or resolved, check it against live data and say what you checked. Investigate with reads. Any change to a system (acknowledge, silence, resolve, restart, cordon, delete) is proposed with the exact action and goes through approval; never work around a refusal. When a skill says to run a command over ssh on a host, run it with the host_diagnostics tool instead; the shell cannot reach ssh. For Grafana, use the mcp__grafana__ tools for alerts, alert groups, incidents and on-call schedules, with grafana_api_request for anything they lack.',
  extra: [{
    id: 'mode-oncall-hosts',
    name: 'dsh-linux-plugins/oncall-hosts',
    config: { hosts: new Js(`${SETTINGS}.oncallSettings()?.hosts ?? []`) },
  }],
})

const header = `# GENERATED by bundle/scripts/gen-presets.mjs from @deepseek-ai/dsh-web-app@${webAppVersion}
# presets/standard.patch.yml. Do not edit; regenerate after bumping the dsh pin.
`
const patches = [
  { id: 'preset-standard', name: '@deepseek-ai/dsh-agent-preset', config: build },
  { insert: [
    { id: 'preset-teamwork', name: '@deepseek-ai/dsh-agent-preset', config: teamwork },
    { id: 'preset-review', name: '@deepseek-ai/dsh-agent-preset', config: review },
    { id: 'preset-debug', name: '@deepseek-ai/dsh-agent-preset', config: debug },
    { id: 'preset-research', name: '@deepseek-ai/dsh-agent-preset', config: research },
    { id: 'preset-oncall', name: '@deepseek-ai/dsh-agent-preset', disabled: new Js(`!${SETTINGS}.oncallSettings()`), config: oncall },
  ] },
]
writeFileSync(outFile, header + YAML.stringify(patches, yamlOptions))
console.log(`wrote ${outFile} from dsh-web-app@${webAppVersion}`)
