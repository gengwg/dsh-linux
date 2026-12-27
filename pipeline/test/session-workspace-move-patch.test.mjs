import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { commitRuntimeUpdates, patchSessionWorkspaceMove } from '../../scripts/patch-session-workspace-move.mjs'
import { pristinePackage, stagePristine } from './support/pristine.mjs'
import { patchWorkspaceActivityOrder } from '../../scripts/patch-workspace-activity-order.mjs'

const repo = resolve(import.meta.dirname, '../..')
const CONTROLLER_PACKAGE = 'node_modules/@deepseek-ai/dsh-api-workspace-controller'
const UI_PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
let importSeq = 0

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.session-workspace-move-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  stagePristine(runtime, 'dsh-api-workspace-controller')
  stagePristine(runtime, 'dsh-client-ui-workspace')
  return runtime
}

function patched(t) {
  const runtime = stage(t)
  patchWorkspaceActivityOrder(runtime)
  patchSessionWorkspaceMove(runtime)
  return runtime
}

const moveModule = async (t) => import(`${pathToFileURL(join(patched(t), CONTROLLER_PACKAGE, 'lib/session-move.js')).href}?case=${++importSeq}`)

/** Two Workspaces that keep upstream's rule: one owner per Session, attach prepends. */
function commandFixture({ activity = [], agentsAvailable = true, attachError, setError, rollbackError, sourceIds = ['session', 'anchor'], owned = true } = {}) {
  const calls = []
  const log = []
  const agent = { id: 'session', session: { id: 'session', append(type, data) { log.push([type, data]) } } }
  let directory = '/source'
  const workspace = (id, sessionIds) => ({
    id, sessionIds, defaultEnvironmentId: `env-${id}`,
    async detachSession(sessionId) { calls.push(['detach', id]); this.sessionIds = this.sessionIds.filter(other => other !== sessionId) },
    async attachSession(sessionId) {
      calls.push(['attach', id])
      if (id === 'target' && attachError !== undefined) throw attachError
      const other = [source, target].find(entry => entry.id !== id)
      assert.ok(!other.sessionIds.includes(sessionId), 'attach must follow detach: a Session has one owner')
      this.sessionIds = [sessionId, ...this.sessionIds]
    },
    async insertSessionBefore(sessionId, beforeSessionId) {
      calls.push(['insert', id, beforeSessionId])
      const without = this.sessionIds.filter(other => other !== sessionId)
      const at = beforeSessionId === undefined ? without.length : without.indexOf(beforeSessionId)
      this.sessionIds = [...without.slice(0, at), sessionId, ...without.slice(at)]
    },
  })
  const source = workspace('source', owned ? sourceIds : [])
  const target = workspace('target', ['first', 'second'])
  const ctx = {
    get(name) { return name === 'agents' && agentsAvailable ? {} : undefined },
    on(name) { calls.push(['on', name]); return () => { calls.push(['dispose', name]) } },
    sessionController: { async resolveAgent(sessionId) { calls.push(['resolve', sessionId]); return { agent } } },
    workingDirectory: {
      get(subject) {
        assert.equal(subject, agent.session, 'WorkingDirectoryService.get must receive the Session, not the Agent')
        return directory
      },
      async set(_agent, path) {
        calls.push(['set', path])
        if (path === '/target' && setError !== undefined) throw setError
        if (path === '/source' && rollbackError !== undefined) throw rollbackError
        directory = path
      },
    },
    workspaceRegistry: {
      environments: { mainDirectory: id => id.replace('env-', '/') },
      list: () => [source, target],
    },
    async waterfall() { return activity },
  }
  return { calls, ctx, log, source, target, directory: () => directory }
}
const request = { sessionId: 'session', workspaceId: 'target' }

test('a cross-Workspace move changes directory, membership and followed environment', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  const f = commandFixture()
  await insertSessionIntoWorkspace(f.ctx, f.target, { ...request, beforeSessionId: 'second' })
  assert.deepEqual(f.source.sessionIds, ['anchor'])
  assert.deepEqual(f.target.sessionIds, ['first', 'session', 'second'])
  assert.equal(f.directory(), '/target')
  assert.deepEqual(f.log, [['environment/change', { id: 'env-target' }]])
  const order = f.calls.map(call => call[0])
  assert.ok(order.indexOf('set') < order.indexOf('detach'), 'an interrupted move must leave the Session in its Workspace')
  assert.deepEqual([order[0], order.at(-1)], ['on', 'dispose'])
})

