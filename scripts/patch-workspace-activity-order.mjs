import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commitRuntimeUpdates } from './patch-session-workspace-move.mjs'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
const EXPECTED = {
  // patched holds this patch's output and the later local UI patches' outputs;
  // regenerate both whenever the Workspace UI patch chain changes, or the
  // patch fails hard on drift.
  'src/client/rows/WorkspaceBrowser.tsx': {
    pristine: '01206d2b2fd20c9e5e469bd71bad94a9488e3af342507539536997edd347a4e4',
    patched: ['2bbb6e425ce99ec0679c7336103fbf085f64ec14f75ef0c5cc651a266ce63a8f', '49998a6501452f97f3c14889aeba6cf66d43e843f643866b8a30d7a1210547cf', '18bc90bb4e0e4375d5ac01d075fc1eb1a98a1ff6e8a92b551a6ba8e058328adb'],
  },
  'lib/client.js': {
    pristine: 'd101ea70769432e33c76cf24d3d6592d712356b53fdfe313ae06e185309661fc',
    patched: ['9ee71e2f01e001822577efac676b39cb4abe1ac618579ff617b9f00427c73454', '2ae5407fef980563c157356801f582946a771c7c4e5a20a56956383fac32d5c6', 'e4c9461469c06e293d4f9b51f61892e159c7ea9c64be2d6c6f3b143a073b8b7a'],
  },
}
const sha256 = text => createHash('sha256').update(text).digest('hex')

const HELPER = `/**
 * Order Workspaces by their newest known Session prompt/steer timestamp.
 * Empty and unknown members rank zero; ties retain the incoming Host order.
 * @param {readonly import('@deepseek-ai/dsh-api-workspace-controller/client').WorkspaceView[]} workspaces
 * @param {import('@deepseek-ai/dsh-api-session-controller/client').SessionListState['byId']} summaries
 * @returns {import('@deepseek-ai/dsh-api-workspace-controller/client').WorkspaceView[]}
 */
export function orderWorkspacesByRecency(workspaces, summaries) {
  return workspaces.map((workspace, index) => ({
    workspace,
    index,
    rank: workspace.sessionIds.reduce((latest, id) => {
      const summary = summaries[id]
      return summary?.blank === true ? latest : Math.max(latest, summary?.updatedAt ?? 0)
    }, 0),
  }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map(({ workspace }) => workspace)
}

/** Compute the complete Workspace order after one insertBefore-style drop. */
export function workspaceOrderAfterDrop(workspaces, workspaceId, beforeWorkspaceId) {
  const source = workspaces.find(workspace => workspace.workspaceId === workspaceId)
  if (source === undefined) throw new Error('workspace-not-found')
  const remaining = workspaces.filter(workspace => workspace.workspaceId !== workspaceId)
  const anchor = beforeWorkspaceId === undefined
    ? remaining.length
    : remaining.findIndex(workspace => workspace.workspaceId === beforeWorkspaceId)
  if (anchor < 0) throw new Error('workspace-not-found')
  return [...remaining.slice(0, anchor), source, ...remaining.slice(anchor)]
}

/** Apply a complete order from last to first so every anchor remains meaningful. */
export async function applyWorkspaceOrder(workspaces, insertWorkspaceBefore) {
  for (let index = workspaces.length - 1; index >= 0; index--) {
    await insertWorkspaceBefore(workspaces[index].workspaceId, workspaces[index + 1]?.workspaceId)
  }
}
`

function replaceOnce(text, before, after, file, name) {
  const count = text.split(before).length - 1
  if (count === 1) return text.replace(before, after)
  if (count === 0 && text.includes(after)) return text
  throw new Error(`${file}: workspace activity order ${name} anchor did not match exactly once`)
}

