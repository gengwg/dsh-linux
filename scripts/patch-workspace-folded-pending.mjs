import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
// Inputs are the shipped release or the output of the earlier Workspace UI
// patches (activity ordering, then Session moves). patched is this patch's
// final state, so rerunning any earlier patch or this one stays idempotent.
const EXPECTED = {
  'src/client/tree.ts': { before: '9a47b8eb06c8d8d54c2189ba304498553ce5a3d0e26d7c2177cef878e976a95a', patched: '090c624dba52a73704a92ee48d57a7e38e189ad2a853a60a5783c81270a5b4b0' },
  'src/client/rows/WorkspaceBrowser.tsx': { before: '49998a6501452f97f3c14889aeba6cf66d43e843f643866b8a30d7a1210547cf', patched: '18bc90bb4e0e4375d5ac01d075fc1eb1a98a1ff6e8a92b551a6ba8e058328adb' },
  'src/client/rows/Rows.tsx': { before: 'b53b649e8dc000c266eec56b277f6cb7c2cfa476542f9ce9a3141db7f9535021', patched: '921138d6a09e70bcf0c191263bad07c0165623e762151c5ff0c8a52dc98c7272' },
  'lib/client.js': { before: '2ae5407fef980563c157356801f582946a771c7c4e5a20a56956383fac32d5c6', patched: 'e4c9461469c06e293d4f9b51f61892e159c7ea9c64be2d6c6f3b143a073b8b7a' },
  'lib/types/client/tree.d.ts': { before: '8f6e6885852e6d2f842bedbfc5211fa480f4c431f045d7ca53bd6fde1aff583a', patched: '6e81a610d14f19ba1d1f3ecb7faf4cc561eec313a927bb0bc1df44ec4721a186' },
}
const sha256 = text => createHash('sha256').update(text).digest('hex')

function replaceOnce(text, before, after, file, name) {
  const count = text.split(before).length - 1
  if (count !== 1) throw new Error(`${file}: folded workspace pending ${name} anchor did not match exactly once`)
  return text.replace(before, after)
}

