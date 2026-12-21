import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commitRuntimeUpdates } from './patch-session-workspace-move.mjs'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
const EXPECTED = {
  // Hash allowlists: intermediate holds states produced before the Session move
  // patch and patched holds outputs, including later local UI patches; both
  // lists must be regenerated whenever the Workspace UI patch chain changes,
  // or the patch fails hard on drift.
  'src/client/rows/WorkspaceBrowser.tsx': {
    pristine: 'f5f2a8dec1b759d785503054d2a51fbbb8fdf2f5899c27b99838feeb0d516f2e',
    intermediate: ['54d476272453427043ada14b8ff444e80ccc2c9a466abc74113ffb298aaaacfc', '9769b4d4ac80f35f31aa2d9c51aaa2e7d9cd35ff0c47e323d22ae3007858869b', '7b7b0024fe8afa4a6c37297fcdf29aef83a3827509b284d50eca9535211a3706'],
    patched: ['86feef8bd99d98b8c9adb6ac7bfe6e32b872b95165b39b16d2eaf931d39b45b0', 'fb15a56fde4fe9c04c6489d6a94d6b6491805b9654c4d7f348b3a61baa5d1652', '7c4962b88c1320f5919cf73ee3cc4384b4698b99b5505dae99ce9d7dadbc626e', 'ed871ce3a325a0a56adac96fe6e33157a2c6b8b87a15221fd529fd5192dc15f6', 'c3ab34a7b4952c8f25e03782fbce6a16b065e7f8d85e36aef0e9ae7e9c509e25'],
  },
  'lib/client.js': {
    pristine: '72586b2d0f3f15abe8565846eea854ba69efc78662b6bbc2f05e1b385b3340ce',
    intermediate: ['2d251f3409b20a1cbadec50a212c844cb2d33f4e10d41560c84736202905d132', 'bb0eafc508f04a909e01f874a449e13ca91d06b29b0c4bd48db444fe44cea71f', '5abeaf570b2dd522141c8b9c5331ac5a6cb951f488a4b38feea2c68560d75d09', 'ca79cf03eaa042586716a5c1ca8498e6c33b0a56f5fd2f58aca9d6ca288c7fb7'],
    patched: ['bfe147a8ddff478332dae87a20d95b5780e0c5d51bc8e3de10235d99f7c6dc73', 'f785edf4a90648b34c07bc5c83eb225f8127568e0a03a3adfd3c90865e729aa6', '5a777ae1ff72b258e050cbe4e332a147873331ed4e6a3ba076a3470cc76abda1', '959f86f27041ab5a8f5f83543a2c5398f1c3c3cef27faefc11307ca117baafee', '8ba40cd6d77c23b374e8bfd04a4f941aeba01c9a0e946ed3f19688a0cde42f15', 'c37f44f0741045f1450b44ed3b466d92b9f242b0ca12c460858214b929016b46'],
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
    if (beforeHash !== expected.pristine && !expected.intermediate.includes(beforeHash) && !expected.previous?.includes(beforeHash)) {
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
