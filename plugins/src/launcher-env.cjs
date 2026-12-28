// What the DSH Linux launcher tells its host through the environment: which
// key store to use and where the helper programs are. The official desktop app
// knows nothing of these, so there this module finds them the same way. The
// official app's host is the only one that runs on Electron; everywhere else
// (our app, headless, dsh web) nothing changes.
'use strict'
const { spawnSync } = require('node:child_process')
const { accessSync, constants, statSync } = require('node:fs')
const { homedir } = require('node:os')
const { isAbsolute, join } = require('node:path')
const { readSettings } = require('./settings.cjs')

/** The absolute path of a program, or ''. ~/.local/bin comes first: a desktop launch's PATH lacks it. */
function find(name, env) {
  const dirs = [join(env.HOME || homedir(), '.local/bin'), ...(env.PATH ?? '').split(':')].filter(isAbsolute)
  return dirs.map((dir) => join(dir, name)).find((path) => {
    try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false }
  }) ?? ''
}

// The launcher's own probe (shell/src/setup.js): the search finds nothing, and
// succeeds only when a Secret Service answers. Waiting is fine, as it is there:
// the host cannot load credentials before it knows which store to use.
const keyringAnswers = (env) => spawnSync('secret-tool', ['search', 'app', 'dsh-linux-probe'], { env, timeout: 5000, stdio: 'ignore' }).status === 0

/** Fill in what no launcher set. An empty value was set, and means off. */
function adoptLauncherEnv(env = process.env, { electron = process.versions.electron, hasKeyring = keyringAnswers } = {}) {
  if (!electron) return env
  const settings = readSettings(env)
  const found = {
    DSH_LINUX_CREDENTIALS: () => (hasKeyring(env) ? 'keyring' : 'file'),
    DSH_LINUX_ENGRAM: () => find('engram', env),
    DSH_LINUX_MCP_GRAFANA: () => find('mcp-grafana', env),
    DSH_LINUX_CURSOR_AGENT: () => (settings.cursorDelegation === true ? find('cursor-agent', env) : ''),
    DSH_LINUX_CLAUDE_CHROME: () => (settings.claudeChrome === true ? find('claude', env) : ''),
  }
  for (const [name, value] of Object.entries(found)) env[name] ??= value()
  return env
}

// Done once, on load: the bundle's `!!js` rows need the answer before any plugin
// runs, and the official app has no entry point of ours to call this from.
module.exports = { adoptLauncherEnv, env: adoptLauncherEnv() }
