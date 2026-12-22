// Credential locations kept out of the agent's reach. dsh's own sandbox fences
// writes only: commands and file tools can read anything in the home directory,
// and commands have the network. Two layers use this one list: the bundle hands
// sandbox-runner.sh to dsh's sandbox (`runnerCommand`), which masks these paths
// in every confined command, and the secret-paths guard refuses file tools on them.
'use strict'
// CommonJS for the same reason as settings.cjs: the bundle require()s it from !!js.
const { spawnSync } = require('node:child_process')
const { homedir } = require('node:os')
const { isAbsolute, join, normalize, sep } = require('node:path')
const { readSettings } = require('./settings.cjs')

// Relative to $HOME. ~/.kube stays readable so Debug can run kubectl; add it
// (or anything else) with settings.json `hiddenPaths`.
const DEFAULT_HIDDEN = [
  '.ssh', '.gnupg', '.local/share/keyrings', '.password-store',
  '.config/gh', '.config/glab-cli', '.config/gcx', '.config/hub', '.config/gcloud',
  '.aws', '.azure', '.docker/config.json', '.netrc', '.git-credentials', '.pypirc',
  '.cargo/credentials.toml', '.vault-token',
  '.npmrc', '.claude.json', '.claude/.credentials.json', '.codex/auth.json', '.local/share/opencode/auth.json',
  // MCP server tokens (headers, env) live in these tools' configs.
  '.config/opencode/opencode.json', '.config/opencode/opencode.jsonc', '.codex/config.toml',
  // Browser and mail profiles hold session cookies.
  '.mozilla', '.thunderbird', '.config/google-chrome', '.config/chromium', '.config/BraveSoftware',
]

const RUNNER = join(__dirname, 'sandbox-runner.sh')

/** Absolute paths to hide: the defaults, dsh's credential file, and the user's additions. */
function hiddenPaths(env = process.env, settings = readSettings(env)) {
  const home = normalize(env.HOME || homedir())
  const dshHome = env.DSH_HOME || join(home, '.dsh')
  const stateHome = env.XDG_STATE_HOME || join(home, '.local/state')
  const codexHome = typeof env.CODEX_HOME === 'string' && isAbsolute(env.CODEX_HOME.trim())
    ? normalize(env.CODEX_HOME.trim())
    : join(home, '.codex')
  const extra = (Array.isArray(settings.hiddenPaths) ? settings.hiddenPaths : [])
    .filter((p) => typeof p === 'string')
    .map((p) => normalize(p.startsWith('~/') ? join(home, p.slice(2)) : p).replace(/(.)\/+$/, '$1'))
    // Never the root or the home directory itself, or anything holding them: that would hide every workspace.
    .filter((p) => isAbsolute(p) && p !== sep && !(home === p || home.startsWith(p + sep)))
  return [...new Set([
    ...DEFAULT_HIDDEN.map((rel) => join(home, rel)),
    join(codexHome, 'config.toml'), join(codexHome, 'auth.json'),
    join(dshHome, '.credentials.yaml'), join(dshHome, '.env'), join(stateHome, 'dsh-linux/host'), ...extra,
  ])]
}

let usable
/** Whether bwrap can mask a path the way the runner does (cached per process). */
function bwrapUsable() {
  if (usable === undefined) {
    const probe = spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent',
      '--tmpfs', homedir(), '--ro-bind', '/dev/null', '/etc/hostname', '--', 'true'], { stdio: 'ignore', timeout: 5000 })
    usable = probe.status === 0
  }
  return usable
}

/**
 * Config for @deepseek-ai/dsh-sandbox-local. Always the runner, never dsh's
 * Landlock fallback (which cannot hide a path): where bwrap does not work,
 * commands fail with the reason instead of running with the keys readable.
 * The package depends on bubblewrap.
 */
function sandboxConfig(env = process.env) {
  return { runnerCommand: ['/bin/bash', RUNNER, ...hiddenPaths(env), '--masks-end'], runnerFailureSignatures: ['bwrap: ', 'sandbox-runner: '] }
}

module.exports = { DEFAULT_HIDDEN, hiddenPaths, bwrapUsable, sandboxConfig }