function patchTreeSource(text, file) {
  text = replaceOnce(text,
    `  /** The group contains the selected session (active folder tint; supplied here so the renderer never scans). */
  containsCurrent: boolean
  /** Visible session rows (empty while the group is folded). */
  sessions: readonly SessionNode[]
}`,
    `  /** The group contains the selected session (active folder tint; supplied here so the renderer never scans). */
  containsCurrent: boolean
  /** Strongest pending interaction among this group's visible Sessions and nested Workspaces. */
  pendingInteraction?: SessionPendingInteractionStatus
  /** Visible session rows (empty while the group is folded). */
  sessions: readonly SessionNode[]
}`,
    file, 'GroupNode field')
  text = replaceOnce(text,
    `  /** Browser-local order for Sessions without a backing Workspace account. */
  ungroupedOrder?: readonly string[]
}`,
    `  /** Browser-local order for Sessions without a backing Workspace account. */
  ungroupedOrder?: readonly string[]
  /** Nearest registered Workspace parent per group key; supplied in Workspace Tree mode. */
  workspaceParents?: ReadonlyMap<string, WorkspaceId | undefined>
}`,
    file, 'TreeView parents')
  text = replaceOnce(text,
    `function runningChildCount(list: SessionListState, parentId: SessionId, statuses: SessionStatuses): number {`,
    `const PENDING_INTERACTION_RANK: Record<SessionPendingInteractionStatus, number> = {
  approval: 0,
  'plan-review': 1,
  question: 2,
}

/** Strongest pending interaction wins when one folded header hides several waiting rows. */
function strongerPendingInteraction(
  current: SessionPendingInteractionStatus | undefined,
  next: SessionPendingInteractionStatus | undefined,
): SessionPendingInteractionStatus | undefined {
  if (current === undefined) return next
  if (next === undefined) return current
  return PENDING_INTERACTION_RANK[next] < PENDING_INTERACTION_RANK[current] ? next : current
}

/** Strongest pending interaction among the group's visible Sessions, excluding archived rows. */
function groupPendingInteraction(
  members: readonly SessionSummary[],
  statuses: SessionStatuses,
  archived: ReadonlySet<SessionId>,
): SessionPendingInteractionStatus | undefined {
  let pending: SessionPendingInteractionStatus | undefined
  for (const session of members) {
    if (archived.has(session.id)) continue
    const kind = visiblePendingKind(statuses.get(session.id)?.pendingInteraction?.kind)
    if (kind !== undefined) pending = strongerPendingInteraction(pending, kind)
  }
  return pending
}

function runningChildCount(list: SessionListState, parentId: SessionId, statuses: SessionStatuses): number {`,
    file, 'pending helpers')
  text = replaceOnce(text,
    `    const expanded = expandedGroups.has(g.key)
    groups.push({
      key: g.key,
      workspaceId: g.workspaceId,
      cwd: g.cwd,
      createdAt: g.createdAt,
      label: g.label,
      sessionCount: g.sessions.length,
      expanded,
      containsCurrent: g.key === currentGroup,
      sessions: expanded
        ? sectionMembers(g.sessions, pinned, archived)
          .map(session => sessionNode(session, list, statuses, pinned, archived))
        : [],
    })
  }
  return groups`,
    `    const expanded = expandedGroups.has(g.key)
    const members = sectionMembers(g.sessions, pinned, archived)
    const pendingInteraction = groupPendingInteraction(members, statuses, archived)
    groups.push({
      key: g.key,
      workspaceId: g.workspaceId,
      cwd: g.cwd,
      createdAt: g.createdAt,
      label: g.label,
      sessionCount: g.sessions.length,
      expanded,
      containsCurrent: g.key === currentGroup,
      ...(pendingInteraction === undefined ? {} : { pendingInteraction }),
      sessions: expanded
        ? members.map(session => sessionNode(session, list, statuses, pinned, archived))
        : [],
    })
  }
  if (view.workspaceParents !== undefined) {
    const byKey = new Map(groups.map(group => [group.key, group]))
    for (const group of groups) {
      if (group.pendingInteraction === undefined) continue
      const seen = new Set([group.key])
      let pending = group.pendingInteraction
      for (let owner = view.workspaceParents.get(group.key); owner !== undefined && !seen.has(owner); owner = view.workspaceParents.get(owner)) {
        seen.add(owner)
        const parent = byKey.get(owner)
        if (parent === undefined) continue
        pending = strongerPendingInteraction(parent.pendingInteraction, pending)
        if (pending === undefined) break
        parent.pendingInteraction = pending
      }
    }
  }
  return groups`,
    file, 'deriveGroups aggregation')
  return text
}

function patchBrowserSource(text, file) {
  text = replaceOnce(text,
    `    () => deriveGroups(list, workspaces, rowState, statuses, {
      expandedGroups,
      ungroupedOrder: ungroupedSessionIds,
    }),
    [list, workspaces, rowState, statuses, expandedGroups, ungroupedSessionIds],`,
    `    () => deriveGroups(list, workspaces, rowState, statuses, {
      expandedGroups,
      ungroupedOrder: ungroupedSessionIds,
      workspaceParents: parents,
    }),
    [list, workspaces, rowState, statuses, expandedGroups, parents, ungroupedSessionIds],`,
    file, 'workspace parents')
  return text
}

