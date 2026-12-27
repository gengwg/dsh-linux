import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { WORKTREE_BASE_EDITS, patchWorktreeBase } from '../../scripts/patch-worktree-base.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PACKAGE = 'node_modules/@deepseek-ai/dsh-experimental-worktree'
const files = Object.keys(WORKTREE_BASE_EDITS)

function restorePristine(runtime) {
  for (const [relative, edits] of Object.entries(WORKTREE_BASE_EDITS)) {
    const path = join(runtime, PACKAGE, relative)
    let text = readFileSync(path, 'utf8')
    for (const edit of edits) {
      if (text.includes(edit.after)) text = text.replace(edit.after, edit.before)
      else assert.ok(text.includes(edit.before), `${relative}: missing pristine ${edit.name} anchor`)
    }
    writeFileSync(path, text)
  }
}

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.worktree-base-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  cpSync(join(repo, 'runtime', PACKAGE), join(runtime, PACKAGE), { recursive: true })
  restorePristine(runtime)
  return runtime
}

function snapshot(runtime) {
  return Object.fromEntries(files.map((file) => [file, readFileSync(join(runtime, PACKAGE, file), 'utf8')]))
}

test('patched worktree service rewrites HEAD and the checked-out branch to the configured base', async (t) => {
  const runtime = stage(t)
  patchWorktreeBase(runtime)
  const source = readFileSync(join(runtime, PACKAGE, 'src/index.ts'), 'utf8')
  const bundle = readFileSync(join(runtime, PACKAGE, 'lib/index.js'), 'utf8')
  assert.match(source, /export function defaultWorktreeBase/)
  assert.match(source, /from = await this\.applyDefaultWorktreeBase\(session, from, control\)\n\s+this\.changeable\(session\)/)
  assert.match(bundle, /WorktreeService as default, defaultWorktreeBase/)
  assert.match(bundle, /from = await this\.applyDefaultWorktreeBase\(session, from, control\);\n\s+this\.changeable\(session\);/)
  assert.match(bundle, /default base lookup failed; keeping the requested base/)

  const { defaultWorktreeBase, WorktreeService } = await import(pathToFileURL(join(runtime, PACKAGE, 'lib/index.js')).href)
  assert.equal(defaultWorktreeBase(null, 'feature', 'refs/heads/main'), 'refs/heads/main')
  assert.equal(defaultWorktreeBase('refs/heads/feature', 'feature', 'refs/heads/main'), 'refs/heads/main')
  assert.equal(defaultWorktreeBase(null, null, 'refs/heads/main'), 'refs/heads/main')
  assert.equal(defaultWorktreeBase('refs/heads/release', 'feature', 'refs/heads/main'), 'refs/heads/release')
  assert.equal(defaultWorktreeBase('refs/remotes/origin/dev', 'feature', 'refs/heads/main'), 'refs/remotes/origin/dev')
  assert.equal(defaultWorktreeBase('refs/heads/feature', 'feature', null), 'refs/heads/feature')
  assert.equal(defaultWorktreeBase('refs/heads/feature', 'feature', 'refs/heads/feature'), 'refs/heads/feature')

  const service = Object.create(WorktreeService.prototype)
  const signal = new AbortController().signal
  let inspections = 0
  let inspected = null
  const warnings = []
  let tree = { root: '/repo', branch: 'feature' }
  let failure = null
  service.ctx = {
    get: (key) => key === 'dshLinuxWorktreeBase' ? { refFor: async () => 'refs/heads/main' } : undefined,
    logger: { warn: (message) => warnings.push(message) },
  }
  service.checkoutOf = async (...args) => {
    inspections += 1
    inspected = args
    if (failure !== null) throw failure
    return tree
  }
  const session = { id: 'session-1' }
  assert.equal(await service.applyDefaultWorktreeBase(session, 'refs/heads/feature', signal), 'refs/heads/main')
  assert.equal(inspections, 1)
  assert.deepEqual(inspected, [session, signal])

  tree = { root: '/repo', branch: null }
  assert.equal(await service.applyDefaultWorktreeBase(session, null, signal), 'refs/heads/main')

  assert.equal(await service.applyDefaultWorktreeBase(session, 'refs/heads/release', signal), 'refs/heads/release')
  assert.equal(await service.applyDefaultWorktreeBase(session, 'refs/remotes/origin/dev', signal), 'refs/remotes/origin/dev')

  inspections = 0
  service.ctx = { get: () => undefined }
  assert.equal(await service.applyDefaultWorktreeBase(session, 'refs/heads/feature', signal), 'refs/heads/feature')
  assert.equal(inspections, 0)

  service.ctx = { get: () => ({}) }
  assert.equal(await service.applyDefaultWorktreeBase(session, 'refs/heads/feature', signal), 'refs/heads/feature')
  assert.equal(inspections, 0)

  service.ctx = {
    get: () => ({ refFor: async () => null }),
    logger: { warn: (message) => warnings.push(message) },
  }
  failure = null
  assert.equal(await service.applyDefaultWorktreeBase(session, 'refs/heads/feature', signal), 'refs/heads/feature')

  failure = new Error('not a checkout')
  assert.equal(await service.applyDefaultWorktreeBase(session, 'refs/heads/feature', signal), 'refs/heads/feature')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /default base lookup failed; keeping the requested base: not a checkout/)

  const aborted = new AbortController()
  aborted.abort(new Error('aborted'))
  failure = aborted.signal.reason
  await assert.rejects(() => service.applyDefaultWorktreeBase(session, 'refs/heads/feature', aborted.signal), /aborted/)
  assert.equal(warnings.length, 1)
})

