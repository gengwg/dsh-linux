import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { patchWorkspaceActivityOrder } from '../../scripts/patch-workspace-activity-order.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
let importSeq = 0

function restorePristine(runtime) {
  const packageRoot = join(runtime, PACKAGE)
  rmSync(join(packageRoot, 'src/client/workspace-recency.js'), { force: true })
  const browser = join(packageRoot, 'src/client/rows/WorkspaceBrowser.tsx')
  let source = readFileSync(browser, 'utf8')
  for (const [after, before] of [
    ["import { orderWorkspacesByRecency } from '../workspace-recency.js'\n", ''],
    ["import { applyWorkspaceOrder, orderWorkspacesByRecency, workspaceOrderAfterDrop } from '../workspace-recency.js'\n", ''],
    [`  const recencyWorkspaces = useMemo(\n    () => orderBy === 'updated' ? orderWorkspacesByRecency(workspaces, list.byId) : workspaces,\n    [list.byId, orderBy, workspaces],\n  )\n  const orderedWorkspaces = useMemo(() => recencyWorkspaces.map((workspace) => {`,
      '  const orderedWorkspaces = useMemo(() => workspaces.map((workspace) => {'],
    ['[currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, recencyWorkspaces])',
      '[currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, workspaces])'],
    [`  const reorderWorkspace = useCallback((workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => {\n    if (orderBy === 'updated') actions.setOrderBy('manual', activeSessionOrders)\n    return insertWorkspaceBefore(workspaceId, beforeWorkspaceId)\n  }, [actions, activeSessionOrders, insertWorkspaceBefore, orderBy])\n`, ''],
    [`  const reorderWorkspace = useCallback(async (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => {\n    if (orderBy === 'updated') {\n      // Freeze the visible order before applying the drop, so the drop has the same meaning in Manual.\n      for (const [index, workspace] of recencyWorkspaces.entries()) {\n        await insertWorkspaceBefore(workspace.workspaceId, recencyWorkspaces[index + 1]?.workspaceId)\n      }\n      actions.setOrderBy('manual', activeSessionOrders)\n    }\n    return insertWorkspaceBefore(workspaceId, beforeWorkspaceId)\n  }, [actions, activeSessionOrders, insertWorkspaceBefore, orderBy, recencyWorkspaces])\n`, ''],
    [`  const reorderWorkspace = useCallback(async (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => {\n    if (orderBy === 'updated') {\n      const desired = workspaceOrderAfterDrop(recencyWorkspaces, workspaceId, beforeWorkspaceId)\n      try {\n        await applyWorkspaceOrder(desired, insertWorkspaceBefore)\n      } catch (error) {\n        try { await applyWorkspaceOrder(storedWorkspaces, insertWorkspaceBefore) } catch (rollbackError) {\n          console.warn('Workspace order rollback failed:', rollbackError)\n        }\n        throw error\n      }\n      actions.setOrderBy('manual', activeSessionOrders)\n      return\n    }\n    return insertWorkspaceBefore(workspaceId, beforeWorkspaceId)\n  }, [actions, activeSessionOrders, insertWorkspaceBefore, orderBy, recencyWorkspaces, storedWorkspaces])\n`, ''],
    ['insertWorkspaceBefore={reorderWorkspace}', 'insertWorkspaceBefore={insertWorkspaceBefore}'],
  ]) source = source.replace(after, before)
  writeFileSync(browser, source)

  const bundle = join(packageRoot, 'lib/client.js')
  let text = readFileSync(bundle, 'utf8')
  const helperStart = text.indexOf('}function orderWorkspacesByRecency(')
  if (helperStart >= 0) {
    const helperEnd = text.indexOf('function reconcileManualOrder(', helperStart)
    assert.ok(helperEnd > helperStart, 'patched bundle helper must have an end anchor')
    text = `${text.slice(0, helperStart)}}${text.slice(helperEnd)}`
  }
  for (const [after, before] of [
    ['const recencyWorkspaces=(0,react.useMemo)(()=>orderBy===`updated`?orderWorkspacesByRecency(workspaces,list.byId):workspaces,[list.byId,orderBy,workspaces]);const orderedWorkspaces=(0,react.useMemo)(()=>recencyWorkspaces.map',
      'const orderedWorkspaces=(0,react.useMemo)(()=>workspaces.map'],
    ['[currentBlank,list.byId,orderBy,orderState,sessionOrderByAccount,recencyWorkspaces])',
      '[currentBlank,list.byId,orderBy,orderState,sessionOrderByAccount,workspaces])'],
    ['const reorderWorkspace=(0,react.useCallback)((workspaceId,beforeWorkspaceId)=>{if(orderBy===`updated`)actions.setOrderBy(`manual`,activeSessionOrders);return insertWorkspaceBefore(workspaceId,beforeWorkspaceId)},[actions,activeSessionOrders,insertWorkspaceBefore,orderBy]);', ''],
    ['const reorderWorkspace=(0,react.useCallback)(async(workspaceId,beforeWorkspaceId)=>{if(orderBy===`updated`){for(const[index,workspace]of recencyWorkspaces.entries())await insertWorkspaceBefore(workspace.workspaceId,recencyWorkspaces[index+1]?.workspaceId);actions.setOrderBy(`manual`,activeSessionOrders)}return insertWorkspaceBefore(workspaceId,beforeWorkspaceId)},[actions,activeSessionOrders,insertWorkspaceBefore,orderBy,recencyWorkspaces]);', ''],
    ['const reorderWorkspace=(0,react.useCallback)(async(workspaceId,beforeWorkspaceId)=>{if(orderBy===`updated`){const desired=workspaceOrderAfterDrop(recencyWorkspaces,workspaceId,beforeWorkspaceId);try{await applyWorkspaceOrder(desired,insertWorkspaceBefore)}catch(error){try{await applyWorkspaceOrder(storedWorkspaces,insertWorkspaceBefore)}catch(rollbackError){console.warn(`Workspace order rollback failed:`,rollbackError)}throw error}actions.setOrderBy(`manual`,activeSessionOrders);return}return insertWorkspaceBefore(workspaceId,beforeWorkspaceId)},[actions,activeSessionOrders,insertWorkspaceBefore,orderBy,recencyWorkspaces,storedWorkspaces]);', ''],
    ['insertWorkspaceBefore:reorderWorkspace,revealSessionId,onSessionRevealed:acknowledgeSessionReveal',
      'insertWorkspaceBefore,revealSessionId,onSessionRevealed:acknowledgeSessionReveal'],
  ]) text = text.replace(after, before)
  writeFileSync(bundle, text)
}

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.workspace-order-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  cpSync(join(repo, 'runtime', PACKAGE), join(runtime, PACKAGE), { recursive: true })
  restorePristine(runtime)
  return runtime
}

