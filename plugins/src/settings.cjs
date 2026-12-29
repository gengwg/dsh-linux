// The DSH Linux settings file ($XDG_CONFIG_HOME/dsh-linux/settings.json) and
// the provider knowledge shared by the shell's first run and the bundle: which
// provider a pasted key belongs to, the route it needs, and the model to start
// on. The bundle reads it through `!!js` so one pasted key is enough to chat.
'use strict'
// CommonJS on purpose: the bundle's !!js expressions require() it while the
// context plugin imports it, and Node refuses require() of an ES module that
// is still loading (ERR_REQUIRE_ESM_RACE_CONDITION).
const { accessSync, closeSync, constants: fsConstants, existsSync, fsyncSync, openSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, renameSync, rmdirSync, unlinkSync } = require('node:fs')
const { randomUUID } = require('node:crypto')
const { homedir } = require('node:os')
const { dirname, isAbsolute, join } = require('node:path')

// Ordered: the first matching prefix wins, so sk-or-, sk-ant- and OpenAI's
// sk-proj-/sk-svcacct-/sk-admin- are checked before DeepSeek's plain sk-.
// `prefix` is the primary/display prefix; `prefixes` lists every accepted
// prefix. OpenAI's legacy sk- keys are indistinguishable from DeepSeek's sk-
// prefix, so they are imported as DeepSeek here; add them as OpenAI on the
// Models page.
const PROVIDERS = [
  {
    id: 'openrouter', label: 'OpenRouter', prefix: 'sk-or-', credential: 'OPENROUTER_API_KEY',
    route: { openrouter: { apiKeyEnv: 'OPENROUTER_API_KEY' } },
    defaultModel: { provider: 'openrouter', model: '~deepseek/deepseek-flash-latest' },
  },
  {
    id: 'anthropic', label: 'Anthropic', prefix: 'sk-ant-', credential: 'ANTHROPIC_API_KEY',
    route: { anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY' } },
    defaultModel: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
  },
  {
    id: 'openai', label: 'OpenAI', prefix: 'sk-proj-', prefixes: ['sk-proj-', 'sk-svcacct-', 'sk-admin-'],
    credential: 'OPENAI_API_KEY',
    route: { openai: { apiKeyEnv: 'OPENAI_API_KEY' } },
    defaultModel: { provider: 'openai', model: 'gpt-6.3-astra' },
  },
  {
    // dsh's built-in DeepSeek adapter: no pi-ai route needed.
    id: 'deepseek', label: 'DeepSeek', prefix: 'sk-', credential: 'DEEPSEEK_API_KEY',
    route: {},
    defaultModel: { provider: 'deepseek-official', model: 'deepseek-flash' },
  },
]

const DEFAULT_MODEL = PROVIDERS.find((p) => p.id === 'deepseek').defaultModel

function detectProvider(key) {
  const k = String(key ?? '').trim()
  if (!/^sk-[A-Za-z0-9_-]{8,}$/.test(k)) return undefined
  return PROVIDERS.find((p) => (p.prefixes ?? [p.prefix]).some((prefix) => k.startsWith(prefix)))
}

function settingsPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config')
  return join(base, 'dsh-linux', 'settings.json')
}

function readSettings(env = process.env) {
  try { return readSettingsStrict(env) } catch (error) {
    if (error?.code === 'ERR_SETTINGS_INVALID' || error?.code === 'ENOENT') return {}
    throw error
  }
}

