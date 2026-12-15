// Claude in Chrome discovery and Host opt-in. Claude owns its configuration
// and credentials; this module only locates the `claude` executable on PATH
// and never reads them.
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { userPath } from './host.js'

export function findClaudeChrome(env = process.env) {
  const home = env.HOME || homedir()
  const dirs = [...new Set(userPath(env.PATH, home).split(':').filter(Boolean))]
  for (const dir of dirs) {
    // A relative PATH entry would resolve against the Host's cwd, not ours:
    // skip it so the command handed over is always absolute.
    if (!isAbsolute(dir)) continue
    const candidate = join(dir, 'claude')
    try {
      accessSync(candidate, constants.X_OK)
      if (statSync(candidate).isFile()) return candidate
    } catch {}
  }
  return undefined
}

export function claudeChromeHostEnv(env, enabled) {
  return { DSH_LINUX_CLAUDE_CHROME: enabled === true ? (findClaudeChrome(env) ?? '') : '' }
}