function patched(t) {
  const runtime = stage(t)
  patchWorkspaceActivityOrder(runtime)
  return runtime
}

async function recencyModule(runtime) {
  const path = join(runtime, PACKAGE, 'src/client/workspace-recency.js')
  return import(`${pathToFileURL(path).href}?case=${++importSeq}`)
}

function workspace(id, sessionIds = [], path = `/${id}`) {
  return { workspaceId: id, sessionIds, path }
}

test('Workspace recency uses the newest known member timestamp', async (t) => {
  const runtime = patched(t)
  const { orderWorkspacesByRecency } = await recencyModule(runtime)
  const workspaces = [workspace('a', ['a-old', 'a-new']), workspace('b', ['b-mid'])]
  const summaries = {
    'a-old': { updatedAt: 100 },
    'a-new': { updatedAt: 300 },
    'b-mid': { updatedAt: 250 },
  }
  assert.deepEqual(orderWorkspacesByRecency(workspaces, summaries).map(row => row.workspaceId), ['a', 'b'])
})

test('blank Sessions do not promote a Workspace before a prompt', async (t) => {
  const runtime = patched(t)
  const { orderWorkspacesByRecency } = await recencyModule(runtime)
  const workspaces = [
    workspace('blank', ['blank-session']),
    workspace('active', ['active-session']),
    workspace('mixed', ['old-prompt', 'new-blank']),
  ]
  const summaries = {
    'blank-session': { updatedAt: 900, blank: true },
    'active-session': { updatedAt: 100 },
    'old-prompt': { updatedAt: 200 },
    'new-blank': { updatedAt: 950, blank: true },
  }
  assert.deepEqual(
    orderWorkspacesByRecency(workspaces, summaries).map(row => row.workspaceId),
    ['mixed', 'active', 'blank'],
  )
})

test('drop mutations produce the desired three-Workspace order', async (t) => {
  const runtime = patched(t)
  const { workspaceOrderAfterDrop, applyWorkspaceOrder } = await recencyModule(runtime)
  const visible = [workspace('c'), workspace('b'), workspace('a')]
  const desired = workspaceOrderAfterDrop(visible, 'a', 'c')
  assert.deepEqual(desired.map(row => row.workspaceId), ['a', 'c', 'b'])
  const host = [workspace('a'), workspace('b'), workspace('c')]
  const insertBefore = async (workspaceId, beforeWorkspaceId) => {
    const source = host.findIndex(row => row.workspaceId === workspaceId)
    assert.ok(source >= 0, `missing source ${workspaceId}`)
    const [moved] = host.splice(source, 1)
    const anchor = beforeWorkspaceId === undefined ? host.length : host.findIndex(row => row.workspaceId === beforeWorkspaceId)
    assert.ok(anchor >= 0, `missing anchor ${beforeWorkspaceId}`)
    host.splice(anchor, 0, moved)
  }
  await applyWorkspaceOrder(desired, insertBefore)
  assert.deepEqual(host.map(row => row.workspaceId), ['a', 'c', 'b'])
})

