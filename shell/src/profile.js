// The dsh profile this app boots: upstream's base and web app bundles plus ours.
// It lives beside any profiles the user already has in $DSH_HOME, and only its
// bundle list is ours to keep current; ensureProfile never rewrites the user's
// patch layer (model-migration.js only removes a legacy settings.yaml pin).
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const PROFILE = 'linux'
export const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
// On by default but yours to turn off: each is added to the profile once, and
// the profile records that, so dropping it on the Plugins page sticks.
export const DEFAULT_BUNDLES = [
  '@deepseek-ai/dsh-experimental-forge-bundle',
  '@deepseek-ai/dsh-experimental-plugin-market-bundle',
  '@deepseek-ai/dsh-experimental-session-titles-bundle',
  '@deepseek-ai/dsh-experimental-session-search',
]
// Existing profiles receive only established defaults; newer optional features
// are opt-in there so an earlier disable is never mistaken for a first offer.
export const UPGRADE_BUNDLES = ['@deepseek-ai/dsh-experimental-forge-bundle', '@deepseek-ai/dsh-experimental-plugin-market-bundle']

export function dshHome(env = process.env) {
  return env.DSH_HOME || join(env.HOME || homedir(), '.dsh')
}

/** Create the profile, or repair its bundle list; returns what it did. */
export function ensureProfile(env = process.env) {
  const dir = join(dshHome(env), 'profiles', PROFILE)
  const pkgPath = join(dir, 'package.json')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let action = 'unchanged'
  let pkg
  if (existsSync(pkgPath)) {
    try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) } catch { pkg = undefined }
  }
  if (!pkg) {
    pkg = { name: `dsh-profile-${PROFILE}`, private: true, dependencies: {} }
    action = 'created'
  }
  const bundles = pkg.dsh?.profile?.bundles
  // Keep bundles the user added after ours; put the required ones first, in order.
  const extra = Array.isArray(bundles) ? bundles.filter((b) => !BUNDLES.includes(b)) : []
  const offered = Array.isArray(pkg.dshLinux?.offeredBundles) ? pkg.dshLinux.offeredBundles : []
  const added = (action === 'created' ? DEFAULT_BUNDLES : UPGRADE_BUNDLES).filter((b) => !offered.includes(b) && !extra.includes(b))
  const wanted = [...BUNDLES, ...extra, ...added]
  const nowOffered = [...new Set([...offered, ...DEFAULT_BUNDLES])]
  if (JSON.stringify(bundles) !== JSON.stringify(wanted) || nowOffered.length !== offered.length) {
    pkg.dsh = { ...pkg.dsh, profile: { ...pkg.dsh?.profile, bundles: wanted } }
    pkg.dshLinux = { ...pkg.dshLinux, offeredBundles: nowOffered }
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
    if (action === 'unchanged') action = 'repaired'
  }
  seed(join(dir, 'cordis.yml'), '[]\n')
  seed(join(dir, 'cordis.patch.yml'), '# Your patch layer for the DSH for Linux profile, applied after every bundle.\n[]\n')
  return { dir, action }
}

// A symlink whose target is missing means the user keeps this file elsewhere (a
// dotfiles checkout): say so rather than writing a default through the link.
function seed(path, content) {
  if (existsSync(path)) return
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`${path} is a symlink to ${readlinkSync(path)}, which does not exist`)
  }
  writeFileSync(path, content)
}
