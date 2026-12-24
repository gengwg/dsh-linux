import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Context, Service } from '../../runtime/node_modules/@deepseek-ai/cordis/lib/index.js'
import { commitRuntimeUpdates, patchSessionWorkspaceMove } from '../../scripts/patch-session-workspace-move.mjs'
import { patchWorkspaceActivityOrder } from '../../scripts/patch-workspace-activity-order.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PINNED_DSH = JSON.parse(readFileSync(join(repo, 'runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']
const PACKAGE = 'node_modules/@deepseek-ai/dsh-workspace'
const CONTROLLER_PACKAGE = 'node_modules/@deepseek-ai/dsh-api-workspace-controller'
const UI_PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
const WORKING_DIRECTORY_PACKAGE = 'node_modules/@deepseek-ai/dsh-working-directory'
let importSeq = 0
let pristineRoot
const removePristine = () => {
  if (pristineRoot !== undefined) rmSync(pristineRoot, { recursive: true, force: true })
}
process.on('exit', removePristine)
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    removePristine()
    process.kill(process.pid, signal)
  })
}

function preparePristine() {
  if (pristineRoot !== undefined) return pristineRoot
  mkdirSync(join(repo, '.superpowers/sdd'), { recursive: true })
  pristineRoot = mkdtempSync(join(repo, '.superpowers/sdd/pristine-session-move-'))
  const packages = [
    ['@deepseek-ai/dsh-workspace', PACKAGE],
    ['@deepseek-ai/dsh-api-workspace-controller', CONTROLLER_PACKAGE],
    ['@deepseek-ai/dsh-client-ui-workspace', UI_PACKAGE],
    ['@deepseek-ai/dsh-working-directory', WORKING_DIRECTORY_PACKAGE],
  ]
  for (const [name, destination] of packages) {
    const result = spawnSync('npm', ['pack', `${name}@${PINNED_DSH}`, '--pack-destination', pristineRoot], { encoding: 'utf8' })
    assert.equal(result.status, 0, `pristine pack ${name}: ${result.stderr}`)
    const filename = result.stdout.trim().split('\n').at(-1)
    const unpacked = join(pristineRoot, `${name.replaceAll('/', '-')}-package`)
    mkdirSync(unpacked, { recursive: true })
    const extract = spawnSync('tar', ['-xzf', join(pristineRoot, filename), '-C', unpacked], { encoding: 'utf8' })
    assert.equal(extract.status, 0, extract.stderr)
    cpSync(join(unpacked, 'package'), join(pristineRoot, destination), { recursive: true })
  }
  return pristineRoot
}

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.session-workspace-move-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  const pristine = preparePristine()
  cpSync(join(pristine, PACKAGE), join(runtime, PACKAGE), { recursive: true })
  cpSync(join(pristine, CONTROLLER_PACKAGE), join(runtime, CONTROLLER_PACKAGE), { recursive: true })
  cpSync(join(pristine, UI_PACKAGE), join(runtime, UI_PACKAGE), { recursive: true })
  cpSync(join(pristine, WORKING_DIRECTORY_PACKAGE), join(runtime, WORKING_DIRECTORY_PACKAGE), { recursive: true })
  return runtime
}

function patched(t) {
  const runtime = stage(t)
  patchWorkspaceActivityOrder(runtime)
  patchSessionWorkspaceMove(runtime)
  return runtime
}

async function workspaceModule(runtime, entry = 'lib/index.js') {
  const path = join(runtime, PACKAGE, entry)
  return import(`${pathToFileURL(path).href}?case=${++importSeq}`)
}

function directories(t) {
  const root = mkdtempSync(join(repo, 'runtime', '.session-workspace-dirs-'))
  const source = join(root, 'projects')
  const target = join(root, 'dsh-linux')
  mkdirSync(source)
  mkdirSync(target)
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  return { root, source, target }
}

function record(path, sessionIds = [], movedSessionIds = []) {
  return {
    path,
    title: path.split('/').at(-1),
    sessionIds,
    ...(movedSessionIds.length === 0 ? {} : { movedSessionIds }),
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  }
}

function header(id, cwd) {
  return { id, cwd, createdAt: '2026-12-18T00:00:00.000Z' }
}