test('failed drop mutations can restore the original Host order', async (t) => {
  const runtime = patched(t)
  const { applyWorkspaceOrder } = await recencyModule(runtime)
  const original = [workspace('a'), workspace('b'), workspace('c')]
  const desired = [workspace('c'), workspace('b'), workspace('a')]
  const host = [...original]
  const insertBefore = async (workspaceId, beforeWorkspaceId) => {
    const source = host.findIndex(row => row.workspaceId === workspaceId)
    const [moved] = host.splice(source, 1)
    const anchor = beforeWorkspaceId === undefined ? host.length : host.findIndex(row => row.workspaceId === beforeWorkspaceId)
    host.splice(anchor, 0, moved)
  }
  await applyWorkspaceOrder(desired, insertBefore)
  assert.deepEqual(host.map(row => row.workspaceId), ['c', 'b', 'a'])
  await applyWorkspaceOrder(original, insertBefore)
  assert.deepEqual(host.map(row => row.workspaceId), ['a', 'b', 'c'])
})

test('zero ranks and equal ranks retain incoming Host order', async (t) => {
  const runtime = patched(t)
  const { orderWorkspacesByRecency } = await recencyModule(runtime)
  const workspaces = [
    workspace('empty'), workspace('active', ['active-session']), workspace('unknown', ['missing']),
    workspace('tied-a', ['tied-a-session']), workspace('tied-b', ['tied-b-session']),
  ]
  const summaries = {
    'active-session': { updatedAt: 400 },
    'tied-a-session': { updatedAt: 200 },
    'tied-b-session': { updatedAt: 200 },
  }
  assert.deepEqual(
    orderWorkspacesByRecency(workspaces, summaries).map(row => row.workspaceId),
    ['active', 'tied-a', 'tied-b', 'empty', 'unknown'],
  )
  assert.deepEqual(
    orderWorkspacesByRecency(workspaces.slice(2), summaries).map(row => row.workspaceId),
    ['tied-a', 'tied-b', 'unknown'],
  )
})

test('archived members count and ranking does not mutate inputs', async (t) => {
  const runtime = patched(t)
  const { orderWorkspacesByRecency } = await recencyModule(runtime)
  const workspaces = [workspace('ordinary', ['ordinary-session']), workspace('archived', ['archived-session'])]
  const summaries = { 'ordinary-session': { updatedAt: 100 }, 'archived-session': { updatedAt: 900 } }
  const originalWorkspaces = structuredClone(workspaces)
  const originalSummaries = structuredClone(summaries)
  const ranked = orderWorkspacesByRecency(workspaces, summaries)
  assert.deepEqual(ranked.map(row => row.workspaceId), ['archived', 'ordinary'])
  assert.deepEqual(workspaces, originalWorkspaces)
  assert.deepEqual(summaries, originalSummaries)
  assert.notEqual(ranked, workspaces)
})

test('sibling recency order changes without changing parent paths', async (t) => {
  const runtime = patched(t)
  const { orderWorkspacesByRecency } = await recencyModule(runtime)
  const workspaces = [
    workspace('parent', ['parent-session'], '/parent'),
    workspace('child-a', ['child-a-session'], '/parent/a'),
    workspace('child-b', ['child-b-session'], '/parent/b'),
    workspace('other', [], '/other'),
  ]
  const summaries = {
    'parent-session': { updatedAt: 100 },
    'child-a-session': { updatedAt: 200 },
    'child-b-session': { updatedAt: 300 },
  }
  const ranked = orderWorkspacesByRecency(workspaces, summaries)
  assert.deepEqual(ranked.map(row => row.workspaceId), ['child-b', 'child-a', 'parent', 'other'])
  const siblings = ranked.filter(row => row.path.startsWith('/parent/'))
  assert.deepEqual(siblings.map(row => row.workspaceId), ['child-b', 'child-a'])
  assert.equal(ranked.find(row => row.workspaceId === 'child-a').path, '/parent/a')
  assert.equal(ranked.find(row => row.workspaceId === 'child-b').path, '/parent/b')
})