test('an ungrouped Session can be moved into a Workspace', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  const f = commandFixture({ owned: false })
  await insertSessionIntoWorkspace(f.ctx, f.target, request)
  assert.deepEqual(f.target.sessionIds, ['session', 'first', 'second'])
})

test('same-Workspace insert keeps the existing reorder-only path', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  const f = commandFixture()
  await insertSessionIntoWorkspace(f.ctx, f.source, { sessionId: 'session', workspaceId: 'source' })
  assert.deepEqual(f.calls, [['insert', 'source', undefined]])
})

test('an anchor outside the target Workspace is refused before any move work', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  const f = commandFixture()
  await assert.rejects(insertSessionIntoWorkspace(f.ctx, f.target, { ...request, beforeSessionId: 'anchor' }), error => error?.code === 'workspace/move-invalid')
  assert.deepEqual(f.calls, [])
})

test('missing activity provider fails closed before any move work', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  const f = commandFixture({ agentsAvailable: false })
  await assert.rejects(insertSessionIntoWorkspace(f.ctx, f.target, request), error => error?.code === 'gateway/internal' && /activity provider/.test(error.message))
  assert.deepEqual(f.calls, [])
})

test('active work rejects before directory or membership writes', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  const f = commandFixture({ activity: [{ kind: 'turn' }] })
  await assert.rejects(insertSessionIntoWorkspace(f.ctx, f.target, request), error => error?.code === 'workspace/session-active' && error.details.sessionId === 'session')
  assert.deepEqual(f.calls.map(call => call[0]), ['on', 'resolve', 'dispose'])
})

test('activity admission rejects a turn that wakes during directory commit', async (t) => {
  const { admitDirectoryMove } = await moveModule(t)
  const activity = [{ kind: 'turn' }]
  const ctx = { async waterfall() { return activity } }
  let admitted = false
  await assert.rejects(admitDirectoryMove(ctx, 'session', async () => { admitted = true }), error => error?.code === 'workspace/session-active')
  assert.equal(admitted, false)
  activity.length = 0
  await admitDirectoryMove(ctx, 'session', async () => { admitted = true })
  assert.equal(admitted, true)
})

test('a refused directory leaves membership untouched', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  const f = commandFixture({ setError: new Error('directory failed') })
  await assert.rejects(insertSessionIntoWorkspace(f.ctx, f.target, request), /directory failed/)
  assert.deepEqual([f.source.sessionIds, f.target.sessionIds, f.log], [['session', 'anchor'], ['first', 'second'], []])
})

test('a failed membership write restores Workspace, position and directory under admission', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  for (const sourceIds of [['session', 'anchor'], ['anchor', 'session']]) {
    const f = commandFixture({ attachError: new Error('attach failed'), sourceIds })
    await assert.rejects(insertSessionIntoWorkspace(f.ctx, f.target, request), /attach failed/)
    assert.deepEqual(f.source.sessionIds, sourceIds)
    assert.deepEqual(f.target.sessionIds, ['first', 'second'])
    assert.equal(f.directory(), '/source')
    assert.equal(f.calls.at(-1)[0], 'dispose', 'admission must remain active through rollback')
  }
})

test('rollback failure is explicit instead of reporting a clean reversal', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  const f = commandFixture({ attachError: new Error('attach failed'), rollbackError: new Error('rollback failed') })
  await assert.rejects(insertSessionIntoWorkspace(f.ctx, f.target, request), error => error instanceof AggregateError && /rollback failed/.test(error.message))
  assert.deepEqual(f.source.sessionIds, ['session', 'anchor'], 'membership is still restored')
})

test('same-Session moves run one after the other', async (t) => {
  const { insertSessionIntoWorkspace } = await moveModule(t)
  const f = commandFixture()
  await Promise.all([
    insertSessionIntoWorkspace(f.ctx, f.target, request),
    insertSessionIntoWorkspace(f.ctx, f.target, request),
  ])
  const steps = f.calls.map(call => call[0]).filter(step => step === 'on' || step === 'dispose')
  assert.deepEqual(steps, ['on', 'dispose', 'on', 'dispose'], 'the second move must wait for the first')
  assert.deepEqual([f.source.sessionIds, f.target.sessionIds], [['anchor'], ['session', 'first', 'second']])
})