async function bootRegistry(t, runtime, {
  records: initialRecords,
  headers,
  pinnedSessionIds = [],
  entry = 'lib/index.js',
  onWriteQueued,
  beforeUpdate,
  afterUpdate,
  onEmit,
}) {
  const { WorkspaceRegistry, workspaceRecord } = await workspaceModule(runtime, entry)
  const records = new Map(initialRecords.map(([id, value]) => [id, workspaceRecord.parse(value)]))
  const workspaceIds = initialRecords.map(([id]) => id)
  let global = {
    initialized: true,
    workspaceIds,
    archivedSessionIds: [],
    pinnedSessionIds,
  }
  const table = {
    get: id => records.get(id),
    entries: () => [...records.entries()][Symbol.iterator](),
    keys: () => [...records.keys()][Symbol.iterator](),
    get size() { return records.size },
    async put(id, value) { records.set(id, workspaceRecord.parse(value)) },
    // The real domain runs every write on one chain and emits during the slot,
    // so an awaited beforeUpdate holds the slot while later writes queue.
    updateTail: Promise.resolve(),
    async update(id, update) {
      onWriteQueued?.(id)
      const run = table.updateTail.then(async () => {
        const current = records.get(id)
        assert.ok(current !== undefined, `missing fixture Workspace ${id}`)
        await beforeUpdate?.(id, current)
        const next = workspaceRecord.parse(update(current))
        records.set(id, next)
        // The real domain emits domain/changed here, before the entity swaps its snapshot.
        afterUpdate?.(id, next)
        return next
      })
      table.updateTail = run.then(() => {}, () => {})
      return run
    },
    async delete(id) { return records.delete(id) },
  }
  const domain = {
    global: { get: () => global, async set(next) { global = next } },
    table: () => table,
    async close() {},
  }
  const ctx = new Context()
  if (onEmit !== undefined) ctx.emit = onEmit
  ctx.reflect.provide('storageDomain', { open: async () => domain })
  ctx.reflect.provide('sessionPersistence', { list: async () => headers.map(header => ({ header })) })
  const registry = new WorkspaceRegistry(ctx)
  await registry[Service.init]()
  return { registry, records, workspaceRecord }
}

test('old Workspace records parse and ordinary header membership stays unchanged', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const old = record(dirs.source, ['ordinary'])
  const { registry, records, workspaceRecord } = await bootRegistry(t, runtime, {
    records: [['source', old], ['target', record(dirs.target)]],
    headers: [header('ordinary', dirs.source)],
  })
  assert.deepEqual(workspaceRecord.parse(old).movedSessionIds, [])
  assert.deepEqual(registry.get('source').sessionIds, ['ordinary'])
  assert.deepEqual(registry.get('target').sessionIds, [])
  assert.deepEqual(records.get('source').movedSessionIds, [])
})

test('account transforms prepend or honor an anchor and detach both durable id forms', async (t) => {
  const runtime = patched(t)
  const { moveAccount, detachAccount } = await import(pathToFileURL(join(runtime, PACKAGE, 'src/account.js')).href)
  const original = { ...record('/target', ['first', 'anchor', 'last']), movedSessionIds: [] }
  const prepended = moveAccount(original, 'moved')
  assert.deepEqual(prepended.sessionIds, ['moved', 'first', 'anchor', 'last'])
  assert.deepEqual(prepended.movedSessionIds, ['moved'])
  const appended = moveAccount(original, 'moved', undefined, undefined, true)
  assert.deepEqual(appended.sessionIds, ['first', 'anchor', 'last', 'moved'])
  assert.notEqual(prepended.movedAtPaths.moved, appended.movedAtPaths.moved)
  const anchored = moveAccount(original, 'moved', 'anchor')
  assert.deepEqual(anchored.sessionIds, ['first', 'moved', 'anchor', 'last'])
  const detached = detachAccount(anchored, 'moved')
  assert.deepEqual(detached.sessionIds, ['first', 'anchor', 'last'])
  assert.deepEqual(detached.movedSessionIds, [])
  assert.deepEqual(original.sessionIds, ['first', 'anchor', 'last'])
  assert.throws(() => moveAccount(original, 'moved', 'missing'), /anchor session is not accounted/)
})

