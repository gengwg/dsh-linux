// The DSH Linux settings file ($XDG_CONFIG_HOME/dsh-linux/settings.json) and
// the provider knowledge shared by the shell's first run and the bundle: which
// provider a pasted key belongs to, the route it needs, and the model to start
// on. The bundle reads it through `!!js` so one pasted key is enough to chat.
'use strict'
// CommonJS on purpose: the bundle's !!js expressions require() it while the
// context plugin imports it, and Node refuses require() of an ES module that
// is still loading (ERR_REQUIRE_ESM_RACE_CONDITION).
const { readFileSync, writeFileSync, mkdirSync, renameSync } = require('node:fs')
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
  // A hand-edited file holding null, a list or a number must not break the profile's !!js rows.
  let value
  try { value = JSON.parse(readFileSync(settingsPath(env), 'utf8')) } catch { return {} }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function writeSettings(change, env = process.env) {
  const path = settingsPath(env)
  const next = { ...readSettings(env), ...change }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
  return next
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

module.exports = { grafanaUrl, isHostName, oncallSettings, PROVIDERS, DEFAULT_MODEL, detectProvider, settingsPath, readSettings, writeSettings, ollamaRoute, llmProviders, defaultModel }
