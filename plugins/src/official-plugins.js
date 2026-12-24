// dsh's Claude Code and Codex subagent plugins are not part of the dsh install
// and accept only the release they were published with. After an upgrade dsh
// skips the installed copy with one log line, and its Plugins page cannot
// update it. Move each to the running release, then let the client name every
// enabled plugin that did not load.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { runProfilePnpm } from '@deepseek-ai/dsh-plugin-manager/operations'
import { json } from './agent-session-import/protocol.js'

export const name = 'dsh-linux-official-plugins'
export const inject = ['pluginManager', 'profileContext', 'connection']
export const SKIPPED_PLUGINS_PATH = '/api/dsh-linux-skipped-plugins'

// installTarget marks a member of the running release. A link:, file: or Git
// copy is one the user chose, so only a plain registry version is replaced. Any
// load error counts: quitting during an install can leave the files missing.
const outdated = ({ name, enabled, installed, installTarget, error, source = '' }) =>
  enabled && installed && installTarget !== undefined && error !== undefined
  && source.startsWith(`${name}@`) && !/[:/]/.test(source.slice(name.length + 1))

const PNPM_FLAGS = [
  '--save-exact',
  // pnpm's own retries take minutes without a network, and the next start tries again anyway.
  '--config.fetch-retries=1', '--config.fetch-retry-mintimeout=1000',
  // Build scripts nobody approved stay unrun; one elsewhere in the profile must not fail this install.
  '--config.strict-dep-builds=false',
]

/**
 * Install one exact version in the profile, or leave its package files as they were.
 * `wanted` is asked once the profile is locked, because the wait can outlast a change
 * on the Plugins page; returns false when it says no.
 */
export async function installExact({ profile, name, version, spec, signal, wanted = async () => true }) {
  const files = ['package.json', 'pnpm-lock.yaml'].map((file) => join(profile.dir, file))
  return await withFileLock(files[0], async () => {
    if (!await wanted()) return false
    const saved = files.map((path) => [path, existsSync(path) ? readFileSync(path, 'utf8') : undefined])
    try {
      const result = await runProfilePnpm({ ...profile, profile: profile.name }, ['add', spec, ...PNPM_FLAGS], {
        execution: 'service', signal, outputBytes: 16_384, idleTimeoutMs: 120_000,
        activateNewBundles: false, expected: { name, version },
      })
      if (result.exitCode !== 0 || result.timedOut) throw new Error(`pnpm failed, see ${result.logPath}`)
      return true
    } catch (error) {
      // dsh undoes an install it refuses, but not one that pnpm gives up on.
      for (const [path, text] of saved) {
        if (text === undefined) rmSync(path, { force: true })
        else await writeFileAtomic(path, text, { mode: 0o600 })
      }
      throw error
    }
  }, { waitMs: 120_000, signal })
}

/** Update outdated official plugins; returns the names that failed and those that load at the next start. */
export async function alignOfficialPlugins({ manager, profile, install = installExact, signal, log = console.error }) {
  const failed = new Set()
  const restart = new Set()
  // Read again at each step: the user can change a plugin on the Plugins page meanwhile.
  const current = async (name) => (await manager.listBundles({ names: [name] }))[0]
  for (const { name, version: from, installTarget: { spec, version } } of (await manager.listBundles()).filter(outdated)) {
    const wanted = async () => { const bundle = await current(name); return bundle !== undefined && outdated(bundle) }
    try {
      if (!await install({ profile, name, version, spec, signal, wanted })) continue
      if (!(await current(name))?.enabled) continue
      signal?.throwIfAborted()
      const { application, error } = await manager.setBundleEnabled(name, true)
      if (application === 'restart-required') restart.add(name)
      else if (application !== 'applied') throw new Error(`installed, but it did not start: ${error?.diagnostic ?? error?.code ?? application}`)
      log(`dsh-linux: updated ${name} from ${from ?? 'a missing copy'} to ${version} (${application})`)
    } catch (error) {
      if (signal?.aborted) break
      failed.add(name)
      log(`dsh-linux: could not update ${name} to ${version}: ${error.message}`)
    }
  }
  return { failed, restart }
}

const shown = ({ name, meta }) => ({ name, ...meta?.title === undefined ? {} : { title: meta.title } })

export function apply(ctx) {
  const manager = ctx.pluginManager
  const stop = new AbortController()
  const settled = alignOfficialPlugins({ manager, profile: ctx.profileContext, signal: stop.signal })
    .catch((error) => {
      console.error('dsh-linux: could not check official plugins', error)
      return { failed: new Set(), restart: new Set() }
    })
  const dispose = ctx.effect(() => ctx.connection.fetch.register({
    path: SKIPPED_PLUGINS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405)
      const { failed, restart } = await settled
      const enabled = (await manager.listBundles()).filter((bundle) => bundle.enabled)
      const skipped = enabled.filter(({ name, error }) => error !== undefined || failed.has(name))
      return json({ skipped: skipped.map(shown), restart: enabled.filter(({ name }) => restart.has(name)).map(shown) })
    },
  }), 'dsh-linux skipped plugins route')
  // Do not wait for `settled` here: a live reload that disposes this row would
  // wait for the enable step, which waits for that reload.
  return () => { stop.abort(); return dispose?.() }
}