for (const entry of ['lib/index.js']) {
  test(`cross-Workspace moves persist and suppress the source after restart (${entry})`, async (t) => {
    const runtime = patched(t)
    const dirs = directories(t)
    const initial = [
      ['source', record(dirs.source, ['first', 'second'])],
      ['target', record(dirs.target, ['anchor'])],
    ]
    const headers = [
      header('first', dirs.source), header('second', dirs.source), header('anchor', dirs.target),
    ]
    const moved = await bootRegistry(t, runtime, { records: initial, headers, pinnedSessionIds: ['second'], entry })
    await moved.registry.moveSession('second', 'target', undefined, dirs.source)
    assert.deepEqual(moved.registry.moveOrigin('second'), { fromPath: dirs.source, path: dirs.target })
    assert.deepEqual(moved.registry.get('source').sessionIds, ['first'])
    assert.deepEqual(moved.registry.get('target').sessionIds, ['second', 'anchor'])
    assert.deepEqual(moved.records.get('target').movedSessionIds, ['second'])
    assert.deepEqual(moved.records.get('source').movedSessionIds, [])

    await moved.registry.moveSession('first', 'target', 'anchor')
    assert.deepEqual(moved.registry.get('target').sessionIds, ['second', 'first', 'anchor'])
    assert.deepEqual(moved.registry.get('source').sessionIds, [])

    const restarted = await bootRegistry(t, runtime, {
      records: [...moved.records.entries()], headers, pinnedSessionIds: ['second'], entry,
    })
    assert.deepEqual(restarted.registry.get('source').sessionIds, [])
    assert.deepEqual(restarted.registry.get('target').sessionIds, ['second', 'first', 'anchor'])
    assert.deepEqual(restarted.registry.get('target').sessionIds.filter(id => id === 'second'), ['second'])
    assert.deepEqual(restarted.registry.moveOrigin('second'), { fromPath: dirs.source, path: dirs.target })
  })
}

test('one explicit owner repairs crash-left raw duplicate accounting', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const boot = await bootRegistry(t, runtime, {
    records: [
      ['source', record(dirs.source, ['moved'])],
      ['target', record(dirs.target, ['moved'], ['moved'])],
    ],
    headers: [header('moved', dirs.source)],
  })
  assert.deepEqual(boot.registry.get('source').sessionIds, [])
  assert.deepEqual(boot.registry.get('target').sessionIds, ['moved'])
  await boot.registry.get('source').setTitle('source-renamed')
  assert.deepEqual(boot.records.get('source').sessionIds, [])
})

test('clearMoveOrigin removes the interrupted-move recovery marker', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const moved = await bootRegistry(t, runtime, {
    records: [
      ['source', record(dirs.source, ['second'])],
      ['target', record(dirs.target)],
    ],
    headers: [header('second', dirs.source)],
  })
  await moved.registry.moveSession('second', 'target', undefined, dirs.source)
  await moved.registry.clearMoveOrigin('second')
  assert.equal(moved.registry.moveOrigin('second'), undefined)
})

test('equal move timestamps resolve deterministically by workspace id', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const timestamp = '2026-01-01T00:00:00.000Z'
  const sourceRecord = { ...record(dirs.source, ['second']), movedSessionIds: ['second'], movedAtPaths: { second: timestamp } }
  const targetRecord = { ...record(dirs.target, ['second']), movedSessionIds: ['second'], movedAtPaths: { second: timestamp } }
  const moved = await bootRegistry(t, runtime, {
    records: [['source', sourceRecord], ['target', targetRecord]],
    headers: [header('second', dirs.source)],
  })
  assert.equal(moved.registry.movedSessionPaths.get('second'), dirs.target)
})

test('a newer explicit owner recovers an interrupted repeat move', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const older = record(dirs.source, ['moved'], ['moved'])
  const newer = record(dirs.target, ['moved'], ['moved'])
  newer.updatedAt = '2026-12-18T00:00:01.000Z'
  const boot = await bootRegistry(t, runtime, {
    records: [['source', older], ['target', newer]],
    headers: [header('moved', dirs.source)],
  })
  assert.deepEqual(boot.registry.get('source').sessionIds, [])
  assert.deepEqual(boot.registry.get('target').sessionIds, ['moved'])
})