test('worktree base patch is idempotent', (t) => {
  const runtime = stage(t)
  patchWorktreeBase(runtime)
  const once = snapshot(runtime)
  patchWorktreeBase(runtime)
  assert.deepEqual(snapshot(runtime), once)
})

test('worktree base patch completes a partially applied runtime', (t) => {
  const runtime = stage(t)
  const [helper] = WORKTREE_BASE_EDITS['src/index.ts']
  const sourcePath = join(runtime, PACKAGE, 'src/index.ts')
  writeFileSync(sourcePath, readFileSync(sourcePath, 'utf8').replace(helper.before, helper.after))
  patchWorktreeBase(runtime)
  const once = snapshot(runtime)
  patchWorktreeBase(runtime)
  assert.deepEqual(snapshot(runtime), once)
})

test('worktree base patch allows unrelated upstream drift when anchors match', (t) => {
  const runtime = stage(t)
  const changed = join(runtime, PACKAGE, 'src/index.ts')
  writeFileSync(changed, `${readFileSync(changed, 'utf8')}\n// Upstream change outside the worktree request.\n`)
  patchWorktreeBase(runtime)
  assert.match(readFileSync(changed, 'utf8'), /applyDefaultWorktreeBase/)
})

test('worktree base patch rejects duplicated patched text', (t) => {
  const runtime = stage(t)
  const [edit] = WORKTREE_BASE_EDITS['src/index.ts']
  const changed = join(runtime, PACKAGE, 'src/index.ts')
  writeFileSync(changed, readFileSync(changed, 'utf8').replace(edit.before, `${edit.after}\n${edit.after}`))
  assert.throws(() => patchWorktreeBase(runtime), /replacement matched 2 times/)
})

test('worktree base patch rejects upstream drift without partial writes', (t) => {
  const runtime = stage(t)
  const changed = join(runtime, PACKAGE, 'src/index.ts')
  writeFileSync(changed, readFileSync(changed, 'utf8').replace('  private async checkoutOf(session: Session, signal: AbortSignal): Promise<SourceCheckout> {', '  private async changedCheckoutOf(session: Session, signal: AbortSignal): Promise<SourceCheckout> {'))
  const before = snapshot(runtime)
  assert.throws(() => patchWorktreeBase(runtime), /default worktree base method anchor not found/)
  const version = JSON.parse(readFileSync(join(runtime, PACKAGE, 'package.json'), 'utf8')).version
  assert.throws(() => patchWorktreeBase(runtime), new RegExp(version.replace(/\./g, '\\.')))
  assert.deepEqual(snapshot(runtime), before)
})

test('worktree base patch rejects mixed pristine and replacement blocks', (t) => {
  const runtime = stage(t)
  const [edit] = WORKTREE_BASE_EDITS['src/index.ts']
  const changed = join(runtime, PACKAGE, 'src/index.ts')
  writeFileSync(changed, readFileSync(changed, 'utf8').replace(edit.before, `${edit.before}\n${edit.after}`))
  assert.throws(() => patchWorktreeBase(runtime), /mixed pristine and replacement blocks/)
})

test('worktree base patch rolls back earlier writes when a later write fails', (t) => {
  const runtime = stage(t)
  const before = snapshot(runtime)
  let failed = false
  assert.throws(() => patchWorktreeBase(runtime, (path, text) => {
    if (path.endsWith('lib/index.js') && !failed) {
      failed = true
      throw new Error('simulated later write failure')
    }
    writeFileSync(path, text)
  }), /simulated later write failure/)
  assert.deepEqual(snapshot(runtime), before)
})

test('worktree base patch restores a file whose write fails mid-write', (t) => {
  const runtime = stage(t)
  const before = snapshot(runtime)
  let failed = false
  assert.throws(() => patchWorktreeBase(runtime, (path, text) => {
    if (path.endsWith('src/index.ts')) {
      writeFileSync(path, text)
      if (!failed) {
        failed = true
        throw new Error('simulated mid-write failure')
      }
      return
    }
    writeFileSync(path, text)
  }), /simulated mid-write failure/)
  assert.deepEqual(snapshot(runtime), before)
})

test('worktree base patch preserves the original error when rollback also fails', (t) => {
  const runtime = stage(t)
  const originalSource = readFileSync(join(runtime, PACKAGE, 'src/index.ts'), 'utf8')
  let thrown
  try {
    patchWorktreeBase(runtime, (path, text) => {
      if (path.endsWith('lib/index.js')) throw new Error('simulated later write failure')
      if (path.endsWith('src/index.ts') && text === originalSource) throw new Error('simulated rollback failure')
      writeFileSync(path, text)
    })
  } catch (error) { thrown = error }
  assert.ok(thrown instanceof AggregateError)
  assert.match(thrown.message, /src\/index\.ts/)
  assert.match(thrown.message, /dev-install\.sh/)
  assert.match(thrown.message, /reinstall the pinned upstream package/)
  assert.deepEqual(thrown.errors.map((error) => error.message), ['simulated later write failure', 'simulated rollback failure', 'simulated later write failure'])
})
