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

function replaceExact(text, after, before, label) {
  const count = text.split(after).length - 1
  assert.equal(count, 1, `${label}: expected exactly one restore anchor, found ${count}`)
  return text.replace(after, before)
}

function replaceOne(text, alternatives, label) {
  const matches = alternatives.filter(([after]) => text.includes(after))
  assert.equal(matches.length, 1, `${label}: expected exactly one restore anchor, found ${matches.length}`)
  const [after, before] = matches[0]
  return text.replace(after, before)
}

function restorePristine(runtime) {
  const packageRoot = join(runtime, PACKAGE)
  rmSync(join(packageRoot, 'src/client/workspace-recency.js'), { force: true })
  const browser = join(packageRoot, 'src/client/rows/WorkspaceBrowser.tsx')
  let source = readFileSync(browser, 'utf8')
  // Later local patches (Session moves, folded Workspace pending states) run
  // after this test's patch; strip their additions so the activity patch sees
  // the same pre-activity Workspace browser state.
  source = replaceExact(source, '      workspaceParents: parents,\n', '', 'folded Workspace parents')
  source = replaceExact(source,
    '    [list, workspaces, rowState, statuses, expandedGroups, parents, ungroupedSessionIds],',
    '    [list, workspaces, rowState, statuses, expandedGroups, ungroupedSessionIds],',
    'folded Workspace dependencies')
  source = replaceOne(source, [
    ["import { orderWorkspacesByRecency } from '../workspace-recency.js'\n", ''],
    ["import { applyWorkspaceOrder, orderWorkspacesByRecency, workspaceOrderAfterDrop } from '../workspace-recency.js'\n", ''],
  ], 'activity import')
  source = replaceExact(source,
    `  const recencyWorkspaces = useMemo(\n    () => orderBy === 'updated' ? orderWorkspacesByRecency(workspaces, list.byId) : workspaces,\n    [list.byId, orderBy, workspaces],\n  )\n  const orderedWorkspaces = useMemo(() => recencyWorkspaces.map((workspace) => {`,
    '  const orderedWorkspaces = useMemo(() => workspaces.map((workspace) => {',
    'activity recency projection')
  source = replaceExact(source,
    '[currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, recencyWorkspaces])',
    '[currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, workspaces])',
    'activity dependencies')
  source = replaceOne(source, [
    [`  const reorderWorkspace = useCallback((workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => {\n    if (orderBy === 'updated') actions.setOrderBy('manual', activeSessionOrders)\n    return insertWorkspaceBefore(workspaceId, beforeWorkspaceId)\n  }, [actions, activeSessionOrders, insertWorkspaceBefore, orderBy])\n`, ''],
    [`  const reorderWorkspace = useCallback(async (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => {\n    if (orderBy === 'updated') {\n      // Freeze the visible order before applying the drop, so the drop has the same meaning in Manual.\n      for (const [index, workspace] of recencyWorkspaces.entries()) {\n        await insertWorkspaceBefore(workspace.workspaceId, recencyWorkspaces[index + 1]?.workspaceId)\n      }\n      actions.setOrderBy('manual', activeSessionOrders)\n    }\n    return insertWorkspaceBefore(workspaceId, beforeWorkspaceId)\n  }, [actions, activeSessionOrders, insertWorkspaceBefore, orderBy, recencyWorkspaces])\n`, ''],
    [`  const reorderWorkspace = useCallback(async (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => {\n    if (orderBy === 'updated') {\n      const desired = workspaceOrderAfterDrop(recencyWorkspaces, workspaceId, beforeWorkspaceId)\n      try {\n        await applyWorkspaceOrder(desired, insertWorkspaceBefore)\n      } catch (error) {\n        try { await applyWorkspaceOrder(storedWorkspaces, insertWorkspaceBefore) } catch (rollbackError) {\n          console.warn('Workspace order rollback failed:', rollbackError)\n        }\n        throw error\n      }\n      actions.setOrderBy('manual', activeSessionOrders)\n      return\n    }\n    return insertWorkspaceBefore(workspaceId, beforeWorkspaceId)\n  }, [actions, activeSessionOrders, insertWorkspaceBefore, orderBy, recencyWorkspaces, storedWorkspaces])\n`, ''],
  ], 'activity drag wrapper')
  source = replaceExact(source,
    'insertWorkspaceBefore={reorderWorkspace}',
    'insertWorkspaceBefore={insertWorkspaceBefore}',
    'activity drag binding')
  writeFileSync(browser, source)

  const bundle = join(packageRoot, 'lib/client.js')
  let text = readFileSync(bundle, 'utf8')
  text = replaceExact(text,
    'const groups=(0,react.useMemo)(()=>deriveGroups(list,workspaces,rowState,statuses,{expandedGroups,ungroupedOrder:ungroupedSessionIds,workspaceParents:parents}),[list,workspaces,rowState,statuses,expandedGroups,parents,ungroupedSessionIds]);',
    'const groups=(0,react.useMemo)(()=>deriveGroups(list,workspaces,rowState,statuses,{expandedGroups,ungroupedOrder:ungroupedSessionIds}),[list,workspaces,rowState,statuses,expandedGroups,ungroupedSessionIds]);',
    'folded Workspace bundle dependencies')
  text = replaceExact(text,
    'const PENDING_INTERACTION_RANK={approval:0,"plan-review":1,question:2};function strongerPendingInteraction(current,next){if(current===void 0)return next;if(next===void 0)return current;return PENDING_INTERACTION_RANK[next]<PENDING_INTERACTION_RANK[current]?next:current}function groupPendingInteraction(members,statuses,archived){let pending;for(const session of members){if(archived.has(session.id))continue;const kind=visiblePendingKind(statuses.get(session.id)?.pendingInteraction?.kind);if(kind!==void 0)pending=strongerPendingInteraction(pending,kind)}return pending}',
    '',
    'folded Workspace bundle helpers')
  text = replaceExact(text,
    'function deriveGroups(list,workspaces,rowState,statuses,view){const archived=new Set(rowState.archivedSessionIds);const pinned=new Set(rowState.pinnedSessionIds);const expandedGroups=new Set(view.expandedGroups);const current=currentRowSessionId(list);const currentGroup=current===void 0?void 0:owningGroupKey(workspaces,current);const groups=[];for(const g of groupByWorkspace(list,workspaces,archived,rowState.archivedFilter,view.ungroupedOrder)){const expanded=expandedGroups.has(g.key);const members=sectionMembers(g.sessions,pinned,archived);const pendingInteraction=groupPendingInteraction(members,statuses,archived);groups.push({key:g.key,workspaceId:g.workspaceId,cwd:g.cwd,createdAt:g.createdAt,label:g.label,sessionCount:g.sessions.length,expanded,containsCurrent:g.key===currentGroup,...pendingInteraction===void 0?{}:{pendingInteraction},sessions:expanded?members.map(session=>sessionNode(session,list,statuses,pinned,archived)):[]})}if(view.workspaceParents!==void 0){const byKey=new Map(groups.map(group=>[group.key,group]));for(const group of groups){if(group.pendingInteraction===void 0)continue;const seen=new Set([group.key]);let pending=group.pendingInteraction;for(let owner=view.workspaceParents.get(group.key);owner!==void 0&&!seen.has(owner);owner=view.workspaceParents.get(owner)){seen.add(owner);const parent=byKey.get(owner);if(parent===void 0)continue;pending=strongerPendingInteraction(parent.pendingInteraction,pending);if(pending===void 0)break;parent.pendingInteraction=pending}}}return groups}',
    'function deriveGroups(list,workspaces,rowState,statuses,view){const archived=new Set(rowState.archivedSessionIds);const pinned=new Set(rowState.pinnedSessionIds);const expandedGroups=new Set(view.expandedGroups);const current=currentRowSessionId(list);const currentGroup=current===void 0?void 0:owningGroupKey(workspaces,current);const groups=[];for(const g of groupByWorkspace(list,workspaces,archived,rowState.archivedFilter,view.ungroupedOrder)){const expanded=expandedGroups.has(g.key);groups.push({key:g.key,workspaceId:g.workspaceId,cwd:g.cwd,createdAt:g.createdAt,label:g.label,sessionCount:g.sessions.length,expanded,containsCurrent:g.key===currentGroup,sessions:expanded?sectionMembers(g.sessions,pinned,archived).map(session=>sessionNode(session,list,statuses,pinned,archived)):[]})}return groups}',
    'folded Workspace bundle deriveGroups')
  text = replaceExact(text,
    'function pendingStatus(kind,t){switch(kind){case`approval`:return{state:`warning`,label:t(`status.waitingApproval`),trailingLabel:t(`status.compact.approval`)};case`plan-review`:return{state:`warning`,label:t(`status.planReview`),trailingLabel:t(`status.compact.planReview`)};case`question`:return{state:`warning`,label:t(`status.waitingAnswer`),trailingLabel:t(`status.compact.answer`)};default:return assertNever(kind)}}',
    '',
    'folded Workspace bundle pendingStatus')
  text = replaceExact(text,
    'const pending=node.pendingInteraction===void 0?void 0:pendingStatus(node.pendingInteraction,t);const completion=',
    'let pending;switch(node.pendingInteraction){case`approval`:pending={state:`warning`,label:t(`status.waitingApproval`),trailingLabel:t(`status.compact.approval`)};break;case`plan-review`:pending={state:`warning`,label:t(`status.planReview`),trailingLabel:t(`status.compact.planReview`)};break;case`question`:pending={state:`warning`,label:t(`status.waitingAnswer`),trailingLabel:t(`status.compact.answer`)};break;case void 0:break;default:return assertNever(node.pendingInteraction)}const completion=',
    'folded Workspace bundle session status')
  text = replaceExact(text,
    'const active=containsCurrentDescendant||group.expanded&&group.containsCurrent;const pending=!row.expanded&&row.pendingInteraction!==void 0?pendingStatus(row.pendingInteraction,t):void 0;const menuOpener=',
    'const active=containsCurrentDescendant||group.expanded&&group.containsCurrent;const menuOpener=',
    'folded Workspace bundle row status')
  text = replaceExact(text,
    'pending!==void 0&&(0,react_jsx_runtime.jsxs)(`span`,{className:Rows_module_css_default.rowResting,role:`img`,"aria-label":pending.label,title:pending.label,children:[(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.StateDot,{state:pending.state}),(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.time,children:pending.trailingLabel})]}),',
    '',
    'folded Workspace bundle row markup')
  const helperStart = text.indexOf('}function orderWorkspacesByRecency(')
  if (helperStart >= 0) {
    const helperEnd = text.indexOf('function reconcileManualOrder(', helperStart)
    assert.ok(helperEnd > helperStart, 'patched bundle helper must have an end anchor')
    text = `${text.slice(0, helperStart)}}${text.slice(helperEnd)}`
  }
  text = replaceOne(text, [
    ['const recencyWorkspaces=(0,react.useMemo)(()=>orderBy===`updated`?orderWorkspacesByRecency(workspaces,list.byId):workspaces,[list.byId,orderBy,workspaces]);const orderedWorkspaces=(0,react.useMemo)(()=>recencyWorkspaces.map',
      'const orderedWorkspaces=(0,react.useMemo)(()=>workspaces.map'],
  ], 'activity bundle recency projection')
  text = replaceExact(text,
    '[currentBlank,list.byId,orderBy,orderState,sessionOrderByAccount,recencyWorkspaces])',
    '[currentBlank,list.byId,orderBy,orderState,sessionOrderByAccount,workspaces])',
    'activity bundle dependencies')
  text = replaceOne(text, [
    ['const reorderWorkspace=(0,react.useCallback)((workspaceId,beforeWorkspaceId)=>{if(orderBy===`updated`)actions.setOrderBy(`manual`,activeSessionOrders);return insertWorkspaceBefore(workspaceId,beforeWorkspaceId)},[actions,activeSessionOrders,insertWorkspaceBefore,orderBy]);', ''],
    ['const reorderWorkspace=(0,react.useCallback)(async(workspaceId,beforeWorkspaceId)=>{if(orderBy===`updated`){for(const[index,workspace]of recencyWorkspaces.entries())await insertWorkspaceBefore(workspace.workspaceId,recencyWorkspaces[index+1]?.workspaceId);actions.setOrderBy(`manual`,activeSessionOrders)}return insertWorkspaceBefore(workspaceId,beforeWorkspaceId)},[actions,activeSessionOrders,insertWorkspaceBefore,orderBy,recencyWorkspaces]);', ''],
    ['const reorderWorkspace=(0,react.useCallback)(async(workspaceId,beforeWorkspaceId)=>{if(orderBy===`updated`){const desired=workspaceOrderAfterDrop(recencyWorkspaces,workspaceId,beforeWorkspaceId);try{await applyWorkspaceOrder(desired,insertWorkspaceBefore)}catch(error){try{await applyWorkspaceOrder(storedWorkspaces,insertWorkspaceBefore)}catch(rollbackError){console.warn(`Workspace order rollback failed:`,rollbackError)}throw error}actions.setOrderBy(`manual`,activeSessionOrders);return}return insertWorkspaceBefore(workspaceId,beforeWorkspaceId)},[actions,activeSessionOrders,insertWorkspaceBefore,orderBy,recencyWorkspaces,storedWorkspaces]);', ''],
  ], 'activity bundle drag wrapper')
  const activityBinding = 'insertWorkspaceBefore:reorderWorkspace,revealSessionId,onSessionRevealed:acknowledgeSessionReveal'
  const sessionMoveBinding = 'insertWorkspaceBefore:reorderWorkspace,moveSessionToWorkspace,revealSessionId,onSessionRevealed:acknowledgeSessionReveal'
  if (text.includes(activityBinding)) {
    text = replaceExact(text, activityBinding, 'insertWorkspaceBefore,revealSessionId,onSessionRevealed:acknowledgeSessionReveal', 'activity bundle drag binding')
  } else {
    assert.ok(text.includes(sessionMoveBinding), 'activity bundle drag binding anchor not found')
  }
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