test('source publication uses authoritative filtered membership after cleanup failure', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const emitted = []
  const boot = await bootRegistry(t, runtime, {
    records: [
      ['source', record(dirs.source, ['second'])],
      ['target', record(dirs.target)],
    ],
    headers: [header('second', dirs.source)],
    beforeUpdate: id => { if (id === 'source') throw new Error('source cleanup failed') },
    onEmit: (name, payload) => { emitted.push({ name, payload }) },
  })
  await boot.registry.moveSession('second', 'target')
  const { changedWorkspaceView } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'lib/index.js')).href)
  assert.deepEqual(changedWorkspaceView('source', boot.records.get('source'), boot.registry).sessionIds, [])
  assert.deepEqual(changedWorkspaceView('target', boot.records.get('target'), boot.registry).sessionIds, ['second'])
  assert.ok(emitted.some(event => event.name === 'domain/changed'
    && event.payload.operation === 'put' && event.payload.table === 'workspaces' && event.payload.key === 'source'))
})

test('feed projection keeps a newly attached Session during its committed change event', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const { changedWorkspaceView } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'lib/index.js')).href)
  let published
  const boot = await bootRegistry(t, runtime, {
    records: [['source', record(dirs.source, ['first'])]],
    headers: [header('first', dirs.source), header('second', dirs.source)],
    afterUpdate: (id, value) => {
      published = changedWorkspaceView(id, value, boot.registry).sessionIds
    },
  })
  await boot.registry.get('source').attachSession('second')
  assert.deepEqual(published, ['second', 'first'])
})

test('move events project the committed target and source records', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const { changedWorkspaceView } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'lib/index.js')).href)
  const published = []
  const boot = await bootRegistry(t, runtime, {
    records: [['source', record(dirs.source, ['second'])], ['target', record(dirs.target)]],
    headers: [header('second', dirs.source)],
    afterUpdate: (id, value) => {
      published.push([id, changedWorkspaceView(id, value, boot.registry).sessionIds])
    },
  })
  await boot.registry.moveSession('second', 'target', undefined, dirs.source)
  assert.deepEqual(published, [['target', ['second']], ['source', []]])
})

test('concurrent moves into one Workspace keep both pending projections', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const second = join(dirs.root, 'second')
  mkdirSync(second)
  const { changedWorkspaceView } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'lib/index.js')).href)
  const events = []
  let releaseGate
  const gate = new Promise(resolve => { releaseGate = resolve })
  let signalSecondQueued
  const secondQueued = new Promise(resolve => { signalSecondQueued = resolve })
  let targetWrites = 0
  let gated = false
  const boot = await bootRegistry(t, runtime, {
    records: [
      ['target', record(dirs.target)],
      ['src-a', record(dirs.source, ['one'])],
      ['src-b', record(second, ['two'])],
    ],
    headers: [header('one', dirs.source), header('two', second)],
    onWriteQueued: (id) => {
      if (id !== 'target') return
      targetWrites += 1
      if (targetWrites === 2) signalSecondQueued()
    },
    beforeUpdate: async (id) => {
      // Hold the first target write so the second move starts while the first
      // entity write is still pending, exactly when the pending slot races.
      if (id === 'target' && !gated) {
        gated = true
        await gate
      }
    },
    afterUpdate: (id, value) => {
      events.push([id, changedWorkspaceView(id, value, boot.registry).sessionIds])
    },
  })
  const target = boot.registry.get('target')
  const first = target.moveSessionHere('one', undefined, dirs.source)
  const secondMove = target.moveSessionHere('two', undefined, second)
  await secondQueued
  releaseGate()
  await Promise.all([first, secondMove])
  assert.deepEqual(boot.records.get('target').sessionIds, ['two', 'one'])
  const targetEvents = events.filter(event => event[0] === 'target')
  assert.ok(targetEvents.length === 2, `expected two target events, got ${targetEvents.length}`)
  assert.ok(targetEvents[0][1].includes('one'), 'the first committed write must keep its own pending Session')
  assert.deepEqual(targetEvents[1][1], ['two', 'one'])
})

