// First run: one pasted key (or a local Ollama model) is enough to start.
// Everything here runs in the main process; the setup page only sees the
// summary from setupState() and sends back the user's choices.
import { execFile, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function loadSettingsModule(runtimeDir) {
  return import(pathToFileURL(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/settings.js')).href)
}

export async function loadContextModule(runtimeDir) {
  return import(pathToFileURL(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/context.js')).href)
}

export async function loadSessionSourcesModule(runtimeDir) {
  return import(pathToFileURL(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/agent-session-import/sources.js')).href)
}

export async function loadSessionImportStoreModule(runtimeDir) {
  return import(pathToFileURL(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/agent-session-import/store.js')).href)
}

export function keyringAvailable(bin = 'secret-tool') {
  return spawnSync(bin, ['search', 'app', 'dsh-linux-probe'], { timeout: 5000, stdio: 'ignore' }).status === 0
}

function secretTool(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile('secret-tool', args, { timeout: 15000 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') return reject(error)
      resolve({ code: error ? error.code : 0, stdout, stderr })
    })
    // execFile reports the child's exit; EPIPE only means it stopped reading first.
    child.stdin.on('error', (error) => { if (error.code !== 'EPIPE') reject(error) })
    child.stdin.end(input ?? '')
  })
}

const refAttrs = (kind, name) => ['app', 'dsh-linux', 'kind', kind, 'name', name]

export async function keyringStore(kind, name, value) {
  const r = await secretTool(['store', `--label=dsh ${kind} ${name}`, ...refAttrs(kind, name)], value)
  if (r.code !== 0) throw new Error(`could not save to the keyring: ${r.stderr.trim()}`)
}

export async function keyringHas(kind, name) {
  return (await secretTool(['lookup', ...refAttrs(kind, name)])).code === 0
}

/** Store one credential where the bundle's selected provider will read it. */
export async function storeCredential({ name, value, useKeyring, dshHome, runtimeDir }) {
  if (useKeyring) return keyringStore('ref', name, value)
  // dsh's own file store: same document format it writes (refs: {NAME: value}).
  const YAML = createRequire(join(runtimeDir, 'package.json'))('yaml')
  const path = join(dshHome, '.credentials.yaml')
  const doc = existsSync(path) ? YAML.parseDocument(readFileSync(path, 'utf8')) : YAML.parseDocument('version: 1\n')
  if (!doc.has('version')) doc.set('version', 1)
  doc.setIn(['refs', name], value)
  mkdirSync(dshHome, { recursive: true, mode: 0o700 })
  writeFileSync(path, doc.toString(), { mode: 0o600 })
  chmodSync(path, 0o600) // mode above only applies when the file is created
}

/** Keys in dsh's plaintext file that the keyring does not have yet. */
export async function legacyCredentials({ dshHome, runtimeDir }) {
  const path = join(dshHome, '.credentials.yaml')
  if (!existsSync(path)) return { refs: {}, records: {} }
  const YAML = createRequire(join(runtimeDir, 'package.json'))('yaml')
  let doc
  try { doc = YAML.parse(readFileSync(path, 'utf8')) ?? {} } catch { return { refs: {}, records: {} } }
  return { refs: doc.refs ?? {}, records: doc.records ?? {} }
}

/** Copy the file's keys and grants into the keyring; the file is left as it is. */
export async function copyLegacyToKeyring(legacy) {
  let copied = 0
  for (const [name, value] of Object.entries(legacy.refs)) {
    if (typeof value !== 'string' || !value || await keyringHas('ref', name)) continue
    await keyringStore('ref', name, value)
    copied++
  }
  for (const [key, record] of Object.entries(legacy.records)) {
    if (!record || await keyringHas('record', key)) continue
    await keyringStore('record', key, JSON.stringify(record))
    copied++
  }
  return copied
}

async function credentialPresent(name, { useKeyring, dshHome, runtimeDir }) {
  const legacy = await legacyCredentials({ dshHome, runtimeDir })
  if (typeof legacy.refs[name] === 'string' && legacy.refs[name].length > 0) return true
  return useKeyring ? keyringHas('ref', name) : false
}

export async function detectOllama(fetchImpl = fetch) {
  try {
    const res = await fetchImpl('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1500) })
    if (!res.ok) return []
    const body = await res.json()
    return (body.models ?? []).map((m) => m.name).filter((n) => typeof n === 'string')
  } catch { return [] }
}

function countSkills(dir) {
  try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'SKILL.md'))).length } catch { return 0 }
}

export function glabMcpAvailable(env = process.env) {
  // Presence/capability check only: this does not authenticate or call GitLab.
  return new Promise((resolve) => {
    execFile(env.DSH_LINUX_GLAB || 'glab', ['mcp', 'serve', '--help'], { timeout: 5000 }, (error) => resolve(!error))
  })
}

function normalizeGitlabTransport(value) {
  return value === 'glab' ? 'glab' : 'remote'
}

async function discoveryDirs(projectDirs, current, extra = []) {
  let known = []
  try { known = await projectDirs?.() ?? [] } catch (error) {
    console.warn('dsh-linux setup: could not list project directories:', error instanceof Error ? error.message : String(error))
  }
  const saved = (current.mcpImports ?? []).map((entry) => entry?.cwd).filter((cwd) => typeof cwd === 'string')
  return [...new Set([...saved, ...known, ...extra])]
}

function normalizeImport(entry) {
  if (typeof entry === 'string') return { name: entry }
  if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string') return undefined
  return { name: entry.name, ...(typeof entry.cwd === 'string' ? { cwd: entry.cwd } : {}) }
}

export async function setupState({ runtimeDir, env = process.env, useKeyring, dshHome, projectDirs }) {
  const home = env.HOME || homedir()
  const context = await loadContextModule(runtimeDir)
  const legacy = await legacyCredentials({ dshHome, runtimeDir })
  const settings = await loadSettingsModule(runtimeDir)
  // Providers whose key is already saved (names only; values never leave main).
  const savedProviders = settings.PROVIDERS.filter((p) => typeof legacy.refs[p.credential] === 'string' && legacy.refs[p.credential]).map((p) => p.id)
  const current = (await loadSettingsModule(runtimeDir)).readSettings(env)
  let discovery = { sessions: [], errors: [] }
  if (!current.setupDone) discovery = await (await loadSessionSourcesModule(runtimeDir)).discoverSessions({ env })
  // First run has no DSH sessions yet, so the projects of sessions about to be
  // imported also need their .mcp.json servers offered.
  const sessionDirs = discovery.sessions.map((session) => session.cwd).filter((cwd) => typeof cwd === 'string' && cwd !== '')
  const workspaces = await discoveryDirs(projectDirs, current, sessionDirs)
  const sourceNames = { 'claude-code': 'Claude Code', opencode: 'OpenCode', codex: 'OpenAI Codex' }
  const sessionSources = Object.entries(sourceNames).map(([source, label]) => ({
    source, label,
    sessions: discovery.sessions.filter((session) => session.source === source).map((session, index) => ({ ...session, selected: index < 10 })),
  })).filter((group) => group.sessions.length > 0)
  return {
    setupDone: !!current.setupDone,
    sessionSources,
    sessionErrors: discovery.errors,
    mcpImports: (current.mcpImports ?? []).map(normalizeImport).filter(Boolean),
    connectors: current.connectors ?? [],
    gitlabTransport: normalizeGitlabTransport(current.gitlabTransport),
    grafanaUrl: typeof current.grafanaUrl === 'string' ? current.grafanaUrl : '',
    keyring: useKeyring,
    ollamaModels: await detectOllama(),
    claudeMd: existsSync(join(home, '.claude/CLAUDE.md')),
    agentsMd: existsSync(join(dshHome, 'AGENTS.md')),
    skills: countSkills(join(home, '.claude/skills')) + countSkills(join(home, '.agents/skills')),
    mcpServers: context.discoverMcpServers(env, [home, ...workspaces]).map((s) => ({ name: s.name, source: s.source, cwd: s.cwd ?? null, unsupported: s.unsupported ?? null, disabled: !!s.disabled })),
    legacyKeys: useKeyring ? Object.keys(legacy.refs).length + Object.keys(legacy.records).length : 0,
    savedProviders,
  }
}

/**
 * Asks a connector's MCP server whether it takes this token. Returns the message
 * for a definite refusal; undefined when it accepts, or cannot be reached to say.
 */
export async function checkConnectorToken({ url, token, label, scopeHint, timeoutMs = 10_000 }) {
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dsh-linux-setup', version: '1' } } }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch { return undefined }
  const body = await response.text().catch(() => '')
  if (response.ok) return undefined
  if (response.status === 401) return `${label} rejected this token: check that it is complete, not expired and not revoked.`
  if (response.status === 403) {
    if (/insufficient_scope/.test(`${response.headers.get('www-authenticate') ?? ''} ${body}`)) return scopeHint ?? `${label} refused this token: it lacks the access its MCP server needs.`
    let detail = ''
    try { const j = JSON.parse(body); detail = String(j.error_description ?? j.message ?? j.error ?? '').slice(0, 200) } catch {}
    return `${label} refused this token (HTTP 403)${detail ? `: ${detail}` : '.'}`
  }
  if (response.status === 404) return `${label} has no MCP server at ${url}.`
  return undefined
}

/**
 * Apply the setup page's choices. `choice` is one of
 *   { kind: 'key', key, mcpImports, copyLegacy }
 *   { kind: 'ollama', model, mcpImports, copyLegacy }
 *   { kind: 'skip', mcpImports, copyLegacy }
 */
export async function applySetup(choice, { runtimeDir, env = process.env, useKeyring, dshHome, projectDirs, checkToken = checkConnectorToken, checkGlab = glabMcpAvailable }) {
  const settings = await loadSettingsModule(runtimeDir)
  const context = await loadContextModule(runtimeDir)
  const current = settings.readSettings(env)
  const gitlabTransport = normalizeGitlabTransport(choice.gitlabTransport ?? current.gitlabTransport)
  if (gitlabTransport === 'glab' && !await checkGlab(env)) {
    throw new Error('This needs a glab that still has `glab mcp serve`. Choose remote MCP instead, or install a compatible glab.')
  }
  // Consent covers the server as it is configured right now (its fingerprint).
  const requested = (Array.isArray(choice.mcpImports) ? choice.mcpImports : []).map(normalizeImport).filter(Boolean)
  const picked = new Set(requested.map((e) => `${e.name}\0${e.cwd ?? ''}`))
  const pickedDirs = requested.map((e) => e.cwd).filter((cwd) => typeof cwd === 'string' && cwd !== '')
  const workspaces = await discoveryDirs(projectDirs, current, pickedDirs)
  const discovered = context.discoverMcpServers(env, [env.HOME || homedir(), ...workspaces])
  const found = new Set(discovered.map((s) => `${s.name}\0${s.cwd ?? ''}`))
  // Keep approvals for project directories that are unavailable (missing); a
  // server removed from a directory that was scanned loses its approval.
  const preserved = (current.mcpImports ?? []).filter((entry) => entry && typeof entry === 'object' && typeof entry.cwd === 'string'
    && !found.has(`${entry.name}\0${entry.cwd}`) && !existsSync(entry.cwd))
  const selectedImports = discovered.filter((s) => picked.has(`${s.name}\0${s.cwd ?? ''}`) && !s.unsupported)
    .map((s) => ({ name: s.name, ...(s.cwd === undefined ? {} : { cwd: s.cwd }), fingerprint: context.fingerprint(s) }))
  const mcpImports = [...preserved, ...selectedImports]
  let sessionImportQueue
  if (Array.isArray(choice.sessionImports)) {
    const sources = await loadSessionSourcesModule(runtimeDir)
    const store = await loadSessionImportStoreModule(runtimeDir)
    const selected = await sources.resolveSelections({ env, selections: choice.sessionImports })
    sessionImportQueue = store.mergeImportQueue(store.readImportStore(env).queue, selected)
  }
  const change = { setupDone: true, mcpImports, gitlabTransport }
  if (sessionImportQueue) change.sessionImportQueue = sessionImportQueue
  if (choice.copyLegacy && useKeyring) await copyLegacyToKeyring(await legacyCredentials({ dshHome, runtimeDir }))
  // Connector tokens: stored like provider keys, enabled by name.
  const connectors = new Set(current.connectors ?? [])
  // Grafana needs its URL too; a blank field keeps the saved one.
  const typedUrl = typeof choice.grafanaUrl === 'string' ? choice.grafanaUrl.trim() : ''
  if (typedUrl) {
    const url = context.grafanaUrl(typedUrl)
    if (!url) throw new Error('That Grafana URL does not look right: use https://, such as https://yours.grafana.net.')
    change.grafanaUrl = url
  }
  // Check every token before storing any, so a refused one leaves nothing half-saved.
  const tokens = []
  for (const [id, field] of [['github', 'githubToken'], ['gitlab', 'gitlabToken'], ['grafana', 'grafanaToken']]) {
    if (id === 'gitlab' && gitlabTransport === 'glab') continue // glab uses its own login; typed tokens are intentionally ignored
    const token = typeof choice[field] === 'string' ? choice[field].trim() : ''
    if (!token) continue
    const connector = context.CONNECTORS[id]
    if (/\s/.test(token) || token.length < 20) throw new Error(`That ${connector.label} token does not look right.`)
    if (id === 'grafana' && !(change.grafanaUrl ?? context.grafanaUrl(current.grafanaUrl))) throw new Error('Add your Grafana URL with the token.')
    // dsh drops a connector whose server refuses the token without a word, so ask the server now.
    const config = connector.config({ ...current, ...change }, env)
    if (config.transport === 'streamable-http') {
      const problem = await checkToken({ url: config.url, token, label: connector.label, scopeHint: connector.scopeHint })
      if (problem) throw new Error(problem)
    }
    tokens.push({ id, credential: connector.credential, token })
  }
  for (const { id, credential, token } of tokens) {
    await storeCredential({ name: credential, value: token, useKeyring, dshHome, runtimeDir })
    connectors.add(id)
  }
  if (gitlabTransport === 'glab') connectors.add('gitlab')
  else if (connectors.has('gitlab') && !tokens.some((token) => token.id === 'gitlab') && !await credentialPresent('GITLAB_MCP_TOKEN', { useKeyring, dshHome, runtimeDir })) connectors.delete('gitlab')
  change.connectors = [...connectors]
  // Only the first provider, or a new model of the same one, sets the default:
  // a key added later (DeepSeek for web search, say) must not move every new session.
  const savedDefault = current.defaultModel
  const keepDefault = (next) => (typeof savedDefault?.provider === 'string' && savedDefault.provider !== next.provider ? savedDefault : next)
  if (choice.kind === 'key') {
    if (typeof choice.key !== 'string') throw new Error('Paste an API key.')
    const provider = settings.detectProvider(choice.key)
    if (!provider) throw new Error(`That does not look like an API key (expected ${[...new Set(settings.PROVIDERS.flatMap((p) => p.prefixes ?? [p.prefix]))].join(', ')}).`)
    await storeCredential({ name: provider.credential, value: choice.key.trim(), useKeyring, dshHome, runtimeDir })
    const providers = new Set(settings.readSettings(env).providers ?? [])
    if (Object.keys(provider.route).length) providers.add(provider.id)
    Object.assign(change, { providers: [...providers], defaultModel: keepDefault(provider.defaultModel) })
  } else if (choice.kind === 'saved') {
    // Start with keys already in ~/.dsh/.credentials.yaml: into the keyring if
    // there is one, then routes and a default model for the providers found.
    const legacy = await legacyCredentials({ dshHome, runtimeDir })
    if (useKeyring) await copyLegacyToKeyring(legacy)
    const saved = settings.PROVIDERS.filter((p) => typeof legacy.refs[p.credential] === 'string' && legacy.refs[p.credential])
    if (!saved.length) throw new Error('No saved DeepSeek, OpenAI, OpenRouter or Anthropic key was found.')
    const providers = new Set(settings.readSettings(env).providers ?? [])
    for (const p of saved) if (Object.keys(p.route).length) providers.add(p.id)
    const preferred = ['deepseek', 'openai', 'openrouter', 'anthropic'].map((id) => saved.find((p) => p.id === id)).find(Boolean)
    Object.assign(change, { providers: [...providers], defaultModel: keepDefault(preferred.defaultModel) })
  } else if (choice.kind === 'ollama') {
    if (typeof choice.model !== 'string' || !choice.model) throw new Error('Pick a local model.')
    // Ollama ignores the key, but the OpenAI-compatible client insists on one.
    await storeCredential({ name: 'OLLAMA_API_KEY', value: 'ollama', useKeyring, dshHome, runtimeDir })
    const providers = new Set(settings.readSettings(env).providers ?? [])
    providers.add('ollama')
    Object.assign(change, { providers: [...providers], ollamaModel: choice.model, defaultModel: keepDefault({ provider: 'ollama', model: choice.model }) })
  }
  return settings.writeSettings(change, env)
}
