// Per-repository default base branch for new worktrees, read from
// ~/.config/dsh-linux/settings.json (`worktreeBase`: repository path ->
// branch). The forge panel Host asks this service when a worktree request
// names HEAD or the checked-out branch; an explicit other base is left alone.
// Remove this plugin and scripts/patch-worktree-base.mjs when upstream dsh
// lets a repository store its default worktree base.
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import settings from './settings.cjs'

export const name = 'dsh-linux-worktree-base'

const { readSettings } = settings
const execFileAsync = promisify(execFile)
const LOCAL_REF_PREFIX = 'refs/heads/'
const REMOTE_REF_PREFIX = 'refs/remotes/'

function expandHome(value, env) {
  const home = env.HOME || homedir()
  if (value === '~') return home
  if (value.startsWith('~/')) return join(home, value.slice(2))
  return isAbsolute(value) ? value : resolve(home, value)
}

/** Absolute, symlink-resolved path for matching a repository root and a settings key. */
function canonicalPath(value, env) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  const absolute = resolve(expandHome(trimmed, env))
  try { return realpathSync(absolute) } catch { return absolute }
}

/** Full ref of a configured base: a local branch name, or a full local/remote-tracking ref. */
function fullRef(branch) {
  if (branch.startsWith(LOCAL_REF_PREFIX) || branch.startsWith(REMOTE_REF_PREFIX)) {
    const prefix = branch.startsWith(LOCAL_REF_PREFIX) ? LOCAL_REF_PREFIX : REMOTE_REF_PREFIX
    return branch.length > prefix.length ? branch : null
  }
  if (branch.startsWith('refs/')) return null
  return `${LOCAL_REF_PREFIX}${branch}`
}

/**
 * The configured base ref of `root`, or null when none matches.
 * @param settings - parsed settings.json.
 * @param root - repository root directory.
 * @param env - environment for HOME and relative paths.
 * @returns the full ref name, or null.
 */
export function worktreeBaseRef(settings, root, env = process.env) {
  const configured = settings?.worktreeBase
  if (configured === null || typeof configured !== 'object' || Array.isArray(configured)) return null
  const target = canonicalPath(root, env)
  if (target === null) return null
  for (const [key, value] of Object.entries(configured)) {
    if (typeof value !== 'string') continue
    const branch = value.trim()
    if (branch === '' || branch.startsWith('-') || /\s/u.test(branch)) continue
    if (canonicalPath(key, env) !== target) continue
    const ref = fullRef(branch)
    if (ref !== null) return ref
  }
  return null
}

async function localBranchExists(root, ref) {
  try {
    await execFileAsync('git', ['-C', root, 'show-ref', '--verify', '--quiet', ref], { timeout: 5000 })
    return true
  } catch {
    return false
  }
}

/**
 * Build the service the forge panel Host reads.
 * @param env - environment for settings lookup.
 * @param logger - logger for warnings, defaulting to the console.
 * @returns `{ refFor(root) }`, resolving to a configured existing base ref or null.
 */
export function createWorktreeBaseService(env = process.env, logger = console) {
  const warned = new Set()
  return {
    async refFor(root) {
      const ref = worktreeBaseRef(readSettings(env), root, env)
      if (ref === null || ref.startsWith(REMOTE_REF_PREFIX)) return ref
      if (await localBranchExists(root, ref)) return ref
      const warning = `dsh-linux: worktreeBase entry "${ref}" for ${root} is not a local branch; keeping the requested base`
      if (!warned.has(warning)) {
        warned.add(warning)
        logger.warn(warning)
      }
      return null
    },
  }
}

export function apply(ctx) {
  ctx.provide('dshLinuxWorktreeBase', createWorktreeBaseService(process.env, ctx.logger ?? console))
}