test('source writes during a failed target write cannot orphan the Session', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  let rejectTarget
  const boot = await bootRegistry(t, runtime, {
    records: [
      ['source', record(dirs.source, ['second'])],
      ['target', record(dirs.target)],
    ],
    headers: [header('second', dirs.source)],
    beforeUpdate: id => id === 'target' ? new Promise((_, reject) => { rejectTarget = reject }) : undefined,
  })
  const moving = boot.registry.moveSession('second', 'target')
  await new Promise(resolve => setImmediate(resolve))
  // A source write issued while the target write is pending queues behind it on
  // the domain chain; it must land once the target write fails, and the failed
  // move must leave the Session on the source.
  const renamed = boot.registry.get('source').setTitle('renamed-source')
  rejectTarget(new Error('target write failed'))
  await assert.rejects(moving, /target write failed/)
  await renamed
  assert.deepEqual(boot.registry.get('source').sessionIds, ['second'])
})

test('duplicate accounting requires explicit ownership or a deterministic move winner', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const duplicates = [
    ['source', record(dirs.source, ['duplicate'])],
    ['target', record(dirs.target, ['duplicate'])],
  ]
  await assert.rejects(bootRegistry(t, runtime, {
    records: duplicates, headers: [header('duplicate', dirs.source)],
  }), /accounted by both workspace/)
  const resolved = await bootRegistry(t, runtime, {
    records: [
      ['source', record(dirs.source, ['duplicate'], ['duplicate'])],
      ['target', record(dirs.target, ['duplicate'], ['duplicate'])],
    ],
    headers: [header('duplicate', dirs.source)],
  })
  assert.equal(resolved.registry.movedSessionPaths.get('duplicate'), dirs.target)
})

function commandFixture({ activity = [], agentsAvailable = true, moveError, setError, rollbackError, previousLast = false, anchorLost = false } = {}) {
  const calls = []
  let moveCount = 0
  const agent = { id: 'session', session: { id: 'session' } }
  const owner = { id: 'source', sessionIds: previousLast ? ['anchor', 'session'] : ['session', 'anchor'] }
  const workspace = {
    id: 'target', path: '/target', sessionIds: ['anchor'],
    async insertSessionBefore(sessionId, beforeSessionId) { calls.push(['reorder', sessionId, beforeSessionId]) },
  }
  const ctx = {
    get(name) { return name === 'agents' && agentsAvailable ? {} : undefined },
    on() { return () => {} },
    sessionController: {
      async resolveAgent(sessionId) { calls.push(['resolve', sessionId]); return { agent } },
    },
    workingDirectory: {
      get(subject) {
        assert.equal(subject, agent.session, 'WorkingDirectoryService.get must receive the Session, not the Agent')
        calls.push(['get', subject])
        return '/source'
      },
      async set(_agent, path) {
        calls.push(['set', path])
        if (path === '/target' && setError !== undefined) throw setError
        if (path === '/source' && rollbackError !== undefined) throw rollbackError
      },
    },
    workspaceRegistry: {
      list() { return [owner, workspace] },
      async moveSession(sessionId, workspaceId, beforeSessionId, fromDirectory, append) {
        if (anchorLost && moveCount === 0) owner.sessionIds = owner.sessionIds.filter(id => id !== 'anchor')
        calls.push(['move', sessionId, workspaceId, beforeSessionId, fromDirectory, append])
        if (moveError !== undefined && ++moveCount === 1) throw moveError
      },
      async clearMoveOrigin(sessionId) { calls.push(['clearOrigin', sessionId]) },
    },
    async waterfall(name, request) {
      calls.push(['activity', name, request.sessionId])
      return activity
    },
  }
  return { agent, calls, ctx, workspace }
}

test('activity admission rejects a turn that wakes during directory commit', async (t) => {
  const runtime = patched(t)
  const { admitDirectoryMove } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const activity = [{ kind: 'turn' }]
  const ctx = {
    async waterfall(name, request, next) { return name === 'workspace/session-activity' ? activity : next() },
  }
  let admitted = false
  await assert.rejects(admitDirectoryMove(ctx, 'session', async () => { admitted = true }), error => error?.code === 'workspace/session-active')
  assert.equal(admitted, false)
  activity.length = 0
  await admitDirectoryMove(ctx, 'session', async () => { admitted = true })
  assert.equal(admitted, true)
})