function patchRowsSource(text, file) {
  text = replaceOnce(text,
    `import type { GroupNode, SessionNode } from '../tree.ts'`,
    `import type { GroupNode, SessionPendingInteractionStatus, SessionNode } from '../tree.ts'`,
    file, 'pending type import')
  text = replaceOnce(text,
    `  const active = containsCurrentDescendant || (group.expanded && group.containsCurrent)
  // The row's gesture and its button share one opener id`,
    `  const active = containsCurrentDescendant || (group.expanded && group.containsCurrent)
  const pending = !row.expanded && row.pendingInteraction !== undefined
    ? pendingStatus(row.pendingInteraction, t)
    : undefined
  // The row's gesture and its button share one opener id`,
    file, 'row pending status')
  text = replaceOnce(text,
    `      <span className={css.projectText}>
        <span className={css.title}>{label}</span>
      </span>
      <span className={css.rowActions}>`,
    `      <span className={css.projectText}>
        <span className={css.title}>{label}</span>
      </span>
      {pending !== undefined && (
        <span className={css.rowResting} role="img" aria-label={pending.label} title={pending.label}>
          <StateDot state={pending.state} />
          <span className={css.time}>{pending.trailingLabel}</span>
        </span>
      )}
      <span className={css.rowActions}>`,
    file, 'folded pending markup')
  text = replaceOnce(text,
    `interface SessionStatus {
  state: StateDotState
  label: string
  /** Compact text that replaces the Session row's update time. */
  trailingLabel?: string
}

/**
 * Session status presentation; pending interaction is primary and live activity
 * outranks completion reminders.
 */
export function sessionStatuses(
  node: Pick<SessionNode, 'pendingInteraction' | 'running' | 'runningSubagentCount' | 'completed' | 'failed'>,
  t: RowTranslate,
): readonly [SessionStatus, ...SessionStatus[]] {
  const subagents: SessionStatus | undefined = node.runningSubagentCount === 0
    ? undefined
    : {
      state: 'ongoing',
      label: t(
        node.runningSubagentCount === 1
          ? 'status.subagentsRunning.one'
          : 'status.subagentsRunning.other',
        { n: node.runningSubagentCount },
      ),
    }
  let pending: SessionStatus | undefined
  switch (node.pendingInteraction) {
    case 'approval':
      pending = {
        state: 'warning',
        label: t('status.waitingApproval'),
        trailingLabel: t('status.compact.approval'),
      }
      break
    case 'plan-review':
      pending = {
        state: 'warning',
        label: t('status.planReview'),
        trailingLabel: t('status.compact.planReview'),
      }
      break
    case 'question':
      pending = {
        state: 'warning',
        label: t('status.waitingAnswer'),
        trailingLabel: t('status.compact.answer'),
      }
      break
    case undefined: break
    /* v8 ignore next -- closed PendingInteractionStatus union */
    default: return assertNever(node.pendingInteraction)
  }
  const completion: SessionStatus = node.failed`,
    `interface SessionStatus {
  state: StateDotState
  label: string
  /** Compact text that replaces the Session row's update time. */
  trailingLabel?: string
}

/** Pending-interaction presentation shared by Session rows and folded Workspace headers. */
function pendingStatus(kind: SessionPendingInteractionStatus, t: RowTranslate): SessionStatus {
  switch (kind) {
    case 'approval':
      return {
        state: 'warning',
        label: t('status.waitingApproval'),
        trailingLabel: t('status.compact.approval'),
      }
    case 'plan-review':
      return {
        state: 'warning',
        label: t('status.planReview'),
        trailingLabel: t('status.compact.planReview'),
      }
    case 'question':
      return {
        state: 'warning',
        label: t('status.waitingAnswer'),
        trailingLabel: t('status.compact.answer'),
      }
    /* v8 ignore next -- closed PendingInteractionStatus union */
    default: return assertNever(kind)
  }
}

/**
 * Session status presentation; pending interaction is primary and live activity
 * outranks completion reminders.
 */
export function sessionStatuses(
  node: Pick<SessionNode, 'pendingInteraction' | 'running' | 'runningSubagentCount' | 'completed' | 'failed'>,
  t: RowTranslate,
): readonly [SessionStatus, ...SessionStatus[]] {
  const subagents: SessionStatus | undefined = node.runningSubagentCount === 0
    ? undefined
    : {
      state: 'ongoing',
      label: t(
        node.runningSubagentCount === 1
          ? 'status.subagentsRunning.one'
          : 'status.subagentsRunning.other',
        { n: node.runningSubagentCount },
      ),
    }
  const pending = node.pendingInteraction === undefined
    ? undefined
    : pendingStatus(node.pendingInteraction, t)
  const completion: SessionStatus = node.failed`,
    file, 'shared pending presentation')
  return text
}

function patchTreeTypes(text, file) {
  text = replaceOnce(text,
    `    /** The group contains the selected session (active folder tint; supplied here so the renderer never scans). */
    containsCurrent: boolean;
    /** Visible session rows (empty while the group is folded). */
    sessions: readonly SessionNode[];
}`,
    `    /** The group contains the selected session (active folder tint; supplied here so the renderer never scans). */
    containsCurrent: boolean;
    /** Strongest pending interaction among this group's visible Sessions and nested Workspaces. */
    pendingInteraction?: SessionPendingInteractionStatus;
    /** Visible session rows (empty while the group is folded). */
    sessions: readonly SessionNode[];
}`,
    file, 'GroupNode field')
  text = replaceOnce(text,
    `    /** Browser-local order for Sessions without a backing Workspace account. */
    ungroupedOrder?: readonly string[];
}`,
    `    /** Browser-local order for Sessions without a backing Workspace account. */
    ungroupedOrder?: readonly string[];
    /** Nearest registered Workspace parent per group key; supplied in Workspace Tree mode. */
    workspaceParents?: ReadonlyMap<string, WorkspaceId | undefined>;
}`,
    file, 'TreeView parents')
  return text
}