function readSettingsStrict(env = process.env) {
  // Writes use strict reads so malformed content is backed up rather than lost.
  let value
  try { value = JSON.parse(readFileSync(settingsPath(env), 'utf8')) }
  catch (error) {
    if (error?.code === 'ENOENT') return {}
    if (error instanceof SyntaxError) {
      const wrapped = new Error(`Unable to parse dsh-linux settings.json: ${error.message}`)
      wrapped.code = 'ERR_SETTINGS_INVALID'
      throw wrapped
    }
    throw error
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  const error = new Error('dsh-linux settings.json must contain a JSON object')
  error.code = 'ERR_SETTINGS_INVALID'
  throw error
}

const SETTINGS_LOCK_WAIT_ARRAY = new Int32Array(new SharedArrayBuffer(4))

function acquireSettingsLock(path, writeOwner = (owner, token) => writeFileSync(owner, token, { mode: 0o600 })) {
  // Atomics.wait blocks this thread. Settings writes run off the request path
  // (the Host's route calls are serialized by the fetch registry), so the
  // bounded ~1s retry budget is acceptable; keep writeSettings off hot paths.
  const lockPath = `${path}.lock`
  const ownerPath = join(lockPath, 'owner')
  for (let attempt = 0; attempt < SETTINGS_LOCK_ATTEMPTS; attempt++) {
    const tempPath = `${lockPath}.${process.pid}.${randomUUID()}.tmp`
    const tempOwnerPath = join(tempPath, 'owner')
    const token = `${process.pid}:${randomUUID()}`
    const cleanupTemp = () => {
      try { unlinkSync(tempOwnerPath) } catch {}
      try { rmdirSync(tempPath) } catch {}
    }
    let tempCreated = false
    try {
      mkdirSync(tempPath, { mode: 0o700 })
      tempCreated = true
      writeOwner(tempOwnerPath, token)
      if (!existsSync(lockPath)) {
        renameSync(tempPath, lockPath)
        return () => {
          try {
            if (readFileSync(ownerPath, 'utf8') === token) {
              unlinkSync(ownerPath)
              rmdirSync(lockPath)
            }
          } catch (error) {
            if (error?.code !== 'ENOENT') console.warn('dsh-linux: settings lock cleanup failed')
          }
        }
      }
      cleanupTemp()
    } catch (error) {
      if (tempCreated) cleanupTemp()
      if (error?.code !== 'EEXIST' && error?.code !== 'ENOTEMPTY') throw error
    }
    Atomics.wait(SETTINGS_LOCK_WAIT_ARRAY, 0, 0, Math.min(2 ** attempt, SETTINGS_LOCK_WAIT_CAP_MS))
  }
  throw new Error('settings.json.lock is held by another writer or a crashed writer; after confirming no writer is running, remove it and retry')
}

let corruptBackupSequence = 0
function backupCorruptSettings(path) {
  const backup = `${path}.corrupt-${Date.now()}-${++corruptBackupSequence}-${randomUUID()}`
  const tmp = `${backup}.tmp`
  try {
    const fd = openSync(tmp, 'w', 0o600)
    try {
      writeFileSync(fd, readFileSync(path))
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(tmp, backup)
  } catch (error) {
    try { unlinkSync(tmp) } catch {}
    throw error
  }
  const directory = openSync(dirname(path), 'r')
  try { fsyncSync(directory) } finally { closeSync(directory) }
  const MAX_CORRUPT_BACKUPS = 3 // Keep three recovery copies, then discard older ones.
  const CORRUPT_BACKUP = /^settings\.json\.corrupt-(\d+)-(\d+)-/
  const backups = readdirSync(dirname(path))
    .filter((file) => file.startsWith('settings.json.corrupt-'))
    .sort((a, b) => {
      const am = CORRUPT_BACKUP.exec(a)
      const bm = CORRUPT_BACKUP.exec(b)
      if (am && bm) return Number(am[1]) - Number(bm[1]) || Number(am[2]) - Number(bm[2])
      if (am) return -1
      if (bm) return 1
      return a < b ? -1 : a > b ? 1 : 0
    })
  for (const file of backups.slice(0, Math.max(0, backups.length - MAX_CORRUPT_BACKUPS))) {
    try { unlinkSync(join(dirname(path), file)) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  }
  // This shared module has no Cordis logger; the shell and Host both use console.warn.
  console.warn(`dsh-linux: moved unreadable settings.json to ${backup}; other settings were reset and must be recovered from that file`)
}

function writeSettings(change, env = process.env) {
  const path = settingsPath(env)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const release = acquireSettingsLock(path)
  try {
    let current
    try { current = readSettingsStrict(env) }
    catch (error) {
      if (error?.code !== 'ERR_SETTINGS_INVALID') throw error
      backupCorruptSettings(path)
      current = {}
    }
    const next = { ...current, ...change }
    const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
    try {
      const fd = openSync(tmp, 'w', 0o600)
      try {
        writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`)
        fsyncSync(fd)
      } finally { closeSync(fd) }
      renameSync(tmp, path)
      const directory = openSync(dirname(path), 'r')
      try { fsyncSync(directory) } finally { closeSync(directory) }
    } catch (error) {
      try { unlinkSync(tmp) } catch {}
      throw error
    }
    return next
  } finally { release() }
}

const DEFAULT_TYPE_TO_FOCUS_SETTINGS = Object.freeze({ typeToFocus: true })

function typeToFocusSettings(env = process.env) {
  const stored = readSettings(env).typeToFocus
  return { typeToFocus: typeof stored === 'boolean' ? stored : DEFAULT_TYPE_TO_FOCUS_SETTINGS.typeToFocus }
}

function writeTypeToFocusSettings(on, env = process.env) {
  if (typeof on !== 'boolean') throw new TypeError('typeToFocus must be a boolean')
  writeSettings({ typeToFocus: on }, env)
  return on
}

/** A local Ollama server's OpenAI-compatible route, serving the chosen model. */
function ollamaRoute(model) {
  return { ollama: { api: 'openai-completions', baseURL: 'http://127.0.0.1:11434/v1', apiKeyEnv: 'OLLAMA_API_KEY', models: [{ id: model }] } }
}

/** llm-pi-ai `providers` for the providers the user added keys for. */
function llmProviders(env = process.env) {
  const settings = readSettings(env)
  const added = new Set(settings.providers ?? [])
  const routes = Object.assign({}, ...PROVIDERS.filter((p) => added.has(p.id)).map((p) => p.route))
  if (added.has('ollama') && typeof settings.ollamaModel === 'string' && settings.ollamaModel) Object.assign(routes, ollamaRoute(settings.ollamaModel))
  return routes
}

function defaultModel(env = process.env) {
  const m = readSettings(env).defaultModel
  return m && typeof m.provider === 'string' && typeof m.model === 'string' ? m : DEFAULT_MODEL
}

const DEFAULT_COMPACTION_SETTINGS = Object.freeze({ auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.16 })
const DEFAULT_PROMPT_SUGGESTION_SETTINGS = Object.freeze({ enabled: false })
const COMPACTION_FIELDS = ['auto', 'thresholdRatio', 'headroomTokens', 'retainRatio']
const MAX_HEADROOM_TOKENS = 1_000_000
const DEFAULT_MODEL_FAVORITES_SETTINGS = Object.freeze({ favorites: [] })
const MODEL_FAVORITE_LIMIT = 50
const MODEL_FAVORITE_FIELD_LIMIT = 200
class CompactionSettingsValidationError extends TypeError {}
class PromptSuggestionSettingsValidationError extends TypeError {}
class ModelFavoritesSettingsValidationError extends TypeError {}
const SETTINGS_LOCK_ATTEMPTS = 10
const SETTINGS_LOCK_WAIT_CAP_MS = 50
// Lock conflicts fail closed; another writer's lock is never reclaimed.
const lastCompactionWarnings = new Map()
const lastPromptSuggestionWarnings = new Map()
const lastModelFavoritesWarnings = new Map()

function validateCompactionSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CompactionSettingsValidationError('compaction settings must be an object')
  const keys = Object.keys(value)
  if (keys.length !== COMPACTION_FIELDS.length || COMPACTION_FIELDS.some((key) => !Object.hasOwn(value, key))) {
    throw new CompactionSettingsValidationError(`compaction settings must contain exactly ${COMPACTION_FIELDS.join(', ')}`)
  }
  for (const key of keys) if (!COMPACTION_FIELDS.includes(key)) throw new CompactionSettingsValidationError(`unknown compaction setting "${key}"`)
  if (typeof value.auto !== 'boolean') throw new CompactionSettingsValidationError('compaction auto must be a boolean')
  for (const key of ['thresholdRatio', 'retainRatio']) {
    if (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] <= 0 || value[key] > 1) {
      throw new CompactionSettingsValidationError(`compaction ${key} must be a number in (0, 1]`)
    }
  }
  if (!Number.isSafeInteger(value.headroomTokens) || value.headroomTokens < 1 || value.headroomTokens > MAX_HEADROOM_TOKENS) {
    throw new CompactionSettingsValidationError('compaction headroomTokens must be a positive integer no greater than 1000000')
  }
  if (value.retainRatio >= value.thresholdRatio) throw new CompactionSettingsValidationError('compaction retainRatio must be less than thresholdRatio')
  return {
    auto: value.auto,
    thresholdRatio: value.thresholdRatio,
    headroomTokens: value.headroomTokens,
    retainRatio: value.retainRatio,
  }
}

// Invalid stored content fails closed: callers get invalidValue plus a warning,
// so a corrupted policy can never silently enable a feature.
function storedSettingsStatus({
  env, field, validate, ValidationError, defaultValue, invalidValue,
  warningMap, warning, warningText, onInvalid,
}) {
  try {
    const stored = readSettingsStrict(env)[field]
    const valid = validate(stored === undefined ? defaultValue : stored)
    warningMap.delete(settingsPath(env))
    return { ...valid, invalid: false }
  } catch (error) {
    const invalid = error instanceof ValidationError || error?.code === 'ERR_SETTINGS_INVALID'
    if (!invalid) throw error
    if (onInvalid) onInvalid(warning)
    else if (warningMap.get(settingsPath(env)) !== warning) {
      warningMap.set(settingsPath(env), warning)
      console.warn(warning)
    }
    return { ...invalidValue, invalid: true, warning: warningText }
  }
}

function compactionSettingsStatus(env = process.env, { onInvalid } = {}) {
  return storedSettingsStatus({
    env,
    field: 'compaction',
    validate: validateCompactionSettings,
    ValidationError: CompactionSettingsValidationError,
    defaultValue: DEFAULT_COMPACTION_SETTINGS,
    invalidValue: { ...DEFAULT_COMPACTION_SETTINGS, auto: false },
    warningMap: lastCompactionWarnings,
    warning: 'dsh-linux: invalid compaction settings, using defaults',
    warningText: 'Invalid stored compaction settings; automatic compaction is disabled until you save a valid policy.',
    onInvalid,
  })
}

function compactionSettings(env = process.env, options = {}) {
  // Callers that need to surface invalid policy should use compactionSettingsStatus().
  const status = compactionSettingsStatus(env, options)
  return { auto: status.auto, thresholdRatio: status.thresholdRatio, headroomTokens: status.headroomTokens, retainRatio: status.retainRatio }
}

function writeCompactionSettings(value, env = process.env) {
  const candidate = validateCompactionSettings(value)
  writeSettings({ compaction: candidate }, env)
  return candidate
}

function validatePromptSuggestionSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PromptSuggestionSettingsValidationError('prompt suggestion settings must be an object')
  }
  const keys = Object.keys(value)
  if (keys.length !== 1 || !Object.hasOwn(value, 'enabled')) {
    throw new PromptSuggestionSettingsValidationError('prompt suggestion settings must contain exactly enabled')
  }
  if (typeof value.enabled !== 'boolean') {
    throw new PromptSuggestionSettingsValidationError('prompt suggestion enabled must be a boolean')
  }
  return { enabled: value.enabled }
}

function promptSuggestionSettingsStatus(env = process.env, { onInvalid } = {}) {
  // Only invalid stored content fails closed; other filesystem errors propagate,
  // matching compactionSettingsStatus.
  return storedSettingsStatus({
    env,
    field: 'promptSuggestion',
    validate: validatePromptSuggestionSettings,
    ValidationError: PromptSuggestionSettingsValidationError,
    defaultValue: DEFAULT_PROMPT_SUGGESTION_SETTINGS,
    invalidValue: DEFAULT_PROMPT_SUGGESTION_SETTINGS,
    warningMap: lastPromptSuggestionWarnings,
    warning: 'dsh-linux: invalid prompt suggestion settings, keeping prompt suggestions off',
    warningText: 'Invalid stored prompt suggestion settings; prompt suggestions stay off until a valid value is saved.',
    onInvalid,
  })
}

function promptSuggestionSettings(env = process.env, options = {}) {
  const status = promptSuggestionSettingsStatus(env, options)
  return { enabled: status.enabled }
}

function writePromptSuggestionSettings(value, env = process.env) {
  const candidate = validatePromptSuggestionSettings(value)
  writeSettings({ promptSuggestion: candidate }, env)
  return candidate
}

function validateModelFavoritesSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ModelFavoritesSettingsValidationError('model favorites settings must be an object')
  }
  const keys = Object.keys(value)
  if (keys.length !== 1 || !Object.hasOwn(value, 'favorites')) {
    throw new ModelFavoritesSettingsValidationError('model favorites settings must contain exactly favorites')
  }
  if (!Array.isArray(value.favorites)) {
    throw new ModelFavoritesSettingsValidationError('model favorites must be an array')
  }
  if (value.favorites.length > MODEL_FAVORITE_LIMIT) {
    throw new ModelFavoritesSettingsValidationError(`model favorites must contain at most ${MODEL_FAVORITE_LIMIT} entries`)
  }
  const seen = new Set()
  const favorites = []
  for (const entry of value.favorites) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ModelFavoritesSettingsValidationError('model favorites entries must be objects')
    }
    const entryKeys = Object.keys(entry)
    if (entryKeys.length !== 2 || !Object.hasOwn(entry, 'provider') || !Object.hasOwn(entry, 'model')) {
      throw new ModelFavoritesSettingsValidationError('model favorites entries must contain exactly provider and model')
    }
    for (const field of ['provider', 'model']) {
      const text = entry[field]
      if (typeof text !== 'string' || text.length === 0 || text.length > MODEL_FAVORITE_FIELD_LIMIT) {
        throw new ModelFavoritesSettingsValidationError(`model favorite ${field} must be a non-empty string no longer than ${MODEL_FAVORITE_FIELD_LIMIT} characters`)
      }
    }
    const key = `${entry.provider}\0${entry.model}`
    if (seen.has(key)) {
      throw new ModelFavoritesSettingsValidationError('model favorites must not contain duplicates')
    }
    seen.add(key)
    favorites.push({ provider: entry.provider, model: entry.model })
  }
  return { favorites }
}

function modelFavoritesSettingsStatus(env = process.env, { onInvalid } = {}) {
  return storedSettingsStatus({
    env,
    field: 'modelFavorites',
    validate: validateModelFavoritesSettings,
    ValidationError: ModelFavoritesSettingsValidationError,
    defaultValue: DEFAULT_MODEL_FAVORITES_SETTINGS,
    invalidValue: DEFAULT_MODEL_FAVORITES_SETTINGS,
    warningMap: lastModelFavoritesWarnings,
    warning: 'dsh-linux: invalid model favorites settings, ignoring favorites',
    warningText: 'Invalid stored model favorites; favorites stay empty until a valid list is saved.',
    onInvalid,
  })
}

function writeModelFavoritesSettings(value, env = process.env) {
  const candidate = validateModelFavoritesSettings(value)
  writeSettings({ modelFavorites: candidate }, env)
  return candidate
}

// ssh host names as ~/.ssh/config knows them; never an option.
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/
const isHostName = (name) => typeof name === 'string' && HOST.test(name)

/** The On-call mode's settings when `oncall` is an object (the mode is on), else undefined. */
function oncallSettings(env = process.env) {
  const value = readSettings(env).oncall
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const result = { hosts: Array.isArray(value.hosts) ? value.hosts.filter(isHostName) : [] }
  const workspace = oncallWorkspace(value.workspace, env)
  if (workspace) result.workspace = workspace
  return result
}

// The launcher's folder: an absolute path, with a leading ~/ taken from HOME.
function oncallWorkspace(value, env) {
  if (typeof value !== 'string') return undefined
  const home = env.HOME || homedir()
  const path = value === '~' ? home : value.startsWith('~/') ? join(home, value.slice(2)) : value
  return isAbsolute(path) ? path : undefined
}

const NOCA_SANDBOX = /^[a-z0-9](?:[a-z0-9-]{0,17}[a-z0-9])?$/

function nocaCommand(value, env) {
  if (value === undefined) return 'noca'
  if (typeof value !== 'string') return undefined
  const raw = value.trim()
  if (!raw || raw.includes('\0')) return undefined
  const home = env.HOME || homedir()
  let expanded = raw
  if (raw === '~') expanded = home
  else if (raw.startsWith('~/')) expanded = join(home, raw.slice(2))
  // Bare names resolve via PATH; every other path must be absolute.
  if (!expanded.includes('/') && !expanded.includes('\\')) return expanded
  return isAbsolute(expanded) ? expanded : undefined
}

/**
 * The optional NVIDIA NOCA adapter's settings when `noca` names a linked Lite
 * sandbox. Absent, `enabled: false`, or an invalid sandbox leaves it off.
 */
function nocaSettings(env = process.env) {
  const value = readSettings(env).noca
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (value.enabled === false) return undefined
  const sandbox = typeof value.sandbox === 'string' ? value.sandbox.trim() : ''
  const command = nocaCommand(value.command, env)
  if (!NOCA_SANDBOX.test(sandbox) || !command) return undefined
  return { sandbox, command }
}

function nocaConfig(env = process.env) {
  return nocaSettings(env) ?? { sandbox: '', command: 'noca' }
}

// Grafana's address as the connector uses it: https, or http on this machine;
// no credentials, query or fragment.
function grafanaUrl(value) {
  if (typeof value !== 'string') return undefined
  let url
  try { url = new URL(value.trim()) } catch { return undefined }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return undefined
  if (url.username || url.password || url.search || url.hash) return undefined
  return url.href.replace(/\/+$/, '')
}

// Optional agent-driven browser: upstream experimental browser-use providers,
// off unless settings.json browserUse is true or an object (enabled !== false).
// Object fields: headless (default true) and executablePath. Launch mode always
// starts an isolated Chromium, never the user's logged-in browser profile.
function browserUseEnabled(env = process.env) {
  let value
  try { value = readSettings(env).browserUse } catch { return false }
  if (value === true) return true
  return !!value && typeof value === 'object' && !Array.isArray(value) && value.enabled !== false
}

function browserUseConfig(env = process.env) {
  let value
  try { value = readSettings(env).browserUse } catch { value = undefined }
  const object = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const config = { mode: 'launch', headless: object.headless !== false }
  if (typeof object.executablePath === 'string' && object.executablePath.trim() !== '') {
    const executable = object.executablePath.trim()
    if (isAbsolute(executable)) {
      try {
        if (statSync(executable).isFile()) {
          accessSync(executable, fsConstants.X_OK)
          config.executablePath = executable
        }
      } catch {}
    }
  }
  return config
}

// The optional SSH agent used only by the fixed GitHub handoff operations.
// No executable, credential or arbitrary environment can be configured here.
function githubHandoffConfig(env = process.env) {
  const github = readSettings(env).github
  const value = github && typeof github === 'object' && !Array.isArray(github) ? github.sshAuthSock : ''
  return { sshAuthSock: typeof value === 'string' && isAbsolute(value) && !value.includes('\0') ? value : '' }
}

module.exports = { grafanaUrl, isHostName, oncallSettings, nocaSettings, nocaConfig, PROVIDERS, DEFAULT_MODEL, detectProvider, settingsPath, readSettings, writeSettings, DEFAULT_TYPE_TO_FOCUS_SETTINGS, typeToFocusSettings, writeTypeToFocusSettings, ollamaRoute, llmProviders, defaultModel, DEFAULT_COMPACTION_SETTINGS, compactionSettings, compactionSettingsStatus, validateCompactionSettings, writeCompactionSettings, CompactionSettingsValidationError, DEFAULT_PROMPT_SUGGESTION_SETTINGS, promptSuggestionSettings, promptSuggestionSettingsStatus, validatePromptSuggestionSettings, writePromptSuggestionSettings, PromptSuggestionSettingsValidationError, DEFAULT_MODEL_FAVORITES_SETTINGS, MODEL_FAVORITE_LIMIT, modelFavoritesSettingsStatus, validateModelFavoritesSettings, writeModelFavoritesSettings, ModelFavoritesSettingsValidationError, browserUseEnabled, browserUseConfig, githubHandoffConfig, acquireSettingsLock }