test('same-Session moves serialize through success or rollback', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { calls, ctx, workspace } = commandFixture()
  let releaseFirst
  let moveCalls = 0
  t.after(() => { releaseFirst?.() })
  ctx.workspaceRegistry.moveSession = async (...args) => {
    calls.push(['move', ...args])
    if (++moveCalls === 1) await new Promise(resolve => { releaseFirst = resolve })
  }
  const first = insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' })
  const second = insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'other' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.filter(call => call[0] === 'resolve').length, 1, 'the second move must wait for the first')
  releaseFirst()
  await Promise.all([first, second])
  assert.equal(calls.filter(call => call[0] === 'resolve').length, 2)
})

test('missing activity provider fails closed before any move work', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { calls, ctx, workspace } = commandFixture({ agentsAvailable: false })
  await assert.rejects(
    insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' }),
    error => error?.code === 'gateway/internal' && /activity provider/.test(error.message),
  )
  assert.deepEqual(calls, [])
})

test('same-Workspace insert keeps the existing reorder-only path', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { calls, ctx, workspace } = commandFixture()
  workspace.sessionIds = ['session', 'anchor']
  await insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target', beforeSessionId: 'anchor' })
  assert.deepEqual(calls, [['reorder', 'session', 'anchor']])
})

test('cold cross-Workspace moves check activity then set directory and membership', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { agent, calls, ctx, workspace } = commandFixture()
  await insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target', beforeSessionId: 'anchor' })
  assert.deepEqual(calls, [
    ['resolve', 'session'],
    ['activity', 'workspace/session-activity', 'session'],
    ['get', agent.session],
    ['move', 'session', 'target', 'anchor', '/source', undefined],
    ['set', '/target'],
    ['clearOrigin', 'session'],
  ])
})

test('active work rejects before directory or membership writes', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { calls, ctx, workspace } = commandFixture({ activity: [{ kind: 'turn' }] })
  await assert.rejects(
    insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' }),
    error => error?.code === 'workspace/session-active' && error.details.sessionId === 'session',
  )
  assert.deepEqual(calls, [
    ['resolve', 'session'],
    ['activity', 'workspace/session-activity', 'session'],
  ])
})

test('directory failure restores prior membership and directory', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { calls, ctx, workspace } = commandFixture({ setError: new Error('directory failed') })
  await assert.rejects(insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' }), /directory failed/)
  assert.deepEqual(calls.slice(-3), [['move', 'session', 'source', 'anchor', '/source', false], ['set', '/source'], ['clearOrigin', 'session']])
})

test('rollback revalidates the previous anchor and appends once it is gone', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { calls, ctx, workspace } = commandFixture({ moveError: new Error('target write failed'), anchorLost: true })
  await assert.rejects(
    insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' }),
    /target write failed/,
  )
  assert.deepEqual(calls.filter(call => call[0] === 'move'), [
    ['move', 'session', 'target', undefined, '/source', undefined],
    ['move', 'session', 'source', undefined, '/source', true],
  ])
})

test('admission stays active through rollback and restores a last-position Session', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { calls, ctx, workspace } = commandFixture({ setError: new Error('directory failed'), previousLast: true })
  ctx.on = name => {
    calls.push(['on', name])
    return () => { calls.push(['dispose', name]) }
  }
  await assert.rejects(insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' }), /directory failed/)
  const dispose = calls.findIndex(call => call[0] === 'dispose')
  const rollback = calls.findIndex(call => call[0] === 'set' && call[1] === '/source')
  assert.ok(dispose >= 0 && dispose > rollback, 'admission must remain active through rollback')
  assert.deepEqual(calls.filter(call => call[0] === 'move').at(-1), ['move', 'session', 'source', undefined, '/source', true])
  assert.deepEqual(calls.at(-2), ['clearOrigin', 'session'])
  assert.equal(calls.at(-1)[0], 'dispose')
})