test('the shipped controller routes inserts through the move and declares its services', (t) => {
  const runtime = patched(t)
  for (const file of ['src/commands.ts', 'lib/index.js']) {
    assert.match(readFileSync(join(runtime, CONTROLLER_PACKAGE, file), 'utf8'), /await insertSessionIntoWorkspace\(this\.ctx, workspace, request\)/)
  }
  const bundle = readFileSync(join(runtime, CONTROLLER_PACKAGE, 'lib/index.js'), 'utf8')
  assert.match(bundle, /"workspaceRegistry",\s+"sessionController",\s+"workingDirectory"/)
  const syntax = spawnSync(process.execPath, ['--check', join(runtime, CONTROLLER_PACKAGE, 'lib/index.js')], { encoding: 'utf8' })
  assert.equal(syntax.status, 0, syntax.stderr)
})

test('runtime update writer restores originals after a failed rename', (t) => {
  const root = mkdtempSync(join(repo, 'runtime', '.session-move-atomic-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  const good = join(root, 'good.js')
  const bad = join(root, 'bad.js')
  writeFileSync(good, 'before-good')
  mkdirSync(bad)
  assert.throws(() => commitRuntimeUpdates(new Map([[good, 'after-good'], [bad, 'after-bad']])), /EISDIR|rename|directory/)
  assert.equal(readFileSync(good, 'utf8'), 'before-good')
  assert.ok(existsSync(bad))
  assert.deepEqual(readdirSync(root).sort(), ['bad.js', 'good.js'])
})

test('runtime update writer restores originals after a failed backup copy', async (t) => {
  const root = mkdtempSync(join(repo, 'runtime', '.session-move-atomic-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  const good = join(root, 'good.js')
  const bad = join(root, 'bad')
  writeFileSync(good, 'before-good')
  mkdirSync(bad)
  // Occupy every plausible backup suffix with a file, so the directory's backup
  // copy fails before any live rename regardless of the module's counter
  // initialization; the originals must stay untouched.
  const fresh = await import(`${pathToFileURL(join(repo, 'scripts/patch-session-workspace-move.mjs')).href}?case=${++importSeq}`)
  const occupied = Array.from({ length: 10 }, (_, index) => `bad.session-move-${process.pid}-${index + 1}.bak`)
  for (const name of occupied) writeFileSync(join(root, name), 'occupied')
  assert.throws(
    () => fresh.commitRuntimeUpdates(new Map([[bad, 'after-bad'], [good, 'after-good']])),
    /Cannot overwrite non-directory/i,
  )
  assert.equal(readFileSync(good, 'utf8'), 'before-good')
  assert.ok(existsSync(bad))
  assert.deepEqual(readdirSync(root).sort(), [...occupied, 'bad', 'good.js'].sort())
})

test('runtime update rollback accepts a new file that was never renamed', async (t) => {
  const root = mkdtempSync(join(repo, 'runtime', '.session-move-atomic-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  const added = join(root, 'added.js')
  const bad = join(root, 'bad')
  mkdirSync(bad)
  const fresh = await import(`${pathToFileURL(join(repo, 'scripts/patch-session-workspace-move.mjs')).href}?case=${++importSeq}`)
  const occupied = Array.from({ length: 10 }, (_, index) => `bad.session-move-${process.pid}-${index + 1}.bak`)
  for (const name of occupied) writeFileSync(join(root, name), 'occupied')
  assert.throws(
    () => fresh.commitRuntimeUpdates(new Map([[added, 'new helper'], [bad, 'after-bad']])),
    /Cannot overwrite non-directory/,
  )
  assert.equal(existsSync(added), false, 'a helper that never reached rename must remain absent')
})

test('failed rollback keeps the only backup copy of the original', async (t) => {
  const root = mkdtempSync(join(repo, 'runtime', '.session-move-rollback-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  const good = join(root, 'good.js')
  writeFileSync(good, 'before-good')
  const blocked = join(root, 'blocked')
  mkdirSync(blocked)
  writeFileSync(join(blocked, 'content.txt'), 'live')
  const fresh = await import(`${pathToFileURL(join(repo, 'scripts/patch-session-workspace-move.mjs')).href}?case=${++importSeq}`)
  assert.throws(
    () => fresh.commitRuntimeUpdates(new Map([[good, 'after-good'], [blocked, 'after-blocked']])),
    /runtime update and rollback both failed/,
  )
  assert.equal(readFileSync(good, 'utf8'), 'before-good')
  const backups = readdirSync(root).filter(name => name.startsWith('blocked.session-move-') && name.endsWith('.bak'))
  assert.equal(backups.length, 1, 'the failed restore must retain its backup')
  assert.equal(readFileSync(join(root, backups[0], 'content.txt'), 'utf8'), 'live')
})

test('patch run sweeps interrupted-update leftovers before applying', (t) => {
  const runtime = patched(t)
  const deadPid = 99999999
  const paths = [
    join(runtime, CONTROLLER_PACKAGE, 'src', `feed.ts.session-move-${deadPid}-1.bak`),
    join(runtime, CONTROLLER_PACKAGE, 'lib', `index.js.session-move-${deadPid}-1.tmp`),
    join(runtime, UI_PACKAGE, 'lib', `client.js.session-move-${deadPid}-2.bak`),
  ]
  for (const path of paths) writeFileSync(path, 'stale')
  // A leftover owned by a live process is another run's in-flight rollback
  // copy and must survive the sweep.
  const live = join(runtime, CONTROLLER_PACKAGE, 'lib', `index.js.session-move-${process.pid}-1.bak`)
  writeFileSync(live, 'live')
  patchSessionWorkspaceMove(runtime)
  for (const path of paths) assert.ok(!existsSync(path), `leftover ${path} must be removed`)
  assert.ok(existsSync(live), 'a live process leftover must not be swept')
})

test('patch respects a live lock and reclaims a stale one', (t) => {
  const runtime = patched(t)
  const lockDir = join(runtime, '.session-move-patch.lock')
  const lockFile = join(lockDir, 'pid')
  mkdirSync(lockDir)
  writeFileSync(lockFile, String(process.pid))
  assert.throws(() => patchSessionWorkspaceMove(runtime), /another Session move patch run is in progress/)
  rmSync(lockDir, { recursive: true, force: true })
  mkdirSync(lockDir)
  // A freshly created directory whose owner has not published its pid yet must
  // not be reclaimed.
  assert.throws(() => patchSessionWorkspaceMove(runtime), /another Session move patch run is in progress/)
  const old = new Date(Date.now() - 60_000)
  utimesSync(lockDir, old, old)
  patchSessionWorkspaceMove(runtime)
  assert.ok(!existsSync(lockDir), 'an old unpublished lock must be reclaimed')
  mkdirSync(lockDir)
  writeFileSync(lockFile, '99999999')
  patchSessionWorkspaceMove(runtime)
  assert.ok(!existsSync(lockDir), 'the patch lock must be removed after the run')
})

test('Workspace headers accept cross-account Session drops in source and shipped client', (t) => {
  const runtime = patched(t)
  const source = readFileSync(join(runtime, UI_PACKAGE, 'src/client/index.ts'), 'utf8')
  const browser = readFileSync(join(runtime, UI_PACKAGE, 'src/client/rows/WorkspaceBrowser.tsx'), 'utf8')
  const rows = readFileSync(join(runtime, UI_PACKAGE, 'src/client/rows/Rows.tsx'), 'utf8')
  const rowStyles = readFileSync(join(runtime, UI_PACKAGE, 'src/client/rows/Rows.module.css'), 'utf8')
  const locales = readFileSync(join(runtime, UI_PACKAGE, 'src/client/locales.ts'), 'utf8')
  const toasts = readFileSync(join(runtime, UI_PACKAGE, 'src/client/toast/register.ts'), 'utf8')
  const bundle = readFileSync(join(runtime, UI_PACKAGE, 'lib/client.js'), 'utf8')
  assert.match(source, /moveSessionToWorkspace: async \(sessionId, targetWorkspaceId\)/)
  assert.match(source, /workspaces\.insertSessionBefore\(targetWorkspaceId, sessionId\)/)
  assert.match(source, /notify\(\{ kind: 'sessionMoveFailed', message \}\)/)
  assert.match(browser, /sessionMoveTarget/)
  assert.match(browser, /setGroupExpanded\(targetWorkspaceId, true\)/)
  assert.match(browser, /commitSessionDrag/)
  assert.match(rows, /sessionDrop\.hover\(\)/)
  assert.match(rows, /sessionDrop\.drop\(\)/)
  assert.match(rows, /sessionDrop\.leave\(\)/)
  assert.match(rows, /onDragLeave/)
  assert.match(rows, /css\.sessionMoveTarget/)
  assert.match(rows, /!row\.blank && !row\.archived/)
  assert.match(rows, /dropEffect === 'copy'/)
  assert.match(rowStyles, /\.sessionMoveTarget/)
  assert.equal((locales.match(/'toast\.sessionMoveFailed'/g) ?? []).length, 8)
  assert.match(toasts, /key: 'sessionMoveFailed'/)
  for (const needle of ['moveSessionToWorkspace', 'sessionMoveTarget', 'sessionMoveFailed', 'commitSessionDrag']) {
    assert.ok(bundle.includes(needle), `shipped client must contain ${needle}`)
  }
  assert.equal((bundle.match(/toast\.sessionMoveFailed/g) ?? []).length, 9)
  const syntax = spawnSync(process.execPath, ['--check', join(runtime, UI_PACKAGE, 'lib/client.js')], { encoding: 'utf8' })
  assert.equal(syntax.status, 0, syntax.stderr)
})

test('Electron cleanup is registered before launch and app cleanup is last', () => {
  const source = readFileSync(join(repo, 'test/e2e/session-workspace-move.test.mjs'), 'utf8')
  const llmAfter = source.indexOf("t.after(async () => { await llm.close() })")
  const homeAfter = source.indexOf('t.after(() => { h.cleanup() })')
  const launch = source.indexOf('launchApp({ env, command: appCommand })')
  const appAfter = source.indexOf("t.after(async () => { if (app !== undefined) await app.kill() })")
  assert.ok(appAfter >= 0 && llmAfter > appAfter && homeAfter > llmAfter, 'app cleanup must run before server and home cleanup')
  assert.ok(homeAfter < launch, 'all cleanup registrations must be safe before launch')
})

const CONTROLLER_FILES = ['src/session-move.js', 'lib/session-move.js', 'src/index.ts', 'src/commands.ts', 'lib/index.js', 'lib/types/session-move.d.ts']
const UI_FILES = [
  'src/client/index.ts', 'src/client/contract/slots.ts', 'src/client/toast/register.ts', 'src/client/locales.ts',
  'src/client/rows/WorkspaceBrowser.tsx', 'src/client/rows/Rows.tsx', 'src/client/rows/Rows.module.css',
  'lib/client.js', 'lib/types/client/contract/slots.d.ts', 'lib/types/client/rows/Rows.d.ts',
]
const snapshot = runtime => Object.fromEntries([
  ...CONTROLLER_FILES.map(file => join(CONTROLLER_PACKAGE, file)), ...UI_FILES.map(file => join(UI_PACKAGE, file)),
].map(file => [file, existsSync(join(runtime, file)) ? readFileSync(join(runtime, file), 'utf8') : null]))

test('runtime patch is idempotent', (t) => {
  const runtime = patched(t)
  const once = snapshot(runtime)
  patchSessionWorkspaceMove(runtime)
  assert.deepEqual(snapshot(runtime), once)
})

test('a mixed patch state across packages resolves forward', (t) => {
  const runtime = patched(t)
  const once = snapshot(runtime)
  cpSync(join(pristinePackage('dsh-api-workspace-controller'), 'lib/index.js'), join(runtime, CONTROLLER_PACKAGE, 'lib/index.js'))
  cpSync(join(pristinePackage('dsh-client-ui-workspace'), 'lib/client.js'), join(runtime, UI_PACKAGE, 'lib/client.js'))
  patchWorkspaceActivityOrder(runtime)
  patchSessionWorkspaceMove(runtime)
  assert.deepEqual(snapshot(runtime), once)
})

test('drift rejection makes no partial writes', (t) => {
  const runtime = stage(t)
  patchWorkspaceActivityOrder(runtime)
  const commands = join(runtime, CONTROLLER_PACKAGE, 'src/commands.ts')
  writeFileSync(commands, `${readFileSync(commands, 'utf8')}\n// upstream change\n`)
  const before = snapshot(runtime)
  assert.throws(() => patchSessionWorkspaceMove(runtime), /src\/commands\.ts: session workspace move content anchor is unrecognized/)
  assert.deepEqual(snapshot(runtime), before)
})
