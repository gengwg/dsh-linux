import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
const EXPECTED = {
  'src/client/rows/WorkspaceBrowser.tsx': {
    pristine: 'f5f2a8dec1b759d785503054d2a51fbbb8fdf2f5899c27b99838feeb0d516f2e',
    patched: '5d2b276e050269db12d02ee29d78baa12b676206806d734f4c15392683b78347',
  },
  'lib/client.js': {
    pristine: '72586b2d0f3f15abe8565846eea854ba69efc78662b6bbc2f05e1b385b3340ce',
    patched: '6f30139d951a085a8166dc9319ee830a0877e1d7fcbac877d576bdec10661871',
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
    if (beforeHash === expected.patched) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine) {
      throw new Error(`${relative}: workspace activity order content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (sha256(updated) !== expected.patched) {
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
      "} from '../tree.ts'\nimport { orderWorkspacesByRecency } from '../workspace-recency.js'\nimport { ProjectRowItem",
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
        `  ]), [orderedFlatSessionIds, orderedUngroupedSessionIds, orderedWorkspaces])\n  const reorderWorkspace = useCallback(async (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => {\n    if (orderBy === 'updated') {\n      // Freeze the visible order before applying the drop, so the drop has the same meaning in Manual.\n      for (const [index, workspace] of recencyWorkspaces.entries()) {\n        await insertWorkspaceBefore(workspace.workspaceId, recencyWorkspaces[index + 1]?.workspaceId)\n      }\n      actions.setOrderBy('manual', activeSessionOrders)\n    }\n    return insertWorkspaceBefore(workspaceId, beforeWorkspaceId)\n  }, [actions, activeSessionOrders, insertWorkspaceBefore, orderBy, recencyWorkspaces])\n  useEffect(() => {`,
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
        `}function orderWorkspacesByRecency(workspaces,summaries){return workspaces.map((workspace,index)=>({workspace,index,rank:workspace.sessionIds.reduce((latest,id)=>{const summary=summaries[id];return summary?.blank===true?latest:Math.max(latest,summary?.updatedAt??0)},0)})).sort((a,b)=>b.rank-a.rank||a.index-b.index).map(({workspace})=>workspace)}function reconcileManualOrder(`,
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
        'const activeSessionOrders=(0,react.useMemo)(()=>Object.fromEntries([...orderedWorkspaces.map(workspace=>[workspace.workspaceId,workspace.sessionIds]),[``,orderedUngroupedSessionIds],[FLAT_SESSION_ORDER_KEY,orderedFlatSessionIds]]),[orderedFlatSessionIds,orderedUngroupedSessionIds,orderedWorkspaces]);const reorderWorkspace=(0,react.useCallback)(async(workspaceId,beforeWorkspaceId)=>{if(orderBy===`updated`){for(const[index,workspace]of recencyWorkspaces.entries())await insertWorkspaceBefore(workspace.workspaceId,recencyWorkspaces[index+1]?.workspaceId);actions.setOrderBy(`manual`,activeSessionOrders)}return insertWorkspaceBefore(workspaceId,beforeWorkspaceId)},[actions,activeSessionOrders,insertWorkspaceBefore,orderBy,recencyWorkspaces]);(0,react.useEffect)(()=>{',
        file, 'bundle Manual drag wrapper')
    }
    text = replaceOnce(text,
      'insertWorkspaceBefore,revealSessionId,onSessionRevealed:acknowledgeSessionReveal',
      'insertWorkspaceBefore:reorderWorkspace,revealSessionId,onSessionRevealed:acknowledgeSessionReveal',
      file, 'bundle Manual drag binding')
    return text
  })

  for (const [path, text] of updates) writeFileSync(path, text)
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