/** Patch the published Workspace browser without replacing its navigation or Host operations. */
export function patchWorkspaceActivityOrder(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const updates = new Map()
  const edit = (relative, transform) => {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    const expected = EXPECTED[relative]
    const beforeHash = sha256(original)
    if (expected.patched.includes(beforeHash)) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine) {
      throw new Error(`${relative}: workspace activity order content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (!expected.patched.includes(sha256(updated))) {
      throw new Error(`${relative}: workspace activity order patched content hash mismatch`)
    }
    updates.set(path, updated)
  }

  const helperPath = join(packageRoot, 'src/client/workspace-recency.js')
  if (existsSync(helperPath) && readFileSync(helperPath, 'utf8') !== HELPER) {
    throw new Error('src/client/workspace-recency.js: workspace activity order helper differs from the expected local patch')
  }
  updates.set(helperPath, HELPER)

  edit('src/client/rows/WorkspaceBrowser.tsx', (text, file) => {
    text = replaceOnce(text,
      "} from '../tree.ts'\nimport { ProjectRowItem",
      "} from '../tree.ts'\nimport { applyWorkspaceOrder, orderWorkspacesByRecency, workspaceOrderAfterDrop } from '../workspace-recency.js'\nimport { ProjectRowItem",
      file, 'helper import')
    text = replaceOnce(text,
      '  const orderedWorkspaces = useMemo(() => workspaces.map((workspace) => {',
      `  const recencyWorkspaces = useMemo(\n    () => orderBy === 'updated' ? orderWorkspacesByRecency(workspaces, list.byId) : workspaces,\n    [list.byId, orderBy, workspaces],\n  )\n  const orderedWorkspaces = useMemo(() => recencyWorkspaces.map((workspace) => {`,
      file, 'recency projection')
    text = replaceOnce(text,
      '[currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, workspaces])',
      '[currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, recencyWorkspaces])',
      file, 'recency dependencies')
    if (!text.includes('const reorderWorkspace = useCallback')) {
      text = replaceOnce(text,
        '  ]), [orderedFlatSessionIds, orderedUngroupedSessionIds, orderedWorkspaces])\n  useEffect(() => {',
        `  ]), [orderedFlatSessionIds, orderedUngroupedSessionIds, orderedWorkspaces])\n  const reorderWorkspace = useCallback(async (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => {\n    if (orderBy === 'updated') {\n      const desired = workspaceOrderAfterDrop(recencyWorkspaces, workspaceId, beforeWorkspaceId)\n      try {\n        await applyWorkspaceOrder(desired, insertWorkspaceBefore)\n      } catch (error) {\n        try { await applyWorkspaceOrder(storedWorkspaces, insertWorkspaceBefore) } catch (rollbackError) {\n          console.warn('Workspace order rollback failed:', rollbackError)\n        }\n        throw error\n      }\n      actions.setOrderBy('manual', activeSessionOrders)\n      return\n    }\n    return insertWorkspaceBefore(workspaceId, beforeWorkspaceId)\n  }, [actions, activeSessionOrders, insertWorkspaceBefore, orderBy, recencyWorkspaces, storedWorkspaces])\n  useEffect(() => {`,
        file, 'Manual drag wrapper')
    }
    text = replaceOnce(text,
      'insertWorkspaceBefore={insertWorkspaceBefore}',
      'insertWorkspaceBefore={reorderWorkspace}',
      file, 'Manual drag binding')
    return text
  })

  edit('lib/client.js', (text, file) => {
    if (!text.includes('function orderWorkspacesByRecency(')) {
      text = replaceOnce(text,
        '}function reconcileManualOrder(',
        `}function orderWorkspacesByRecency(workspaces,summaries){return workspaces.map((workspace,index)=>({workspace,index,rank:workspace.sessionIds.reduce((latest,id)=>{const summary=summaries[id];return summary?.blank===true?latest:Math.max(latest,summary?.updatedAt??0)},0)})).sort((a,b)=>b.rank-a.rank||a.index-b.index).map(({workspace})=>workspace)}function workspaceOrderAfterDrop(workspaces,workspaceId,beforeWorkspaceId){const source=workspaces.find(workspace=>workspace.workspaceId===workspaceId);if(source===void 0)throw new Error(\`workspace-not-found\`);const remaining=workspaces.filter(workspace=>workspace.workspaceId!==workspaceId);const anchor=beforeWorkspaceId===void 0?remaining.length:remaining.findIndex(workspace=>workspace.workspaceId===beforeWorkspaceId);if(anchor<0)throw new Error(\`workspace-not-found\`);return[...remaining.slice(0,anchor),source,...remaining.slice(anchor)]}async function applyWorkspaceOrder(workspaces,insertWorkspaceBefore){for(let index=workspaces.length-1;index>=0;index--)await insertWorkspaceBefore(workspaces[index].workspaceId,workspaces[index+1]?.workspaceId)}function reconcileManualOrder(`,
        file, 'bundle helper')
    }
    text = replaceOnce(text,
      'const orderedWorkspaces=(0,react.useMemo)(()=>workspaces.map',
      'const recencyWorkspaces=(0,react.useMemo)(()=>orderBy===`updated`?orderWorkspacesByRecency(workspaces,list.byId):workspaces,[list.byId,orderBy,workspaces]);const orderedWorkspaces=(0,react.useMemo)(()=>recencyWorkspaces.map',
      file, 'bundle recency projection')
    text = replaceOnce(text,
      '[currentBlank,list.byId,orderBy,orderState,sessionOrderByAccount,workspaces])',
      '[currentBlank,list.byId,orderBy,orderState,sessionOrderByAccount,recencyWorkspaces])',
      file, 'bundle recency dependencies')
    if (!text.includes('const reorderWorkspace=(0,react.useCallback)')) {
      text = replaceOnce(text,
        'const activeSessionOrders=(0,react.useMemo)(()=>Object.fromEntries([...orderedWorkspaces.map(workspace=>[workspace.workspaceId,workspace.sessionIds]),[``,orderedUngroupedSessionIds],[FLAT_SESSION_ORDER_KEY,orderedFlatSessionIds]]),[orderedFlatSessionIds,orderedUngroupedSessionIds,orderedWorkspaces]);(0,react.useEffect)(()=>{',
        'const activeSessionOrders=(0,react.useMemo)(()=>Object.fromEntries([...orderedWorkspaces.map(workspace=>[workspace.workspaceId,workspace.sessionIds]),[``,orderedUngroupedSessionIds],[FLAT_SESSION_ORDER_KEY,orderedFlatSessionIds]]),[orderedFlatSessionIds,orderedUngroupedSessionIds,orderedWorkspaces]);const reorderWorkspace=(0,react.useCallback)(async(workspaceId,beforeWorkspaceId)=>{if(orderBy===`updated`){const desired=workspaceOrderAfterDrop(recencyWorkspaces,workspaceId,beforeWorkspaceId);try{await applyWorkspaceOrder(desired,insertWorkspaceBefore)}catch(error){try{await applyWorkspaceOrder(storedWorkspaces,insertWorkspaceBefore)}catch(rollbackError){console.warn(`Workspace order rollback failed:`,rollbackError)}throw error}actions.setOrderBy(`manual`,activeSessionOrders);return}return insertWorkspaceBefore(workspaceId,beforeWorkspaceId)},[actions,activeSessionOrders,insertWorkspaceBefore,orderBy,recencyWorkspaces,storedWorkspaces]);(0,react.useEffect)(()=>{',
        file, 'bundle Manual drag wrapper')
    }
    // The guard is intentional: the Session move patch runs after this patch and
    // adds moveSessionToWorkspace, so two exact bindings mark the upgraded states;
    // replaceOnce alone would treat the unpatched binding as already done.
    if (!text.includes('insertWorkspaceBefore:reorderWorkspace,revealSessionId,onSessionRevealed:acknowledgeSessionReveal')
      && !text.includes('insertWorkspaceBefore:reorderWorkspace,moveSessionToWorkspace,revealSessionId,onSessionRevealed:acknowledgeSessionReveal')) {
      text = replaceOnce(text,
        'insertWorkspaceBefore,revealSessionId,onSessionRevealed:acknowledgeSessionReveal',
        'insertWorkspaceBefore:reorderWorkspace,revealSessionId,onSessionRevealed:acknowledgeSessionReveal',
        file, 'bundle Manual drag binding')
    }
    return text
  })

  commitRuntimeUpdates(updates)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  try {
    patchWorkspaceActivityOrder(runtimeRoot)
    console.log(`Patched Workspace activity ordering in ${runtimeRoot}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