test('patch integrates recency and Manual dragging into source and shipped bundle', (t) => {
  const runtime = patched(t)
  const browser = readFileSync(join(runtime, PACKAGE, 'src/client/rows/WorkspaceBrowser.tsx'), 'utf8')
  assert.match(browser, /orderWorkspacesByRecency\(workspaces, list\.byId\)/)
  assert.match(browser, /actions\.setOrderBy\('manual', activeSessionOrders\)/)
  assert.match(browser, /insertWorkspaceBefore=\{reorderWorkspace\}/)
  const bundle = readFileSync(join(runtime, PACKAGE, 'lib/client.js'), 'utf8')
  assert.ok(bundle.includes('function orderWorkspacesByRecency('), 'bundle must contain the ranking helper')
  assert.ok(bundle.includes('orderWorkspacesByRecency(workspaces,list.byId)'), 'bundle must rank Workspaces before Session mapping')
  assert.ok(bundle.includes('actions.setOrderBy(`manual`,activeSessionOrders)'), 'bundle must select Manual for Workspace drags')
  assert.ok(bundle.includes('insertWorkspaceBefore:reorderWorkspace'), 'bundle must use the Manual drag wrapper')
})

test('Workspace activity patch is idempotent', (t) => {
  const runtime = patched(t)
  const files = ['src/client/workspace-recency.js', 'src/client/rows/WorkspaceBrowser.tsx', 'lib/client.js']
  const once = Object.fromEntries(files.map(file => [file, readFileSync(join(runtime, PACKAGE, file), 'utf8')]))
  patchWorkspaceActivityOrder(runtime)
  for (const file of files) assert.equal(readFileSync(join(runtime, PACKAGE, file), 'utf8'), once[file])
})

test('Workspace activity patch rejects changed source anchors without partial writes', (t) => {
  const runtime = stage(t)
  const browser = join(runtime, PACKAGE, 'src/client/rows/WorkspaceBrowser.tsx')
  const original = readFileSync(browser, 'utf8')
  writeFileSync(browser, original.replace(
    'const orderedWorkspaces = useMemo(() => workspaces.map',
    'const orderedWorkspaces = changedWorkspaceProjection',
  ))
  assert.throws(() => patchWorkspaceActivityOrder(runtime), /workspace activity order .* anchor/)
  writeFileSync(browser, original)
  const bundle = join(runtime, PACKAGE, 'lib/client.js')
  writeFileSync(bundle, readFileSync(bundle, 'utf8').replace('function reconcileManualOrder', 'function changedReconcileManualOrder'))
  assert.throws(() => patchWorkspaceActivityOrder(runtime), /workspace activity order .* anchor/)
})

test('Workspace activity patch rejects a changed drag anchor', (t) => {
  const runtime = stage(t)
  const browser = join(runtime, PACKAGE, 'src/client/rows/WorkspaceBrowser.tsx')
  writeFileSync(browser, readFileSync(browser, 'utf8').replace(
    'insertWorkspaceBefore={insertWorkspaceBefore}',
    'insertWorkspaceBefore={changedWorkspaceMutation}',
  ))
  assert.throws(() => patchWorkspaceActivityOrder(runtime), /workspace activity order .* anchor/)
})

test('Workspace activity patch rejects foreign recency code', (t) => {
  const runtime = stage(t)
  const bundle = join(runtime, PACKAGE, 'lib/client.js')
  writeFileSync(bundle, readFileSync(bundle, 'utf8').replace(
    'function reconcileManualOrder(',
    'function orderWorkspacesByRecency(){return []}function reconcileManualOrder(',
  ))
  assert.throws(() => patchWorkspaceActivityOrder(runtime), /workspace activity order/)
})

test('Workspace activity patch CLI reports drift without a stack trace or partial writes', (t) => {
  const runtime = stage(t)
  const browser = join(runtime, PACKAGE, 'src/client/rows/WorkspaceBrowser.tsx')
  const bundle = join(runtime, PACKAGE, 'lib/client.js')
  const originalBundle = readFileSync(bundle, 'utf8')
  writeFileSync(browser, readFileSync(browser, 'utf8').replace(
    'const orderedWorkspaces = useMemo(() => workspaces.map',
    'const orderedWorkspaces = changedWorkspaceProjection',
  ))
  const result = spawnSync(process.execPath, [join(repo, 'scripts/patch-workspace-activity-order.mjs'), runtime], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /workspace activity order .* anchor/)
  assert.doesNotMatch(result.stderr, /\n\s+at\s/)
  assert.equal(existsSync(join(runtime, PACKAGE, 'src/client/workspace-recency.js')), false)
  assert.equal(readFileSync(bundle, 'utf8'), originalBundle)
})
