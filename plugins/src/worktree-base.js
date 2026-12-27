// Per-repository default base branch for new worktrees, read from
// ~/.config/dsh-linux/settings.json (`worktreeBase`: repository path ->
// branch). The worktree service asks this one when a worktree request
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
const REF_CACHE_MS = 5000
const MAX_CACHE_ENTRIES = 256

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
  try { return realpathSync(absolute) } catch { return null }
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
 * @param onUnresolved - called with a settings key that is not an existing path.
 * @returns the full ref name, or null.
 */
export function worktreeBaseRef(settings, root, env = process.env, onUnresolved = undefined) {
  const configured = settings?.worktreeBase
  if (configured === null || typeof configured !== 'object' || Array.isArray(configured)) return null
  const target = canonicalPath(root, env)
  if (target === null) return null
  let matched = null
  for (const [key, value] of Object.entries(configured)) {
    if (typeof value !== 'string') continue
    const branch = value.trim()
    if (branch === '' || branch.startsWith('-') || /\s/u.test(branch)) continue
    const keyPath = canonicalPath(key, env)
    if (keyPath === null) {
      onUnresolved?.(key)
      continue
    }
    if (keyPath !== target) continue
    if (matched !== null) continue
    const ref = fullRef(branch)
    if (ref !== null) matched = ref
  }
  return matched
}

async function refExists(root, ref) {
  try {
    await execFileAsync('git', ['-C', root, 'show-ref', '--verify', '--quiet', ref], { timeout: 5000 })
    return true
  } catch {
    return false
  }
}

/**
 * Build the service the patched worktree service reads.
 * @param env - environment for settings lookup.
 * @param logger - logger for warnings, defaulting to the console.
 * @returns `{ refFor(root) }`, resolving to a configured existing base ref or null.
 */
export function createWorktreeBaseService(env = process.env, logger = console) {
  const warned = new Set()
  const checked = new Map()
  const warnOnce = (message) => {
    if (warned.has(message)) return
    warned.add(message)
    logger.warn(message)
  }
  const exists = async (root, ref) => {
    const key = `${root}\0${ref}`
    const now = Date.now()
    const cached = checked.get(key)
    if (cached !== undefined && now - cached.at < REF_CACHE_MS) return cached.exists
    const found = await refExists(root, ref)
    if (checked.size >= MAX_CACHE_ENTRIES) checked.delete(checked.keys().next().value)
    checked.set(key, { at: now, exists: found })
    return found
  }
  return {
    async refFor(root) {
      const ref = worktreeBaseRef(readSettings(env), root, env, (key) => {
        warnOnce(`dsh-linux: worktreeBase entry "${key}" is not an existing repository path; ignoring it`)
      })
      if (ref === null) return null
      if (await exists(root, ref)) return ref
      const warning = `dsh-linux: worktreeBase entry "${ref}" for ${root} does not exist; keeping the requested base`
      warnOnce(warning)
      return null
    },
  }
}

export function apply(ctx) {
  ctx.provide('dshLinuxWorktreeBase', createWorktreeBaseService(process.env, ctx.logger ?? console))
}