test('rollback failure is explicit instead of reporting a clean reversal', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { ctx, workspace } = commandFixture({
    setError: new Error('directory failed'), rollbackError: new Error('rollback failed'),
  })
  await assert.rejects(
    insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' }),
    error => error instanceof AggregateError && /rollback failed/.test(error.message),
  )
})

test('directory rollback failure still clears the move-origin marker', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { calls, ctx, workspace } = commandFixture({
    setError: new Error('directory failed'), rollbackError: new Error('rollback failed'),
  })
  await assert.rejects(
    insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' }),
    error => error instanceof AggregateError && /rollback failed/.test(error.message),
  )
  assert.ok(calls.some(call => call[0] === 'clearOrigin'), 'move-origin marker must be cleared on rollback failure')
})

test('previous patched client files upgrade to the warning catch', (t) => {
  const runtime = patched(t)
  const browserPath = join(runtime, UI_PACKAGE, 'src/client/rows/WorkspaceBrowser.tsx')
  const bundlePath = join(runtime, UI_PACKAGE, 'lib/client.js')
  const oldBrowser = readFileSync(browserPath, 'utf8').replace(
    "    }).catch((error: unknown) => {\n      console.warn('session move did not complete', error)\n    })",
    '    }).catch(() => {})',
  )
  const oldBundle = readFileSync(bundlePath, 'utf8').replace(
    ').catch((error)=>{console.warn("session move did not complete",error)})',
    ').catch(()=>{})',
  )
  assert.notEqual(oldBrowser, readFileSync(browserPath, 'utf8'), 'source anchor must exist')
  assert.notEqual(oldBundle, readFileSync(bundlePath, 'utf8'), 'bundle anchor must exist')
  writeFileSync(browserPath, oldBrowser)
  writeFileSync(bundlePath, oldBundle)
  patchSessionWorkspaceMove(runtime)
  assert.ok(readFileSync(browserPath, 'utf8').includes("console.warn('session move did not complete', error)"))
  assert.ok(readFileSync(bundlePath, 'utf8').includes('session move did not complete'))
})

