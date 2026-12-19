// The DSH Linux settings file ($XDG_CONFIG_HOME/dsh-linux/settings.json) and
// the provider knowledge shared by the shell's first run and the bundle: which
// provider a pasted key belongs to, the route it needs, and the model to start
// on. The bundle reads it through `!!js` so one pasted key is enough to chat.
'use strict'
// CommonJS on purpose: the bundle's !!js expressions require() it while the
// context plugin imports it, and Node refuses require() of an ES module that
// is still loading (ERR_REQUIRE_ESM_RACE_CONDITION).
const { closeSync, existsSync, fsyncSync, openSync, readFileSync, readdirSync, writeFileSync, mkdirSync, renameSync, rmdirSync, statSync, unlinkSync } = require('node:fs')
const { randomUUID } = require('node:crypto')
const { homedir } = require('node:os')
const { dirname, isAbsolute, join } = require('node:path')

// Ordered: the first matching prefix wins, so sk-or- and sk-ant- are checked
// before DeepSeek's plain sk-.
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
  return PROVIDERS.find((p) => k.startsWith(p.prefix))
}

function settingsPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config')
  return join(base, 'dsh-linux', 'settings.json')
}

function readSettings(env = process.env) {
  try { return readSettingsStrict(env) } catch (error) {
    if (error?.code === 'ERR_SETTINGS_INVALID' || error?.code === 'ENOENT') return {}
    console.warn('dsh-linux: unable to read settings.json')
    return {}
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

function acquireSettingsLock(path) {
  const lockPath = `${path}.lock`
  const ownerPath = join(lockPath, 'owner')
  for (let attempt = 0; attempt < SETTINGS_LOCK_ATTEMPTS; attempt++) {
    try {
      mkdirSync(lockPath, { mode: 0o700 })
      const token = `${process.pid}:${randomUUID()}`
      try { writeFileSync(ownerPath, token, { mode: 0o600 }) }
      catch (error) { try { unlinkSync(ownerPath) } catch {} try { rmdirSync(lockPath) } catch {} throw error }
      return () => {
        try {
          if (readFileSync(ownerPath, 'utf8') === token) {
            unlinkSync(ownerPath)
            rmdirSync(lockPath)
          }
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      try {
        if (reclaimStaleLock(lockPath)) continue
      } catch (statError) {
        if (statError?.code === 'ENOENT') continue
        throw statError
      }
      Atomics.wait(SETTINGS_LOCK_WAIT_ARRAY, 0, 0, SETTINGS_LOCK_WAIT_MS)
    }
  }
  throw new Error('another process is updating dsh-linux settings.json')
}

function processAlive(pid) {
  try { process.kill(pid, 0); return true } catch { return false }
}

function reclaimStaleLock(lockPath) {
  if (Date.now() - statSync(lockPath).mtimeMs <= SETTINGS_LOCK_STALE_MS) return false
  let owner
  try { owner = readFileSync(join(lockPath, 'owner'), 'utf8') } catch { return false }
  const ownerPid = Number(owner.split(':')[0])
  if (!Number.isInteger(ownerPid) || processAlive(ownerPid)) return false
  const claimed = `${lockPath}.${process.pid}.${randomUUID()}.stale`
  renameSync(lockPath, claimed)
  let movedOwner
  try { movedOwner = readFileSync(join(claimed, 'owner'), 'utf8') }
  catch (error) {
    if (error?.code === 'ENOENT') {
      if (!existsSync(lockPath)) renameSync(claimed, lockPath)
      return false
    }
    throw error
  }
  if (movedOwner !== owner) {
    // Restore only when no newer lock exists; never delete the other owner.
    if (!existsSync(lockPath)) renameSync(claimed, lockPath)
    return false
  }
  unlinkSync(join(claimed, 'owner'))
  rmdirSync(claimed)
  return true
}

function backupCorruptSettings(path) {
  const backup = `${path}.corrupt-${Date.now()}-${randomUUID()}`
  const tmp = `${backup}.tmp`
  const fd = openSync(tmp, 'w', 0o600)
  try {
    writeFileSync(fd, readFileSync(path))
    fsyncSync(fd)
  } finally { closeSync(fd) }
  renameSync(tmp, backup)
  const directory = openSync(dirname(path), 'r')
  try { fsyncSync(directory) } finally { closeSync(directory) }
  const MAX_CORRUPT_BACKUPS = 3 // Keep three recovery copies, then discard older ones.
  const backups = readdirSync(dirname(path))
    .filter((file) => file.startsWith('settings.json.corrupt-'))
    .flatMap((file) => {
      try { return [{ file, mtime: statSync(join(dirname(path), file)).mtimeMs }] } catch { return [] }
    })
    .sort((a, b) => a.mtime - b.mtime)
  for (const { file } of backups.slice(0, Math.max(0, backups.length - MAX_CORRUPT_BACKUPS))) {
    try { unlinkSync(join(dirname(path), file)) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  }
  // This shared module has no Cordis logger; the shell and Host both use console.warn.
  console.warn(`dsh-linux: moved unreadable settings.json to ${backup}`)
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
    const tmp = `${path}.${process.pid}.tmp`
    const fd = openSync(tmp, 'w', 0o600)
    try {
      writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(tmp, path)
    const directory = openSync(dirname(path), 'r')
    try { fsyncSync(directory) } finally { closeSync(directory) }
    return next
  } finally { release() }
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
const COMPACTION_FIELDS = ['auto', 'thresholdRatio', 'headroomTokens', 'retainRatio']
const MAX_HEADROOM_TOKENS = 1_000_000
class CompactionSettingsValidationError extends TypeError {}
const SETTINGS_LOCK_ATTEMPTS = 10
const SETTINGS_LOCK_WAIT_MS = 1
// Critical sections are milliseconds. Only a crashed writer's lock is abandoned.
const SETTINGS_LOCK_STALE_MS = 30_000
let lastCompactionWarning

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

function compactionSettingsStatus(env = process.env, { onInvalid } = {}) {
  try {
    const stored = readSettingsStrict(env).compaction
    if (stored !== undefined && (stored === null || typeof stored !== 'object' || Array.isArray(stored))) {
      return { ...DEFAULT_COMPACTION_SETTINGS, auto: false, invalid: true, warning: 'Invalid stored compaction settings; automatic compaction is disabled until you save a valid policy.' }
    }
    return { ...validateCompactionSettings(stored ?? DEFAULT_COMPACTION_SETTINGS), invalid: false }
  }
  catch (error) {
    const message = 'dsh-linux: invalid compaction settings, using defaults'
    if (onInvalid) onInvalid(message)
    else if (lastCompactionWarning !== message) {
      lastCompactionWarning = message
      console.warn(message)
    }
    return { ...DEFAULT_COMPACTION_SETTINGS, auto: false, invalid: true, warning: 'Invalid stored compaction settings; automatic compaction is disabled until you save a valid policy.' }
  }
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

module.exports = { grafanaUrl, isHostName, oncallSettings, PROVIDERS, DEFAULT_MODEL, detectProvider, settingsPath, readSettings, writeSettings, ollamaRoute, llmProviders, defaultModel, DEFAULT_COMPACTION_SETTINGS, compactionSettings, compactionSettingsStatus, validateCompactionSettings, writeCompactionSettings, CompactionSettingsValidationError }