function patchBundle(text, file) {
  text = replaceOnce(text,
    'function visiblePendingKind(kind){switch(kind){case`approval`:case`plan-review`:case`question`:return kind;default:return}}function runningChildCount(',
    'function visiblePendingKind(kind){switch(kind){case`approval`:case`plan-review`:case`question`:return kind;default:return}}const PENDING_INTERACTION_RANK={approval:0,"plan-review":1,question:2};function strongerPendingInteraction(current,next){if(current===void 0)return next;if(next===void 0)return current;return PENDING_INTERACTION_RANK[next]<PENDING_INTERACTION_RANK[current]?next:current}function groupPendingInteraction(members,statuses,archived){let pending;for(const session of members){if(archived.has(session.id))continue;const kind=visiblePendingKind(statuses.get(session.id)?.pendingInteraction?.kind);if(kind!==void 0)pending=strongerPendingInteraction(pending,kind)}return pending}function runningChildCount(',
    file, 'pending helpers')
  text = replaceOnce(text,
    'function deriveGroups(list,workspaces,rowState,statuses,view){const archived=new Set(rowState.archivedSessionIds);const pinned=new Set(rowState.pinnedSessionIds);const expandedGroups=new Set(view.expandedGroups);const current=currentRowSessionId(list);const currentGroup=current===void 0?void 0:owningGroupKey(workspaces,current);const groups=[];for(const g of groupByWorkspace(list,workspaces,archived,rowState.archivedFilter,view.ungroupedOrder)){const expanded=expandedGroups.has(g.key);groups.push({key:g.key,workspaceId:g.workspaceId,cwd:g.cwd,createdAt:g.createdAt,label:g.label,sessionCount:g.sessions.length,expanded,containsCurrent:g.key===currentGroup,sessions:expanded?sectionMembers(g.sessions,pinned,archived).map(session=>sessionNode(session,list,statuses,pinned,archived)):[]})}return groups}',
    'function deriveGroups(list,workspaces,rowState,statuses,view){const archived=new Set(rowState.archivedSessionIds);const pinned=new Set(rowState.pinnedSessionIds);const expandedGroups=new Set(view.expandedGroups);const current=currentRowSessionId(list);const currentGroup=current===void 0?void 0:owningGroupKey(workspaces,current);const groups=[];for(const g of groupByWorkspace(list,workspaces,archived,rowState.archivedFilter,view.ungroupedOrder)){const expanded=expandedGroups.has(g.key);const members=sectionMembers(g.sessions,pinned,archived);const pendingInteraction=groupPendingInteraction(members,statuses,archived);groups.push({key:g.key,workspaceId:g.workspaceId,cwd:g.cwd,createdAt:g.createdAt,label:g.label,sessionCount:g.sessions.length,expanded,containsCurrent:g.key===currentGroup,...pendingInteraction===void 0?{}:{pendingInteraction},sessions:expanded?members.map(session=>sessionNode(session,list,statuses,pinned,archived)):[]})}if(view.workspaceParents!==void 0){const byKey=new Map(groups.map(group=>[group.key,group]));for(const group of groups){if(group.pendingInteraction===void 0)continue;const seen=new Set([group.key]);let pending=group.pendingInteraction;for(let owner=view.workspaceParents.get(group.key);owner!==void 0&&!seen.has(owner);owner=view.workspaceParents.get(owner)){seen.add(owner);const parent=byKey.get(owner);if(parent===void 0)continue;pending=strongerPendingInteraction(parent.pendingInteraction,pending);if(pending===void 0)break;parent.pendingInteraction=pending}}}return groups}',
    file, 'deriveGroups aggregation')
  text = replaceOnce(text,
    'const groups=(0,react.useMemo)(()=>deriveGroups(list,workspaces,rowState,statuses,{expandedGroups,ungroupedOrder:ungroupedSessionIds}),[list,workspaces,rowState,statuses,expandedGroups,ungroupedSessionIds]);',
    'const groups=(0,react.useMemo)(()=>deriveGroups(list,workspaces,rowState,statuses,{expandedGroups,ungroupedOrder:ungroupedSessionIds,workspaceParents:parents}),[list,workspaces,rowState,statuses,expandedGroups,parents,ungroupedSessionIds]);',
    file, 'workspace parents')
  text = replaceOnce(text,
    'function assertNever(value){throw new Error(`unknown pending interaction: ${String(value)}`)}function sessionStatuses(node,t){',
    'function assertNever(value){throw new Error(`unknown pending interaction: ${String(value)}`)}function pendingStatus(kind,t){switch(kind){case`approval`:return{state:`warning`,label:t(`status.waitingApproval`),trailingLabel:t(`status.compact.approval`)};case`plan-review`:return{state:`warning`,label:t(`status.planReview`),trailingLabel:t(`status.compact.planReview`)};case`question`:return{state:`warning`,label:t(`status.waitingAnswer`),trailingLabel:t(`status.compact.answer`)};default:return assertNever(kind)}}function sessionStatuses(node,t){',
    file, 'shared pending presentation')
  text = replaceOnce(text,
    'let pending;switch(node.pendingInteraction){case`approval`:pending={state:`warning`,label:t(`status.waitingApproval`),trailingLabel:t(`status.compact.approval`)};break;case`plan-review`:pending={state:`warning`,label:t(`status.planReview`),trailingLabel:t(`status.compact.planReview`)};break;case`question`:pending={state:`warning`,label:t(`status.waitingAnswer`),trailingLabel:t(`status.compact.answer`)};break;case void 0:break;default:return assertNever(node.pendingInteraction)}const completion=',
    'const pending=node.pendingInteraction===void 0?void 0:pendingStatus(node.pendingInteraction,t);const completion=',
    file, 'session pending switch')
  text = replaceOnce(text,
    'const active=containsCurrentDescendant||group.expanded&&group.containsCurrent;const menuOpener=',
    'const active=containsCurrentDescendant||group.expanded&&group.containsCurrent;const pending=!row.expanded&&row.pendingInteraction!==void 0?pendingStatus(row.pendingInteraction,t):void 0;const menuOpener=',
    file, 'row pending status')
  text = replaceOnce(text,
    '(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.projectText,children:(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.title,children:label})}),(0,react_jsx_runtime.jsxs)(`span`,{className:Rows_module_css_default.rowActions,',
    '(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.projectText,children:(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.title,children:label})}),pending!==void 0&&(0,react_jsx_runtime.jsxs)(`span`,{className:Rows_module_css_default.rowResting,role:`img`,"aria-label":pending.label,title:pending.label,children:[(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.StateDot,{state:pending.state}),(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.time,children:pending.trailingLabel})]}),(0,react_jsx_runtime.jsxs)(`span`,{className:Rows_module_css_default.rowActions,',
    file, 'folded pending markup')
  return text
}

const PATCHES = {
  'src/client/tree.ts': patchTreeSource,
  'src/client/rows/WorkspaceBrowser.tsx': patchBrowserSource,
  'src/client/rows/Rows.tsx': patchRowsSource,
  'lib/client.js': patchBundle,
  'lib/types/client/tree.d.ts': patchTreeTypes,
}

/** Patch the shipped Workspace browser to surface pending interactions on folded rows. */
export function patchWorkspaceFoldedPending(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const updates = new Map()
  for (const [relative, transform] of Object.entries(PATCHES)) {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    const expected = EXPECTED[relative]
    const current = sha256(original)
    if (expected.patched !== null && current === expected.patched) {
      updates.set(path, original)
      continue
    }
    if (current !== expected.before) {
      throw new Error(`${relative}: folded workspace pending content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (expected.patched !== null && sha256(updated) !== expected.patched) {
      throw new Error(`${relative}: folded workspace pending patched content hash mismatch`)
    }
    updates.set(path, updated)
  }
  for (const [path, text] of updates) writeFileSync(path, text)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  try {
    patchWorkspaceFoldedPending(runtimeRoot)
    console.log(`Patched folded Workspace pending indicators in ${runtimeRoot}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