test('assigned directory recovers a membership-first crash but preserves worktrees', async (t) => {
  const runtime = patched(t)
  const { assignedDirectory } = await import(pathToFileURL(join(runtime, WORKING_DIRECTORY_PACKAGE, 'src/directory-assignment.js')).href)
  const assignment = { fromPath: '/source', path: '/target' }
  const ctx = { get: name => name === 'workspaceRegistry' ? { moveOrigin: () => assignment } : undefined }
  const session = { id: 'session' }
  assert.equal(assignedDirectory(ctx, session, undefined, '/source'), '/target')
  assert.equal(assignedDirectory(ctx, session, undefined, '/worktree'), undefined)
  assert.equal(assignedDirectory(ctx, session, '/explicit', '/source'), '/explicit')
  assert.equal(assignedDirectory(ctx, session, undefined, '/target'), undefined)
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
    join(runtime, WORKING_DIRECTORY_PACKAGE, 'lib', `index.js.session-move-${deadPid}-2.bak`),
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

test('runtime patch is idempotent', (t) => {
  const runtime = patched(t)
  const files = [
    'src/account.js', 'src/spec.ts', 'src/entity.ts', 'src/index.ts', 'lib/index.js',
    'lib/types/account.d.ts', 'lib/types/spec.d.ts', 'lib/types/entity.d.ts', 'lib/types/index.d.ts',
  ]
  const once = Object.fromEntries(files.map(file => [file, readFileSync(join(runtime, PACKAGE, file), 'utf8')]))
  const controllerFiles = ['package.json', 'src/session-move.js', 'src/index.ts', 'src/commands.ts', 'lib/index.js', 'lib/types/session-move.d.ts']
  const controllerOnce = Object.fromEntries(controllerFiles.map(file => [file, readFileSync(join(runtime, CONTROLLER_PACKAGE, file), 'utf8')]))
  const uiFiles = [
    'src/client/index.ts', 'src/client/contract/slots.ts', 'src/client/toast/register.ts', 'src/client/locales.ts',
    'src/client/rows/WorkspaceBrowser.tsx', 'src/client/rows/Rows.tsx', 'src/client/rows/Rows.module.css',
    'lib/client.js', 'lib/types/client/contract/slots.d.ts', 'lib/types/client/rows/Rows.d.ts',
  ]
  const uiOnce = Object.fromEntries(uiFiles.map(file => [file, readFileSync(join(runtime, UI_PACKAGE, file), 'utf8')]))
  patchSessionWorkspaceMove(runtime)
  for (const file of files) assert.equal(readFileSync(join(runtime, PACKAGE, file), 'utf8'), once[file])
  for (const file of controllerFiles) assert.equal(readFileSync(join(runtime, CONTROLLER_PACKAGE, file), 'utf8'), controllerOnce[file])
  for (const file of uiFiles) assert.equal(readFileSync(join(runtime, UI_PACKAGE, file), 'utf8'), uiOnce[file])
})

test('the controller manifest patch follows the release version and still rejects other drift', (t) => {
  const runtime = stage(t)
  const path = join(runtime, CONTROLLER_PACKAGE, 'package.json')
  const pristine = readFileSync(path, 'utf8')
  const next = pristine.replaceAll(`"${PINNED_DSH}"`, '"0.3.0-rc.99"')
  writeFileSync(path, next)
  patchWorkspaceActivityOrder(runtime)
  patchSessionWorkspaceMove(runtime)
  const once = readFileSync(path, 'utf8')
  const peers = JSON.parse(once).peerDependencies
  assert.equal(peers['@deepseek-ai/dsh-api-session-controller'], '0.3.0-rc.99')
  assert.equal(peers['@deepseek-ai/dsh-working-directory'], '0.3.0-rc.99')
  patchSessionWorkspaceMove(runtime)
  assert.equal(readFileSync(path, 'utf8'), once)

  const drifted = next.replace('"@deepseek-ai/dsh-error": "0.3.0-rc.99"', '"@deepseek-ai/dsh-error": "0.3.0-rc.98"')
  assert.notEqual(drifted, next)
  writeFileSync(path, drifted)
  assert.throws(() => patchSessionWorkspaceMove(runtime), /package\.json: .*content anchor is unrecognized/)
})

test('a mixed patch state across packages resolves forward', (t) => {
  const runtime = patched(t)
  const pristine = preparePristine()
  const mixed = [
    'node_modules/@deepseek-ai/dsh-workspace/lib/index.js',
    'node_modules/@deepseek-ai/dsh-api-workspace-controller/lib/index.js',
    'node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js',
    'node_modules/@deepseek-ai/dsh-working-directory/lib/index.js',
  ]
  for (const file of mixed) cpSync(join(pristine, file), join(runtime, file))
  patchWorkspaceActivityOrder(runtime)
  patchSessionWorkspaceMove(runtime)
  const resolved = Object.fromEntries(mixed.map(file => [file, readFileSync(join(runtime, file), 'utf8')]))
  patchWorkspaceActivityOrder(runtime)
  patchSessionWorkspaceMove(runtime)
  for (const file of mixed) assert.equal(readFileSync(join(runtime, file), 'utf8'), resolved[file])
})

test('drift rejection makes no partial writes', (t) => {
  const runtime = stage(t)
  const spec = join(runtime, PACKAGE, 'src/spec.ts')
  const bundle = join(runtime, PACKAGE, 'lib/index.js')
  const originalSpec = readFileSync(spec, 'utf8')
  const originalBundle = readFileSync(bundle, 'utf8')
  const helper = join(runtime, PACKAGE, 'src/account.js')
  const originalHelper = existsSync(helper) ? readFileSync(helper, 'utf8') : null
  writeFileSync(spec, originalSpec.replace('sessionIds: z.array(sessionId),', 'sessionIds: changedSchema,'))
  assert.throws(() => patchSessionWorkspaceMove(runtime), /session workspace move .* anchor/)
  assert.equal(readFileSync(spec, 'utf8'), originalSpec.replace('sessionIds: z.array(sessionId),', 'sessionIds: changedSchema,'))
  assert.equal(readFileSync(bundle, 'utf8'), originalBundle)
  assert.equal(existsSync(helper) ? readFileSync(helper, 'utf8') : null, originalHelper)
})
