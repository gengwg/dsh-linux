import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Context, Service } from '../../runtime/node_modules/@deepseek-ai/cordis/lib/index.js'
import { patchSessionWorkspaceMove } from '../../scripts/patch-session-workspace-move.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PACKAGE = 'node_modules/@deepseek-ai/dsh-workspace'
const CONTROLLER_PACKAGE = 'node_modules/@deepseek-ai/dsh-api-workspace-controller'
const UI_PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
let importSeq = 0

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.session-workspace-move-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  cpSync(join(repo, 'runtime', PACKAGE), join(runtime, PACKAGE), { recursive: true })
  cpSync(join(repo, 'runtime', CONTROLLER_PACKAGE), join(runtime, CONTROLLER_PACKAGE), { recursive: true })
  cpSync(join(repo, 'runtime', UI_PACKAGE), join(runtime, UI_PACKAGE), { recursive: true })
  return runtime
}

function patched(t) {
  const runtime = stage(t)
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
    async update(id, update) {
      const current = records.get(id)
      assert.ok(current !== undefined, `missing fixture Workspace ${id}`)
      const next = workspaceRecord.parse(update(current))
      records.set(id, next)
      return next
    },
    async delete(id) { return records.delete(id) },
  }
  const domain = {
    global: { get: () => global, async set(next) { global = next } },
    table: () => table,
    async close() {},
  }
  const ctx = new Context()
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
    await moved.registry.moveSession('second', 'target')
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

test('duplicate accounting without exactly one explicit owner is rejected', async (t) => {
  const runtime = patched(t)
  const dirs = directories(t)
  const duplicates = [
    ['source', record(dirs.source, ['duplicate'])],
    ['target', record(dirs.target, ['duplicate'])],
  ]
  await assert.rejects(bootRegistry(t, runtime, {
    records: duplicates, headers: [header('duplicate', dirs.source)],
  }), /accounted by both workspace/)
  await assert.rejects(bootRegistry(t, runtime, {
    records: [
      ['source', record(dirs.source, ['duplicate'], ['duplicate'])],
      ['target', record(dirs.target, ['duplicate'], ['duplicate'])],
    ],
    headers: [header('duplicate', dirs.source)],
  }), /explicitly moved to both workspace/)
})

function commandFixture({ activity = [], moveError, rollbackError } = {}) {
  const calls = []
  const agent = { id: 'session', session: { id: 'session' } }
  const workspace = {
    id: 'target', path: '/target', sessionIds: ['anchor'],
    async insertSessionBefore(sessionId, beforeSessionId) { calls.push(['reorder', sessionId, beforeSessionId]) },
  }
  const ctx = {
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
        if (path === '/source' && rollbackError !== undefined) throw rollbackError
      },
    },
    workspaceRegistry: {
      async moveSession(sessionId, workspaceId, beforeSessionId) {
        calls.push(['move', sessionId, workspaceId, beforeSessionId])
        if (moveError !== undefined) throw moveError
      },
    },
    async waterfall(name, request) {
      calls.push(['activity', name, request.sessionId])
      return activity
    },
  }
  return { agent, calls, ctx, workspace }
}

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
    ['set', '/target'],
    ['move', 'session', 'target', 'anchor'],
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

test('membership failure restores the previous working directory', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { calls, ctx, workspace } = commandFixture({ moveError: new Error('membership failed') })
  await assert.rejects(insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' }), /membership failed/)
  assert.deepEqual(calls.slice(-2), [['move', 'session', 'target', undefined], ['set', '/source']])
})

test('rollback failure is explicit instead of reporting a clean reversal', async (t) => {
  const runtime = patched(t)
  const { insertSessionIntoWorkspace } = await import(pathToFileURL(join(runtime, CONTROLLER_PACKAGE, 'src/session-move.js')).href)
  const { ctx, workspace } = commandFixture({
    moveError: new Error('membership failed'), rollbackError: new Error('rollback failed'),
  })
  await assert.rejects(
    insertSessionIntoWorkspace(ctx, workspace, { sessionId: 'session', workspaceId: 'target' }),
    error => error instanceof AggregateError && /rollback failed/.test(error.message),
  )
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
