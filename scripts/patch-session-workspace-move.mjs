import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-workspace'
const CONTROLLER_PACKAGE = 'node_modules/@deepseek-ai/dsh-api-workspace-controller'
const EXPECTED = {
  'src/spec.ts': { pristine: '5066b6bd70c579cd84c2e3bfc16e0262483d0bcffbb269ea0b1b1a3ca2ad6b41', patched: 'cf442f31c5897f9a7dff1f7a105f3ac80ef4525945e7eb52ddd164b37380ea0e' },
  'src/entity.ts': { pristine: 'c525de7671cc2e93143bcfe413034107f50b3d87d5f568d058b6fe1d1a817d0e', patched: '4b8eb8db2a3940d9d2be9905febda788808103fe9431ae330b54e9e13f1cea0f' },
  'src/index.ts': { pristine: '9240a563f3ae9c3148c1dda51f463d92ccc54498d024334efe5ddc944c72738b', patched: '55c7e7c2ad44b5b3a8fcb823213859bc70bd0d515c6a1d41a9dd917554b72a72' },
  'lib/index.js': { pristine: 'cfdcbf33f6b672a99d07447db36b7bb6a6eb18848813ba4854f4ed9a5b11cda5', patched: '8ae61dbe59dde6ae7c5c38ea4c38277f92cc0b93196553ba54fa97facaffba83' },
  'lib/types/spec.d.ts': { pristine: 'ee033503c25c0a66a4e35623ba780b32f5ac2b1c9edc558daddb0f01a635c2ef', patched: 'ea480f107caf056887d7b8aab55ff0ee9be5515211582315e6c75f51bb7b8c06' },
  'lib/types/entity.d.ts': { pristine: '69e187aecd15eb3686dc763b41d4bd00c42fd12e446ba9e0e230fc0cdb99c6b4', patched: '5c34cf1c8f99edfe796b628b04095ea247d8f15449f7d8533d5ec0bcd81a2582' },
  'lib/types/index.d.ts': { pristine: '62c10059b009ea16ea0d5adc355cb3117a0524d108581bf8cd3abf395ad4d0d7', patched: '9cb7f36b1790822f91e31774d500b8a9480ecf873d0b47fae2f1bbb9b996e211' },
}
const CONTROLLER_EXPECTED = {
  'package.json': { pristine: '400dcf4e3c6692f83455eff10ada3457ca1ed4fd7e10550e5b82ef9d728baafd', patched: 'cea97bee785a772156977fe35779a5ff3855ad51d4f50302ce2cdb0626673528' },
  'src/index.ts': { pristine: 'faf0685e86e52f674d33fca5e40a3367db460e692e1dffbbfe6f4f8318508b75', patched: '5d200192ad6059006e477951bf9f528ebe4a223d296feb13d15e71e6e596004b' },
  'src/commands.ts': { pristine: 'b56f3d3399008929942f77860c9fa8a0b9dee12665fe7be117f44bc6c97087dd', patched: '1678baed556bbe986b2b27c6beba5a7469b62f8c0c1ce18623e1b8f03fea9585' },
  'lib/index.js': { pristine: '0170cd253078bc7f7e2be75b4bd07e188b939b8699113e78b778ad6c2cfa8387', patched: '4f8c2c2e6d3e4f56f83dab0ac7b22db3082873d1d7ec230745801014ef13b391' },
}
const UI_PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
const UI_EXPECTED = {
  'src/client/index.ts': { pristine: '88c8b24154d84dd07583b4d4bb33e3bac2cd59417b6afc98c648aab3c52dfcaf', patched: '2f2285a9c0ef8b12da098a4e767ea76ecef9fca147385a15368aa37674476a7d' },
  'src/client/contract/slots.ts': { pristine: '2f53ea20faf267e9bbfb3a66d3eea29e01abee33285c5855c5f73cc744793749', patched: 'bc00748121af4236b82e4cc1284c36c2b38857591bda8c1800e3b8f6bad56c65' },
  'src/client/toast/register.ts': { pristine: 'befe1a0624b179ecd64da59c2026de50a55cd0b883fd8333469f694942498ab9', patched: '054de41d124853198e717afda2f997538ff656a5865b44006a112affeb1d2860' },
  'src/client/locales.ts': { pristine: '74b28791f7a3eada0bf2a37a8426a28e35bbc1f4435a644933ace70c5ab2235f', patched: 'c7dc28b8c9eecc14b14d77e958cdba6472bab51cf546fe50ea86f5e17e915dae' },
  'src/client/rows/WorkspaceBrowser.tsx': { pristine: '86feef8bd99d98b8c9adb6ac7bfe6e32b872b95165b39b16d2eaf931d39b45b0', patched: 'fb15a56fde4fe9c04c6489d6a94d6b6491805b9654c4d7f348b3a61baa5d1652' },
  'src/client/rows/Rows.tsx': { pristine: 'd8312d6229080ad6f616c520e7e2342a7e9929d4ce88d3dce1081dffbe581ae7', patched: 'c8bf4861358cd74385106266c099934c64f04acab73302161d200b7650d7e4f3' },
  'src/client/rows/Rows.module.css': { pristine: '60baf8d434011aa1916bed90c8e6fd2d6972a12410eeada55181008c2cf8045b', patched: '40e474c09cd2a4009f4e480361305c44511690e5ba40c871049a80e6b2954bb2' },
  'lib/client.js': { pristine: 'bfe147a8ddff478332dae87a20d95b5780e0c5d51bc8e3de10235d99f7c6dc73', patched: 'f785edf4a90648b34c07bc5c83eb225f8127568e0a03a3adfd3c90865e729aa6' },
  'lib/types/client/contract/slots.d.ts': { pristine: 'c2581216927062a436357e82344d9b3f6094cbe33d58b6bbc237b25ba9a5ac24', patched: '34e826f5d2ccfd8bc6820f3fdddde49cf10acf99db3d226d28be8476b0561d30' },
  'lib/types/client/rows/Rows.d.ts': { pristine: '030f62fb644370f609312b97638068575460ffaa311693512a5af87331a38c22', patched: '11e72379c8a8910dceb6db715d31f15177efab9786fdc8d4c8b846a34e96931b' },
}
const sha256 = text => createHash('sha256').update(text).digest('hex')

const ACCOUNT = `/**
 * @typedef {import('@deepseek-ai/dsh-session').SessionId} SessionId
 * @typedef {import('./spec.ts').WorkspaceRecord} WorkspaceRecord
 */

/** A Session insert named a Session or anchor absent from the target account. */
export class WorkspaceMoveInvalidError extends Error {
  constructor(message) {
    super(message)
    this.name = 'WorkspaceMoveInvalidError'
  }
}

/** Put one explicitly moved Session into an account without touching other records. */
export function moveAccount(record, sessionId, beforeSessionId) {
  const without = record.sessionIds.filter(id => id !== sessionId)
  if (beforeSessionId !== undefined && !without.includes(beforeSessionId)) {
    throw new WorkspaceMoveInvalidError(
      \`cannot move session '\${sessionId}' before '\${beforeSessionId}' in workspace '\${record.path}': \`
      + 'the anchor session is not accounted',
    )
  }
  const at = beforeSessionId === undefined ? 0 : without.indexOf(beforeSessionId)
  return {
    ...record,
    sessionIds: [...without.slice(0, at), sessionId, ...without.slice(at)],
    movedSessionIds: [sessionId, ...(record.movedSessionIds ?? []).filter(id => id !== sessionId)],
  }
}

/** Remove a Session and any explicit-move marker from one account. */
export function detachAccount(record, sessionId) {
  if (!record.sessionIds.includes(sessionId) && !(record.movedSessionIds ?? []).includes(sessionId)) return record
  return {
    ...record,
    sessionIds: record.sessionIds.filter(id => id !== sessionId),
    movedSessionIds: (record.movedSessionIds ?? []).filter(id => id !== sessionId),
  }
}
`

const ACCOUNT_TYPES = `import type { SessionId } from '@deepseek-ai/dsh-session';
import type { WorkspaceRecord } from './spec.ts';
export declare class WorkspaceMoveInvalidError extends Error {
    constructor(message: string);
}
export declare function moveAccount(record: WorkspaceRecord, sessionId: SessionId, beforeSessionId?: SessionId): WorkspaceRecord;
export declare function detachAccount(record: WorkspaceRecord, sessionId: SessionId): WorkspaceRecord;
`

const SESSION_MOVE = `import { WorkspaceActiveSessionError, WorkspaceMoveInvalidError } from '@deepseek-ai/dsh-workspace'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

function moveInvalid(request, error) {
  return new RemoteError('workspace/move-invalid', error.message, {
    workspaceId: request.workspaceId,
    sessionId: request.sessionId,
    ...request.beforeSessionId === undefined ? {} : { beforeSessionId: request.beforeSessionId },
  }, { cause: error })
}

/** Insert into the current account by reorder, or perform a real cross-Workspace move. */
export async function insertSessionIntoWorkspace(ctx, workspace, request) {
  if (workspace.sessionIds.includes(request.sessionId)) {
    try {
      await workspace.insertSessionBefore(request.sessionId, request.beforeSessionId)
    } catch (error) {
      if (!(error instanceof WorkspaceMoveInvalidError)) throw error
      throw moveInvalid(request, error)
    }
    return
  }

  const found = await ctx.sessionController.resolveAgent(request.sessionId)
  if ('error' in found) throw found.error
  const activity = await ctx.waterfall(
    'workspace/session-activity', { sessionId: request.sessionId }, () => Promise.resolve([]),
  )
  if (activity.length > 0) {
    const error = new WorkspaceActiveSessionError(request.sessionId, activity)
    throw new RemoteError('workspace/session-active', error.message, {
      sessionId: request.sessionId, activity: error.activity,
    }, { cause: error })
  }

  const previousDirectory = ctx.workingDirectory.get(found.agent.session)
  await ctx.workingDirectory.set(found.agent, workspace.path)
  try {
    await ctx.workspaceRegistry.moveSession(request.sessionId, workspace.id, request.beforeSessionId)
  } catch (error) {
    try {
      await ctx.workingDirectory.set(found.agent, previousDirectory)
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        \`Session Workspace move failed and working-directory rollback failed: \${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}\`,
      )
    }
    throw error
  }
}
`

const SESSION_MOVE_TYPES = `import type { Context } from '@deepseek-ai/cordis';
import type { Workspace } from '@deepseek-ai/dsh-workspace';
import type { WorkspaceInsertSessionBeforeRequest } from './types.ts';
export declare function insertSessionIntoWorkspace(ctx: Context, workspace: Workspace, request: WorkspaceInsertSessionBeforeRequest): Promise<void>;
`

function replaceOnce(text, before, after, file, name) {
  const count = text.split(before).length - 1
  if (count === 1) return text.replace(before, after)
  if (count === 0 && text.includes(after)) return text
  throw new Error(`${file}: session workspace move ${name} anchor did not match exactly once`)
}

function patchClientIndex(text, file) {
  return replaceOnce(text,
    `    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },`,
    `    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },
    moveSessionToWorkspace: async (sessionId, targetWorkspaceId) => {
      try {
        await workspaces.insertSessionBefore(targetWorkspaceId, sessionId)
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : String(reason)
        notify({ kind: 'sessionMoveFailed', message })
        throw reason
      }
    },`,
    file, 'move callback')
}

function patchClientSlots(text, file) {
  text = replaceOnce(text,
    '  insertWorkspaceBefore: (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => Promise<void>\n',
    '  insertWorkspaceBefore: (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => Promise<void>\n  /** Move an existing Session and its future working directory to another Workspace. */\n  moveSessionToWorkspace: (sessionId: SessionId, targetWorkspaceId: WorkspaceId) => Promise<void>\n',
    file, 'move callback declaration')
  return replaceOnce(text,
    '  | { kind: \'createFailed\'; message: string }',
    '  | { kind: \'createFailed\'; message: string }\n  | { kind: \'sessionMoveFailed\'; message: string }',
    file, 'move failure notice')
}

function patchClientToasts(text, file) {
  return replaceOnce(text,
    `    yield ctx.slots.register({
      name: 'workspace.toast', key: 'createFailed', locale: 'workspace',`,
    `    yield ctx.slots.register({
      name: 'workspace.toast', key: 'sessionMoveFailed', locale: 'workspace',
      inject: (): ToastDisplayInjected<'sessionMoveFailed'> => ({
        display: (notice, t) => ({ text: t('toast.sessionMoveFailed', { message: notice.message }), tone: 'warning', holdMs: 6000 }),
      }),
    }, ToastEntry<PropsRuntime<'workspace.toast', 'sessionMoveFailed'>>)
    yield ctx.slots.register({
      name: 'workspace.toast', key: 'createFailed', locale: 'workspace',`,
    file, 'move failure toast')
}

function patchClientLocales(text, file) {
  const entries = [
    ['新建会话失败：{message}', '移动会话失败：{message}'],
    ['New session failed: {message}', 'Session move failed: {message}'],
    ['新しいセッションの作成に失敗しました: {message}', 'セッションの移動に失敗しました: {message}'],
    ['Nueva sesión falló: {message}', 'Error al mover la sesión: {message}'],
    ['Échec de la nouvelle session : {message}', 'Échec du déplacement de la session : {message}'],
    ['Neue Sitzung fehlgeschlagen: {message}', 'Verschieben der Sitzung fehlgeschlagen: {message}'],
    ['Не удалось создать новый сеанс: {message}.', 'Не удалось переместить сеанс: {message}.'],
    ['Falha na nova sessão: {message}', 'Falha ao mover a sessão: {message}'],
  ]
  for (const [original, translated] of entries) {
    text = replaceOnce(text,
      `'toast.createFailed': '${original}',`,
      `'toast.createFailed': '${original}',\n  'toast.sessionMoveFailed': '${translated}',`,
      file, `move locale ${original}`)
  }
  return text
}

function patchClientRows(text, file) {
  text = replaceOnce(text,
    `interface WorkspaceRowDragProps {
  start: () => void
  end: () => void
}`,
    `interface WorkspaceRowDragProps {
  start: () => void
  end: () => void
}

interface SessionWorkspaceDropProps {
  active: boolean
  hover: () => void
  drop: () => void
}`,
    file, 'Session drop props')
  text = replaceOnce(text,
    '  drag?: WorkspaceRowDragProps | undefined\n  /** Host account home; POSIX home-rooted hover paths display as `~`. */\n  home?: string | undefined',
    '  drag?: WorkspaceRowDragProps | undefined\n  /** Accept a Session dragged from another Workspace. */\n  sessionDrop?: SessionWorkspaceDropProps | undefined\n  /** Host account home; POSIX home-rooted hover paths display as `~`. */\n  home?: string | undefined',
    file, 'Session drop owner prop')
  text = replaceOnce(text,
    '  readonly reorder: boolean\n}',
    '  readonly reorder: boolean\n  readonly moveSession: boolean\n}',
    file, 'move access action')
  text = replaceOnce(text,
    '  return <ProjectRow {...props} actions={{ reorder: false }} />',
    '  return <ProjectRow {...props} actions={{ reorder: false, moveSession: false }} />',
    file, 'ungrouped access')
  text = replaceOnce(text,
    `    reorder: useWorkspaceAccess(workspaceId, 'workspace/insertBefore'),`,
    `    reorder: useWorkspaceAccess(workspaceId, 'workspace/insertBefore'),
    moveSession: useWorkspaceAccess(workspaceId, 'workspace/insertSessionBefore'),`,
    file, 'Session move access')
  text = replaceOnce(text,
    `  group, containsCurrentDescendant = false, onToggle, drag: offeredDrag, home, newShortcut, t, actions,
  renderFactorySlot, useContextMenuOpener, useContextMenu,`,
    `  group, containsCurrentDescendant = false, onToggle, drag: offeredDrag, sessionDrop: offeredSessionDrop, home, newShortcut, t, actions,
  renderFactorySlot, useContextMenuOpener, useContextMenu,`,
    file, 'Session drop destructuring')
  text = replaceOnce(text,
    '  const drag = actions.reorder ? offeredDrag : undefined\n  const create = actions.create',
    '  const drag = actions.reorder ? offeredDrag : undefined\n  const sessionDrop = actions.moveSession ? offeredSessionDrop : undefined\n  const create = actions.create',
    file, 'Session drop access gate')
  text = replaceOnce(text,
    '      className={clsx(css.projectRow, menuOpen && css.menuOpen)}',
    '      className={clsx(css.projectRow, menuOpen && css.menuOpen, sessionDrop?.active && css.sessionMoveTarget)}',
    file, 'Session drop highlight')
  text = replaceOnce(text,
    '      onDragEnd={() => { if (dragPreview.clear()) drag?.end() }}',
    `      onDragEnd={() => { if (dragPreview.clear()) drag?.end() }}
      onDragOver={sessionDrop === undefined ? undefined : (e) => {
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        sessionDrop.hover()
      }}
      onDrop={sessionDrop === undefined ? undefined : (e) => {
        e.preventDefault()
        e.stopPropagation()
        sessionDrop.drop()
      }}`,
    file, 'Session drop handlers')
  return text
}

function patchClientRowsStyles(text, file) {
  return replaceOnce(text,
    '/* Session drag insert marker: a leading chevron and 2px rule between rows,',
    `.projectRow.sessionMoveTarget {
  background-color: var(--dsw-alias-interactive-bg-hover);
  outline: 1px solid var(--dsw-alias-state-business-primary);
  outline-offset: -1px;
}

/* Session drag insert marker: a leading chevron and 2px rule between rows,`,
    file, 'Session drop highlight style')
}

function patchClientBrowser(text, file) {
  text = replaceOnce(text,
    "  | 'insertWorkspaceBefore' | 't' | 'usePanelInfo'",
    "  | 'insertWorkspaceBefore' | 'moveSessionToWorkspace' | 't' | 'usePanelInfo'",
    file, 'SessionTree move prop')
  text = replaceOnce(text,
    '  insertWorkspaceBefore,\n  nestWorkspaces, groupExpansion, setGroupExpanded,',
    '  insertWorkspaceBefore, moveSessionToWorkspace,\n  nestWorkspaces, groupExpansion, setGroupExpanded,',
    file, 'SessionTree move argument')
  text = replaceOnce(text,
    '  const [workspaceDrag, setWorkspaceDrag] = useState<WorkspaceDragState | null>(null)',
    '  const [workspaceDrag, setWorkspaceDrag] = useState<WorkspaceDragState | null>(null)\n  const [sessionMoveTarget, setSessionMoveTarget] = useState<string | null>(null)',
    file, 'Session move target state')
  text = replaceOnce(text,
    '  const childrenByParent = useMemo(() => {',
    `  const commitSessionWorkspaceMove = (targetWorkspaceId: WorkspaceId): void => {
    if (drag === null || drag.accountKey === targetWorkspaceId || sessionDropCommitted.current) return
    sessionDropCommitted.current = true
    setDrag(null)
    setSessionMoveTarget(null)
    void moveSessionToWorkspace(drag.sessionId, targetWorkspaceId).then(() => {
      setGroupExpanded(targetWorkspaceId, true)
    }).catch(() => {})
  }
  const childrenByParent = useMemo(() => {`,
    file, 'Session move commit')
  text = replaceOnce(text,
    '    const workspaceMarker = workspaceId !== undefined && workspaceDrag?.over?.id === workspaceId',
    `    const sessionDrop = workspaceId === undefined || drag === null || drag.accountKey === group.key
      ? undefined
      : {
        active: sessionMoveTarget === group.key,
        hover: () => { setSessionMoveTarget(group.key) },
        drop: () => { commitSessionWorkspaceMove(workspaceId) },
      }
    const workspaceMarker = workspaceId !== undefined && workspaceDrag?.over?.id === workspaceId`,
    file, 'Session drop target')
  text = replaceOnce(text,
    '          drag={workspaceDragProps}\n        />',
    '          drag={workspaceDragProps}\n          sessionDrop={sessionDrop}\n        />',
    file, 'Session drop binding')
  text = replaceOnce(text,
    '              sessionDropCommitted.current = false\n              setDrag({ accountKey: group.key, sessionId: node.id, pinned: node.pinned, over: null })',
    '              sessionDropCommitted.current = false\n              setSessionMoveTarget(null)\n              setDrag({ accountKey: group.key, sessionId: node.id, pinned: node.pinned, over: null })',
    file, 'Session drag start reset')
  text = replaceOnce(text,
    '            hover: (half: \'before\' | \'after\') => {',
    '            hover: (half: \'before\' | \'after\') => {\n              setSessionMoveTarget(null)',
    file, 'same-account hover reset')
  text = replaceOnce(text,
    '              else setDrag(null)\n              sessionDropCommitted.current = false',
    '              else setDrag(null)\n              setSessionMoveTarget(null)\n              sessionDropCommitted.current = false',
    file, 'Session drag end reset')
  text = replaceOnce(text,
    '  insertWorkspaceBefore,\n  unarchiveSession,',
    '  insertWorkspaceBefore, moveSessionToWorkspace,\n  unarchiveSession,',
    file, 'browser move argument')
  return replaceOnce(text,
    '                insertWorkspaceBefore={reorderWorkspace}\n                revealSessionId={revealSessionId}',
    '                insertWorkspaceBefore={reorderWorkspace}\n                moveSessionToWorkspace={moveSessionToWorkspace}\n                revealSessionId={revealSessionId}',
    file, 'browser move binding')
}

function patchClientBundle(text, file) {
  text = replaceOnce(text,
    'insertWorkspaceBefore:async(workspaceId,beforeWorkspaceId)=>{await workspaces.insertBefore(workspaceId,beforeWorkspaceId)},unarchiveSession:',
    'insertWorkspaceBefore:async(workspaceId,beforeWorkspaceId)=>{await workspaces.insertBefore(workspaceId,beforeWorkspaceId)},moveSessionToWorkspace:async(sessionId,targetWorkspaceId)=>{try{await workspaces.insertSessionBefore(targetWorkspaceId,sessionId)}catch(reason){const message=reason instanceof Error?reason.message:String(reason);notify({kind:`sessionMoveFailed`,message});throw reason}},unarchiveSession:',
    file, 'move callback')
  text = replaceOnce(text,
    'yield ctx.slots.register({name:`workspace.toast`,key:`createFailed`,locale:`workspace`,',
    'yield ctx.slots.register({name:`workspace.toast`,key:`sessionMoveFailed`,locale:`workspace`,inject:()=>({display:(notice,t)=>({text:t(`toast.sessionMoveFailed`,{message:notice.message}),tone:`warning`,holdMs:6e3})})},ToastEntry);yield ctx.slots.register({name:`workspace.toast`,key:`createFailed`,locale:`workspace`,',
    file, 'move failure toast')
  const localeEntries = [
    ['新建会话失败：{message}', '移动会话失败：{message}'],
    ['New session failed: {message}', 'Session move failed: {message}'],
    ['新しいセッションの作成に失敗しました: {message}', 'セッションの移動に失敗しました: {message}'],
    ['Nueva sesión falló: {message}', 'Error al mover la sesión: {message}'],
    ['Échec de la nouvelle session\\xA0: {message}', 'Échec du déplacement de la session\\xA0: {message}'],
    ['Neue Sitzung fehlgeschlagen: {message}', 'Verschieben der Sitzung fehlgeschlagen: {message}'],
    ['Не удалось создать новый сеанс: {message}.', 'Не удалось переместить сеанс: {message}.'],
    ['Falha na nova sessão: {message}', 'Falha ao mover a sessão: {message}'],
  ]
  for (const [original, translated] of localeEntries) {
    text = replaceOnce(text,
      `"toast.createFailed":\`${original}\``,
      `"toast.createFailed":\`${original}\`,"toast.sessionMoveFailed":\`${translated}\``,
      file, `move bundle locale ${original}`)
  }
  text = replaceOnce(text,
    'actions:{reorder:false}',
    'actions:{reorder:false,moveSession:false}',
    file, 'ungrouped access')
  text = replaceOnce(text,
    'reorder:useWorkspaceAccess(workspaceId,`workspace/insertBefore`)',
    'reorder:useWorkspaceAccess(workspaceId,`workspace/insertBefore`),moveSession:useWorkspaceAccess(workspaceId,`workspace/insertSessionBefore`)',
    file, 'Session move access')
  text = replaceOnce(text,
    'onToggle,drag:offeredDrag,home,newShortcut,t,actions,renderFactorySlot',
    'onToggle,drag:offeredDrag,sessionDrop:offeredSessionDrop,home,newShortcut,t,actions,renderFactorySlot',
    file, 'Session drop destructuring')
  text = replaceOnce(text,
    'const drag=actions.reorder?offeredDrag:void 0;const create=actions.create;',
    'const drag=actions.reorder?offeredDrag:void 0;const sessionDrop=actions.moveSession?offeredSessionDrop:void 0;const create=actions.create;',
    file, 'Session drop access gate')
  text = replaceOnce(text,
    '"projectRow":`YDXeBa_projectRow`,',
    '"projectRow":`YDXeBa_projectRow`,"sessionMoveTarget":`YDXeBa_sessionMoveTarget`,',
    file, 'Session drop CSS export')
  text = replaceOnce(text,
    'className:clsx(Rows_module_css_default.projectRow,menuOpen&&Rows_module_css_default.menuOpen)',
    'className:clsx(Rows_module_css_default.projectRow,menuOpen&&Rows_module_css_default.menuOpen,sessionDrop?.active&&Rows_module_css_default.sessionMoveTarget)',
    file, 'Session drop highlight')
  text = replaceOnce(text,
    'onDragEnd:()=>{if(dragPreview.clear())drag?.end()},children:',
    'onDragEnd:()=>{if(dragPreview.clear())drag?.end()},onDragOver:sessionDrop===void 0?void 0:e=>{e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect=`move`;sessionDrop.hover()},onDrop:sessionDrop===void 0?void 0:e=>{e.preventDefault();e.stopPropagation();sessionDrop.drop()},children:',
    file, 'Session drop handlers')
  text = replaceOnce(text,
    '.YDXeBa_projectRow.YDXeBa_menuOpen,.YDXeBa_sessionRow.YDXeBa_menuOpen{background-color:var(--dsw-alias-interactive-bg-hover)}',
    '.YDXeBa_projectRow.YDXeBa_sessionMoveTarget{background-color:var(--dsw-alias-interactive-bg-hover);outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:-1px}.YDXeBa_projectRow.YDXeBa_menuOpen,.YDXeBa_sessionRow.YDXeBa_menuOpen{background-color:var(--dsw-alias-interactive-bg-hover)}',
    file, 'Session drop highlight style')
  text = replaceOnce(text,
    'useContextMenu,insertWorkspaceBefore,nestWorkspaces,',
    'useContextMenu,insertWorkspaceBefore,moveSessionToWorkspace,nestWorkspaces,',
    file, 'SessionTree move argument')
  text = replaceOnce(text,
    'const[workspaceDrag,setWorkspaceDrag]=(0,react.useState)(null);',
    'const[workspaceDrag,setWorkspaceDrag]=(0,react.useState)(null);const[sessionMoveTarget,setSessionMoveTarget]=(0,react.useState)(null);',
    file, 'Session move target state')
  text = replaceOnce(text,
    'const childrenByParent=(0,react.useMemo)(()=>{',
    'const commitSessionWorkspaceMove=targetWorkspaceId=>{if(drag===null||drag.accountKey===targetWorkspaceId||sessionDropCommitted.current)return;sessionDropCommitted.current=true;setDrag(null);setSessionMoveTarget(null);moveSessionToWorkspace(drag.sessionId,targetWorkspaceId).then(()=>{setGroupExpanded(targetWorkspaceId,true)}).catch(()=>{})};const childrenByParent=(0,react.useMemo)(()=>{',
    file, 'Session move commit')
  text = replaceOnce(text,
    'const workspaceMarker=workspaceId!==void 0&&workspaceDrag?.over?.id===workspaceId',
    'const sessionDrop=workspaceId===void 0||drag===null||drag.accountKey===group.key?void 0:{active:sessionMoveTarget===group.key,hover:()=>{setSessionMoveTarget(group.key)},drop:()=>{commitSessionWorkspaceMove(workspaceId)}};const workspaceMarker=workspaceId!==void 0&&workspaceDrag?.over?.id===workspaceId',
    file, 'Session drop target')
  text = replaceOnce(text,
    'startSession,drag:workspaceDragProps})',
    'startSession,drag:workspaceDragProps,sessionDrop})',
    file, 'Session drop binding')
  text = replaceOnce(text,
    'sessionDropCommitted.current=false;setDrag({accountKey:group.key,',
    'sessionDropCommitted.current=false;setSessionMoveTarget(null);setDrag({accountKey:group.key,',
    file, 'Session drag start reset')
  text = replaceOnce(text,
    'hover:half=>{setDrag(d=>d===null?d:{...d,over:{id:node.id,half:normalizeHalf(half)}})}',
    'hover:half=>{setSessionMoveTarget(null);setDrag(d=>d===null?d:{...d,over:{id:node.id,half:normalizeHalf(half)}})}',
    file, 'same-account hover reset')
  text = replaceOnce(text,
    'else setDrag(null);sessionDropCommitted.current=false}};return(0,react_jsx_runtime.jsx)(SessionNodeItem',
    'else setDrag(null);setSessionMoveTarget(null);sessionDropCommitted.current=false}};return(0,react_jsx_runtime.jsx)(SessionNodeItem',
    file, 'Session drag end reset')
  text = replaceOnce(text,
    'deleteWorkspace,insertWorkspaceBefore,unarchiveSession,',
    'deleteWorkspace,insertWorkspaceBefore,moveSessionToWorkspace,unarchiveSession,',
    file, 'browser move argument')
  return replaceOnce(text,
    'insertWorkspaceBefore:reorderWorkspace,revealSessionId,',
    'insertWorkspaceBefore:reorderWorkspace,moveSessionToWorkspace,revealSessionId,',
    file, 'browser move binding')
}

function patchClientSlotTypes(text, file) {
  text = replaceOnce(text,
    '    insertWorkspaceBefore: (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => Promise<void>;\n',
    '    insertWorkspaceBefore: (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => Promise<void>;\n    moveSessionToWorkspace: (sessionId: SessionId, targetWorkspaceId: WorkspaceId) => Promise<void>;\n',
    file, 'move callback declaration')
  return replaceOnce(text,
    "    kind: 'createFailed';\n    message: string;\n};",
    "    kind: 'createFailed';\n    message: string;\n} | {\n    kind: 'sessionMoveFailed';\n    message: string;\n};",
    file, 'move notice declaration')
}

function patchClientRowTypes(text, file) {
  text = replaceOnce(text,
    `interface WorkspaceRowDragProps {
    start: () => void;
    end: () => void;
}`,
    `interface WorkspaceRowDragProps {
    start: () => void;
    end: () => void;
}
interface SessionWorkspaceDropProps {
    active: boolean;
    hover: () => void;
    drop: () => void;
}`,
    file, 'Session drop props declaration')
  return replaceOnce(text,
    '    drag?: WorkspaceRowDragProps | undefined;\n    /** Host account home; POSIX home-rooted hover paths display as `~`. */\n    home?: string | undefined;',
    '    drag?: WorkspaceRowDragProps | undefined;\n    sessionDrop?: SessionWorkspaceDropProps | undefined;\n    /** Host account home; POSIX home-rooted hover paths display as `~`. */\n    home?: string | undefined;',
    file, 'Session drop owner declaration')
}

function patchControllerPackage(text, file) {
  text = replaceOnce(text,
    '  "peerDependencies": {\n    "@deepseek-ai/cordis": "~4.2.1",',
    '  "peerDependencies": {\n    "@deepseek-ai/dsh-api-session-controller": "0.3.0-rc.4",\n    "@deepseek-ai/cordis": "~4.2.1",',
    file, 'Session controller peer')
  return replaceOnce(text,
    '    "@deepseek-ai/dsh-workspace": "0.3.0-rc.4"\n  },\n  "devDependencies": {',
    '    "@deepseek-ai/dsh-workspace": "0.3.0-rc.4",\n    "@deepseek-ai/dsh-working-directory": "0.3.0-rc.4"\n  },\n  "devDependencies": {',
    file, 'working-directory peer')
}

function patchControllerIndex(text, file) {
  text = replaceOnce(text,
    "import type {} from '@deepseek-ai/dsh-api-remote-access'\n",
    "import type {} from '@deepseek-ai/dsh-api-remote-access'\nimport type {} from '@deepseek-ai/dsh-api-session-controller'\nimport type {} from '@deepseek-ai/dsh-working-directory'\n",
    file, 'Host type imports')
  return replaceOnce(text,
    "  static inject = ['remoteAccess', 'typert', 'workspaceRegistry']",
    "  static inject = ['remoteAccess', 'typert', 'workspaceRegistry', 'sessionController', 'workingDirectory']",
    file, 'Host injection')
}

function patchControllerCommands(text, file) {
  text = replaceOnce(text,
    '  WorkspaceMoveInvalidError,\n',
    '', file, 'command error import')
  text = replaceOnce(text,
    "import { workspaceView } from './feed.ts'\n",
    "import { workspaceView } from './feed.ts'\nimport { insertSessionIntoWorkspace } from './session-move.js'\n",
    file, 'move helper import')
  return replaceOnce(text,
    `  async insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue> {
    const workspace = this.requireWorkspace(request.workspaceId)
    try {
      await workspace.insertSessionBefore(request.sessionId, request.beforeSessionId)
    } catch (error) {
      if (!(error instanceof WorkspaceMoveInvalidError)) throw error
      throw new RemoteError(
        'workspace/move-invalid',
        error.message,
        {
          workspaceId: request.workspaceId,
          sessionId: request.sessionId,
          ...request.beforeSessionId === undefined
            ? {}
            : { beforeSessionId: request.beforeSessionId },
        },
        { cause: error },
      )
    }
    return { workspace: workspaceView(workspace) }
  }`,
    `  async insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue> {
    const workspace = this.requireWorkspace(request.workspaceId)
    await insertSessionIntoWorkspace(this.ctx, workspace, request)
    return { workspace: workspaceView(workspace) }
  }`,
    file, 'insert command')
}

function patchControllerBundle(text, file) {
  text = replaceOnce(text,
    'var WorkspaceCommands = class {',
    `function moveInvalid(request, error) {
	return new RemoteError("workspace/move-invalid", error.message, {
		workspaceId: request.workspaceId,
		sessionId: request.sessionId,
		...request.beforeSessionId === void 0 ? {} : { beforeSessionId: request.beforeSessionId }
	}, { cause: error });
}
async function insertSessionIntoWorkspace(ctx, workspace, request) {
	if (workspace.sessionIds.includes(request.sessionId)) {
		try {
			await workspace.insertSessionBefore(request.sessionId, request.beforeSessionId);
		} catch (error) {
			if (!(error instanceof WorkspaceMoveInvalidError)) throw error;
			throw moveInvalid(request, error);
		}
		return;
	}
	const found = await ctx.sessionController.resolveAgent(request.sessionId);
	if ("error" in found) throw found.error;
	const activity = await ctx.waterfall("workspace/session-activity", { sessionId: request.sessionId }, () => Promise.resolve([]));
	if (activity.length > 0) {
		const error = new WorkspaceActiveSessionError(request.sessionId, activity);
		throw new RemoteError("workspace/session-active", error.message, {
			sessionId: request.sessionId,
			activity: error.activity
		}, { cause: error });
	}
	const previousDirectory = ctx.workingDirectory.get(found.agent.session);
	await ctx.workingDirectory.set(found.agent, workspace.path);
	try {
		await ctx.workspaceRegistry.moveSession(request.sessionId, workspace.id, request.beforeSessionId);
	} catch (error) {
		try {
			await ctx.workingDirectory.set(found.agent, previousDirectory);
		} catch (rollbackError) {
			throw new AggregateError([error, rollbackError], \`Session Workspace move failed and working-directory rollback failed: \${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}\`);
		}
		throw error;
	}
}
var WorkspaceCommands = class {`,
    file, 'move helper')
  text = replaceOnce(text,
    `	async insertSessionBefore(request) {
		const workspace = this.requireWorkspace(request.workspaceId);
		try {
			await workspace.insertSessionBefore(request.sessionId, request.beforeSessionId);
		} catch (error) {
			if (!(error instanceof WorkspaceMoveInvalidError)) throw error;
			throw new RemoteError("workspace/move-invalid", error.message, {
				workspaceId: request.workspaceId,
				sessionId: request.sessionId,
				...request.beforeSessionId === void 0 ? {} : { beforeSessionId: request.beforeSessionId }
			}, { cause: error });
		}
		return { workspace: workspaceView(workspace) };
	}`,
    `	async insertSessionBefore(request) {
		const workspace = this.requireWorkspace(request.workspaceId);
		await insertSessionIntoWorkspace(this.ctx, workspace, request);
		return { workspace: workspaceView(workspace) };
	}`,
    file, 'insert command')
  return replaceOnce(text,
    '\t\t\t"workspaceRegistry"\n\t\t];',
    '\t\t\t"workspaceRegistry",\n\t\t\t"sessionController",\n\t\t\t"workingDirectory"\n\t\t];',
    file, 'Host injection')
}

function patchSpec(text, file) {
  return replaceOnce(text,
    '  sessionIds: z.array(sessionId),\n  createdAt:',
    '  sessionIds: z.array(sessionId),\n  movedSessionIds: z.array(sessionId).default([]),\n  createdAt:',
    file, 'record schema')
}

function patchEntity(text, file) {
  text = replaceOnce(text,
    "import type { WorkspaceRecord } from './spec.ts'\n",
    "import type { WorkspaceRecord } from './spec.ts'\nimport { detachAccount, moveAccount, WorkspaceMoveInvalidError } from './account.js'\nexport { WorkspaceMoveInvalidError } from './account.js'\n",
    file, 'account imports')
  text = replaceOnce(text,
    `/** An insertSessionBefore request named a session or anchor not on the account (storage failures stay plain errors). */
export class WorkspaceMoveInvalidError extends Error {
  /**
   * @param message - Which id was unaccounted and where.
   */
  constructor(message: string) {
    super(message)
    this.name = 'WorkspaceMoveInvalidError'
  }
}

`,
    '', file, 'shared move error')
  text = replaceOnce(text,
    `  rememberSessionPath(id: SessionId, path: string): void
}`,
    `  rememberSessionPath(id: SessionId, path: string): void

  /** Clear an explicit assignment when its owning Workspace detaches the Session. */
  releaseMovedSession(id: SessionId, path: string): void
}`,
    file, 'host release')
  text = replaceOnce(text,
    `  async detachSession(sessionId: SessionId): Promise<void> {
    await this.mutate(record => record.sessionIds.includes(sessionId)
      ? { ...record, sessionIds: record.sessionIds.filter(id => id !== sessionId) }
      : record)
  }`,
    `  async moveSessionHere(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void> {
    await this.mutate(record => moveAccount(record, sessionId, beforeSessionId))
  }

  async detachSession(sessionId: SessionId): Promise<void> {
    const explicitlyMoved = this.record.movedSessionIds.includes(sessionId)
    await this.mutate(record => detachAccount(record, sessionId))
    if (explicitlyMoved) this.host.releaseMovedSession(sessionId, this.record.path)
  }`,
    file, 'entity move methods')
  text = replaceOnce(text,
    `        const sessionIds = changed.sessionIds.filter(
          id => this.host.candidateMatches(id, changed.path),
        )
        if (changed === current && sessionIds.length === current.sessionIds.length) {
          throw unchangedSentinel
        }
        return { ...changed, sessionIds, updatedAt: new Date().toISOString() }`,
    `        const movedSessionIds = (changed.movedSessionIds ?? []).filter(id => changed.sessionIds.includes(id))
        const sessionIds = changed.sessionIds.filter(
          id => this.host.candidateMatches(id, changed.path),
        )
        if (changed === current && sessionIds.length === current.sessionIds.length
          && movedSessionIds.length === current.movedSessionIds.length) {
          throw unchangedSentinel
        }
        return { ...changed, sessionIds, movedSessionIds, updatedAt: new Date().toISOString() }`,
    file, 'mutation pruning')
  return text
}

function patchRegistry(text, file) {
  text = replaceOnce(text,
    '  private readonly sessionPaths = new Map<SessionId, string>()\n',
    '  private readonly sessionPaths = new Map<SessionId, string>()\n  private readonly movedSessionPaths = new Map<SessionId, string>()\n',
    file, 'moved path index')
  text = replaceOnce(text,
    '    candidateMatches: (id, path) => this.sessionPaths.get(id) === path || this.missingSessionPaths.has(id),',
    `    candidateMatches: (id, path) => {
      const movedPath = this.movedSessionPaths.get(id)
      return movedPath === undefined
        ? this.sessionPaths.get(id) === path || this.missingSessionPaths.has(id)
        : movedPath === path
    },`,
    file, 'explicit membership rule')
  text = replaceOnce(text,
    `    rememberSessionPath: (id, path) => {
      this.sessionPaths.set(id, path)
      this.missingSessionPaths.delete(id)
      this.invalidSessionPaths.delete(id)
    },`,
    `    rememberSessionPath: (id, path) => {
      this.sessionPaths.set(id, path)
      this.missingSessionPaths.delete(id)
      this.invalidSessionPaths.delete(id)
    },
    releaseMovedSession: (id, path) => {
      if (this.movedSessionPaths.get(id) === path) this.movedSessionPaths.delete(id)
    },`,
    file, 'release binding')
  text = replaceOnce(text,
    '    this.validateStoredState(this.requireState())\n    this.rebuildEntities()',
    '    this.validateStoredState(this.requireState())\n    this.rebuildMovedSessionPaths()\n    this.rebuildEntities()',
    file, 'startup moved index')
  text = replaceOnce(text,
    `  insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      if (!state.workspaceIds.includes(id)) throw new WorkspaceOrderInvalidError(id)
      if (beforeId !== undefined && !state.workspaceIds.includes(beforeId)) {
        throw new WorkspaceOrderInvalidError(beforeId)
      }
      if (beforeId === id) return state.workspaceIds
      const without = state.workspaceIds.filter(workspaceId => workspaceId !== id)
      const at = beforeId === undefined ? without.length : without.indexOf(beforeId)
      const workspaceIds = [...without.slice(0, at), id, ...without.slice(at)]
      if (sameIds(workspaceIds, state.workspaceIds)) return state.workspaceIds
      await this.setState({ ...state, workspaceIds })
      return workspaceIds
    })
  }`,
    `  insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      if (!state.workspaceIds.includes(id)) throw new WorkspaceOrderInvalidError(id)
      if (beforeId !== undefined && !state.workspaceIds.includes(beforeId)) {
        throw new WorkspaceOrderInvalidError(beforeId)
      }
      if (beforeId === id) return state.workspaceIds
      const without = state.workspaceIds.filter(workspaceId => workspaceId !== id)
      const at = beforeId === undefined ? without.length : without.indexOf(beforeId)
      const workspaceIds = [...without.slice(0, at), id, ...without.slice(at)]
      if (sameIds(workspaceIds, state.workspaceIds)) return state.workspaceIds
      await this.setState({ ...state, workspaceIds })
      return workspaceIds
    })
  }

  /** Move one Session to an explicit Workspace account, independent of its immutable header. */
  async moveSession(sessionId: SessionId, targetWorkspaceId: WorkspaceId, beforeSessionId?: SessionId): Promise<Workspace> {
    return this.enqueueOperation(async () => {
      const target = this.entities.get(targetWorkspaceId)
      if (target === undefined) {
        throw new WorkspaceMoveInvalidError(\`cannot move session '\${sessionId}' to missing workspace '\${targetWorkspaceId}'\`)
      }
      const previousPath = this.movedSessionPaths.get(sessionId)
      this.movedSessionPaths.set(sessionId, target.path)
      try {
        await target.moveSessionHere(sessionId, beforeSessionId)
      } catch (error) {
        if (previousPath === undefined) this.movedSessionPaths.delete(sessionId)
        else this.movedSessionPaths.set(sessionId, previousPath)
        throw error
      }
      for (const entity of this.entities.values()) {
        if (entity.id === target.id) continue
        try {
          await entity.detachSession(sessionId)
        } catch (error) {
          this.ctx.logger.warn(\`workspace '\${entity.id}' could not prune moved session '\${sessionId}': \${String(error)}\`)
        }
      }
      return target
    })
  }`,
    file, 'registry move method')
  text = replaceOnce(text,
    '      sessionIds: [],\n      createdAt: now,',
    '      sessionIds: [],\n      movedSessionIds: [],\n      createdAt: now,',
    file, 'new record defaults')
  text = replaceOnce(text,
    '          sessionIds,\n          createdAt,',
    '          sessionIds,\n          movedSessionIds: [],\n          createdAt,',
    file, 'bootstrap record defaults')
  text = replaceOnce(text,
    '      await this.requireTable().delete(id)\n    } catch (error) {',
    '      await this.requireTable().delete(id)\n      this.rebuildMovedSessionPaths()\n    } catch (error) {',
    file, 'delete moved index')
  text = replaceOnce(text,
    `    const paths = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId>()
    for (const [id, record] of table.entries()) {
      const pathHolder = paths.get(record.path)
      if (pathHolder !== undefined) {
        throw new Error(
          \`workspace domain is inconsistent: path '\${record.path}' is claimed \`
          + \`by both workspace '\${pathHolder}' and workspace '\${id}'\`,
        )
      }
      paths.set(record.path, id)
      for (const sessionId of record.sessionIds) {
        const holder = accounted.get(sessionId)
        if (holder !== undefined) {
          throw new Error(
            \`workspace domain is inconsistent: session '\${sessionId}' is accounted \`
            + \`by both workspace '\${holder}' and workspace '\${id}'\`,
          )
        }
        accounted.set(sessionId, id)
      }
    }`,
    `    const paths = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId[]>()
    const explicitlyMoved = new Map<SessionId, WorkspaceId>()
    for (const [id, record] of table.entries()) {
      const pathHolder = paths.get(record.path)
      if (pathHolder !== undefined) {
        throw new Error(
          \`workspace domain is inconsistent: path '\${record.path}' is claimed \`
          + \`by both workspace '\${pathHolder}' and workspace '\${id}'\`,
        )
      }
      paths.set(record.path, id)
      for (const sessionId of record.sessionIds) {
        const owners = accounted.get(sessionId) ?? []
        owners.push(id)
        accounted.set(sessionId, owners)
        if (!record.movedSessionIds.includes(sessionId)) continue
        const movedHolder = explicitlyMoved.get(sessionId)
        if (movedHolder !== undefined && movedHolder !== id) {
          throw new Error(
            \`workspace domain is inconsistent: session '\${sessionId}' is explicitly moved to both workspace \`
            + \`'\${movedHolder}' and workspace '\${id}'\`,
          )
        }
        explicitlyMoved.set(sessionId, id)
      }
      for (const sessionId of record.movedSessionIds) {
        if (!record.sessionIds.includes(sessionId)) {
          throw new Error(\`workspace domain is inconsistent: workspace '\${id}' marks unaccounted session '\${sessionId}' as moved\`)
        }
      }
    }
    for (const [sessionId, owners] of accounted) {
      if (owners.length > 1 && !explicitlyMoved.has(sessionId)) {
        throw new Error(
          \`workspace domain is inconsistent: session '\${sessionId}' is accounted \`
          + \`by both workspace '\${owners[0]}' and workspace '\${owners[1]}'\`,
        )
      }
    }`,
    file, 'one-owner validation')
  text = replaceOnce(text,
    `  private rebuildEntities(): void {`,
    `  private rebuildMovedSessionPaths(): void {
    this.movedSessionPaths.clear()
    for (const [, record] of this.requireTable().entries()) {
      for (const sessionId of record.movedSessionIds) this.movedSessionPaths.set(sessionId, record.path)
    }
  }

  private rebuildEntities(): void {`,
    file, 'moved index rebuild')
  text = replaceOnce(text,
    '        if (this.host.candidateMatches(sessionId, record.path)) continue',
    '        if (this.movedSessionPaths.has(sessionId) || this.host.candidateMatches(sessionId, record.path)) continue',
    file, 'intentional filtered source')
  return text
}

function patchBundle(text, file) {
  text = replaceOnce(text,
    'var WorkspaceEntity = class {',
    `function moveAccount(record, sessionId, beforeSessionId) {
	const without = record.sessionIds.filter((id) => id !== sessionId);
	if (beforeSessionId !== void 0 && !without.includes(beforeSessionId)) throw new WorkspaceMoveInvalidError(\`cannot move session '\${sessionId}' before '\${beforeSessionId}' in workspace '\${record.path}': the anchor session is not accounted\`);
	const at = beforeSessionId === void 0 ? 0 : without.indexOf(beforeSessionId);
	return {
		...record,
		sessionIds: [
			...without.slice(0, at),
			sessionId,
			...without.slice(at)
		],
		movedSessionIds: [
			sessionId,
			...(record.movedSessionIds ?? []).filter((id) => id !== sessionId)
		]
	};
}
function detachAccount(record, sessionId) {
	if (!record.sessionIds.includes(sessionId) && !(record.movedSessionIds ?? []).includes(sessionId)) return record;
	return {
		...record,
		sessionIds: record.sessionIds.filter((id) => id !== sessionId),
		movedSessionIds: (record.movedSessionIds ?? []).filter((id) => id !== sessionId)
	};
}
var WorkspaceEntity = class {`,
    file, 'account helpers')
  text = replaceOnce(text,
    `	async detachSession(sessionId) {
		await this.mutate((record) => record.sessionIds.includes(sessionId) ? {
			...record,
			sessionIds: record.sessionIds.filter((id) => id !== sessionId)
		} : record);
	}`,
    `	async moveSessionHere(sessionId, beforeSessionId) {
		await this.mutate((record) => moveAccount(record, sessionId, beforeSessionId));
	}
	async detachSession(sessionId) {
		const explicitlyMoved = this.record.movedSessionIds.includes(sessionId);
		await this.mutate((record) => detachAccount(record, sessionId));
		if (explicitlyMoved) this.host.releaseMovedSession(sessionId, this.record.path);
	}`,
    file, 'entity move methods')
  text = replaceOnce(text,
    `				const sessionIds = changed.sessionIds.filter((id) => this.host.candidateMatches(id, changed.path));
				if (changed === current && sessionIds.length === current.sessionIds.length) throw unchangedSentinel;
				return {
					...changed,
					sessionIds,
					updatedAt: (/* @__PURE__ */ new Date()).toISOString()
				};`,
    `				const movedSessionIds = (changed.movedSessionIds ?? []).filter((id) => changed.sessionIds.includes(id));
				const sessionIds = changed.sessionIds.filter((id) => this.host.candidateMatches(id, changed.path));
				if (changed === current && sessionIds.length === current.sessionIds.length && movedSessionIds.length === current.movedSessionIds.length) throw unchangedSentinel;
				return {
					...changed,
					sessionIds,
					movedSessionIds,
					updatedAt: (/* @__PURE__ */ new Date()).toISOString()
				};`,
    file, 'mutation pruning')
  text = replaceOnce(text,
    '\tsessionIds: z$1.array(sessionId),\n\tcreatedAt:',
    '\tsessionIds: z$1.array(sessionId),\n\tmovedSessionIds: z$1.array(sessionId).default([]),\n\tcreatedAt:',
    file, 'record schema')
  text = replaceOnce(text,
    '\tsessionPaths = /* @__PURE__ */ new Map();\n',
    '\tsessionPaths = /* @__PURE__ */ new Map();\n\tmovedSessionPaths = /* @__PURE__ */ new Map();\n',
    file, 'moved path index')
  text = replaceOnce(text,
    '		candidateMatches: (id, path) => this.sessionPaths.get(id) === path || this.missingSessionPaths.has(id),',
    `		candidateMatches: (id, path) => {
			const movedPath = this.movedSessionPaths.get(id);
			return movedPath === void 0 ? this.sessionPaths.get(id) === path || this.missingSessionPaths.has(id) : movedPath === path;
		},`,
    file, 'explicit membership rule')
  text = replaceOnce(text,
    `		rememberSessionPath: (id, path) => {
			this.sessionPaths.set(id, path);
			this.missingSessionPaths.delete(id);
			this.invalidSessionPaths.delete(id);
		}`,
    `		rememberSessionPath: (id, path) => {
			this.sessionPaths.set(id, path);
			this.missingSessionPaths.delete(id);
			this.invalidSessionPaths.delete(id);
		},
		releaseMovedSession: (id, path) => {
			if (this.movedSessionPaths.get(id) === path) this.movedSessionPaths.delete(id);
		}`,
    file, 'release binding')
  text = replaceOnce(text,
    '		this.validateStoredState(this.requireState());\n\t\tthis.rebuildEntities();',
    '		this.validateStoredState(this.requireState());\n\t\tthis.rebuildMovedSessionPaths();\n\t\tthis.rebuildEntities();',
    file, 'startup moved index')
  text = replaceOnce(text,
    '\t\t\treturn workspaceIds;\n\t\t});\n\t}\n\t/**\n\t* The registry-global archive set',
    `\t\t\treturn workspaceIds;
\t\t});
\t}
\tasync moveSession(sessionId, targetWorkspaceId, beforeSessionId) {
\t\treturn this.enqueueOperation(async () => {
\t\t\tconst target = this.entities.get(targetWorkspaceId);
\t\t\tif (target === void 0) throw new WorkspaceMoveInvalidError(\`cannot move session '\${sessionId}' to missing workspace '\${targetWorkspaceId}'\`);
\t\t\tconst previousPath = this.movedSessionPaths.get(sessionId);
\t\t\tthis.movedSessionPaths.set(sessionId, target.path);
\t\t\ttry {
\t\t\t\tawait target.moveSessionHere(sessionId, beforeSessionId);
\t\t\t} catch (error) {
\t\t\t\tif (previousPath === void 0) this.movedSessionPaths.delete(sessionId);
\t\t\t\telse this.movedSessionPaths.set(sessionId, previousPath);
\t\t\t\tthrow error;
\t\t\t}
\t\t\tfor (const entity of this.entities.values()) {
\t\t\t\tif (entity.id === target.id) continue;
\t\t\t\ttry {
\t\t\t\t\tawait entity.detachSession(sessionId);
\t\t\t\t} catch (error) {
\t\t\t\t\tthis.ctx.logger.warn(\`workspace '\${entity.id}' could not prune moved session '\${sessionId}': \${String(error)}\`);
\t\t\t\t}
\t\t\t}
\t\t\treturn target;
\t\t});
\t}
\t/**
\t* The registry-global archive set`,
    file, 'registry move method')
  text = replaceOnce(text,
    '\t\t\tsessionIds: [],\n\t\t\tcreatedAt: now,',
    '\t\t\tsessionIds: [],\n\t\t\tmovedSessionIds: [],\n\t\t\tcreatedAt: now,',
    file, 'new record defaults')
  text = replaceOnce(text,
    '\t\t\t\t\tsessionIds,\n\t\t\t\t\tcreatedAt,',
    '\t\t\t\t\tsessionIds,\n\t\t\t\t\tmovedSessionIds: [],\n\t\t\t\t\tcreatedAt,',
    file, 'bootstrap record defaults')
  text = replaceOnce(text,
    '\t\t\tawait this.requireTable().delete(id);\n\t\t} catch (error) {',
    '\t\t\tawait this.requireTable().delete(id);\n\t\t\tthis.rebuildMovedSessionPaths();\n\t\t} catch (error) {',
    file, 'delete moved index')
  text = replaceOnce(text,
    `		const paths = /* @__PURE__ */ new Map();
		const accounted = /* @__PURE__ */ new Map();
		for (const [id, record] of table.entries()) {
			const pathHolder = paths.get(record.path);
			if (pathHolder !== void 0) throw new Error(\`workspace domain is inconsistent: path '\${record.path}' is claimed by both workspace '\${pathHolder}' and workspace '\${id}'\`);
			paths.set(record.path, id);
			for (const sessionId of record.sessionIds) {
				const holder = accounted.get(sessionId);
				if (holder !== void 0) throw new Error(\`workspace domain is inconsistent: session '\${sessionId}' is accounted by both workspace '\${holder}' and workspace '\${id}'\`);
				accounted.set(sessionId, id);
			}
		}`,
    `		const paths = /* @__PURE__ */ new Map();
		const accounted = /* @__PURE__ */ new Map();
		const explicitlyMoved = /* @__PURE__ */ new Map();
		for (const [id, record] of table.entries()) {
			const pathHolder = paths.get(record.path);
			if (pathHolder !== void 0) throw new Error(\`workspace domain is inconsistent: path '\${record.path}' is claimed by both workspace '\${pathHolder}' and workspace '\${id}'\`);
			paths.set(record.path, id);
			for (const sessionId of record.sessionIds) {
				const owners = accounted.get(sessionId) ?? [];
				owners.push(id);
				accounted.set(sessionId, owners);
				if (!record.movedSessionIds.includes(sessionId)) continue;
				const movedHolder = explicitlyMoved.get(sessionId);
				if (movedHolder !== void 0 && movedHolder !== id) throw new Error(\`workspace domain is inconsistent: session '\${sessionId}' is explicitly moved to both workspace '\${movedHolder}' and workspace '\${id}'\`);
				explicitlyMoved.set(sessionId, id);
			}
			for (const sessionId of record.movedSessionIds) if (!record.sessionIds.includes(sessionId)) throw new Error(\`workspace domain is inconsistent: workspace '\${id}' marks unaccounted session '\${sessionId}' as moved\`);
		}
		for (const [sessionId, owners] of accounted) if (owners.length > 1 && !explicitlyMoved.has(sessionId)) throw new Error(\`workspace domain is inconsistent: session '\${sessionId}' is accounted by both workspace '\${owners[0]}' and workspace '\${owners[1]}'\`);`,
    file, 'one-owner validation')
  text = replaceOnce(text,
    '\trebuildEntities() {',
    `	rebuildMovedSessionPaths() {
		this.movedSessionPaths.clear();
		for (const [, record] of this.requireTable().entries()) for (const sessionId of record.movedSessionIds) this.movedSessionPaths.set(sessionId, record.path);
	}
	rebuildEntities() {`,
    file, 'moved index rebuild')
  text = replaceOnce(text,
    '				if (this.host.candidateMatches(sessionId, record.path)) continue;',
    '				if (this.movedSessionPaths.has(sessionId) || this.host.candidateMatches(sessionId, record.path)) continue;',
    file, 'intentional filtered source')
  return text
}

function patchSpecTypes(text, file) {
  text = replaceOnce(text,
    '    sessionIds: z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>;\n    createdAt:',
    '    sessionIds: z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>;\n    movedSessionIds: z.ZodDefault<z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>>;\n    createdAt:',
    file, 'schema declaration')
  return replaceOnce(text,
    '            sessionIds: SessionId[];\n            createdAt: string;',
    '            sessionIds: SessionId[];\n            movedSessionIds: SessionId[];\n            createdAt: string;',
    file, 'record declaration')
}

function patchEntityTypes(text, file) {
  text = replaceOnce(text,
    '    rememberSessionPath(id: SessionId, path: string): void;\n}',
    '    rememberSessionPath(id: SessionId, path: string): void;\n    releaseMovedSession(id: SessionId, path: string): void;\n}',
    file, 'host release declaration')
  return replaceOnce(text,
    '    insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>;\n    detachSession',
    '    insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>;\n    moveSessionHere(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>;\n    detachSession',
    file, 'entity move declaration')
}

function patchRegistryTypes(text, file) {
  return replaceOnce(text,
    '    insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>;\n',
    '    insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>;\n    moveSession(sessionId: SessionId, targetWorkspaceId: WorkspaceId, beforeSessionId?: SessionId): Promise<Workspace>;\n',
    file, 'registry move declaration')
}

/** Patch durable Session moves into the published Workspace registry. */
export function patchSessionWorkspaceMove(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const controllerRoot = join(runtimeRoot, CONTROLLER_PACKAGE)
  const uiRoot = join(runtimeRoot, UI_PACKAGE)
  const updates = new Map()
  const edit = (relative, transform) => {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    const expected = EXPECTED[relative]
    const beforeHash = sha256(original)
    if (expected.patched !== null && beforeHash === expected.patched) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine) {
      throw new Error(`${relative}: session workspace move content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (expected.patched !== null && sha256(updated) !== expected.patched) {
      throw new Error(`${relative}: session workspace move patched content hash mismatch`)
    }
    updates.set(path, updated)
  }
  const helper = (relative, content) => {
    const path = join(packageRoot, relative)
    if (existsSync(path) && readFileSync(path, 'utf8') !== content) {
      throw new Error(`${relative}: session workspace move helper differs from the expected local patch`)
    }
    updates.set(path, content)
  }
  const controllerEdit = (relative, transform) => {
    const path = join(controllerRoot, relative)
    const original = readFileSync(path, 'utf8')
    const expected = CONTROLLER_EXPECTED[relative]
    const beforeHash = sha256(original)
    if (expected.patched !== null && beforeHash === expected.patched) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine) {
      throw new Error(`${relative}: session workspace move controller content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (expected.patched !== null && sha256(updated) !== expected.patched) {
      throw new Error(`${relative}: session workspace move controller patched content hash mismatch`)
    }
    updates.set(path, updated)
  }
  const controllerHelper = (relative, content) => {
    const path = join(controllerRoot, relative)
    if (existsSync(path) && readFileSync(path, 'utf8') !== content) {
      throw new Error(`${relative}: session workspace move controller helper differs from the expected local patch`)
    }
    updates.set(path, content)
  }
  const uiEdit = (relative, transform) => {
    const path = join(uiRoot, relative)
    const original = readFileSync(path, 'utf8')
    const expected = UI_EXPECTED[relative]
    const beforeHash = sha256(original)
    if (expected.patched !== null && beforeHash === expected.patched) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine) {
      throw new Error(`${relative}: session workspace move client content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (expected.patched !== null && sha256(updated) !== expected.patched) {
      throw new Error(`${relative}: session workspace move client patched content hash mismatch`)
    }
    updates.set(path, updated)
  }

  helper('src/account.js', ACCOUNT)
  helper('lib/types/account.d.ts', ACCOUNT_TYPES)
  edit('src/spec.ts', patchSpec)
  edit('src/entity.ts', patchEntity)
  edit('src/index.ts', patchRegistry)
  edit('lib/index.js', patchBundle)
  edit('lib/types/spec.d.ts', patchSpecTypes)
  edit('lib/types/entity.d.ts', patchEntityTypes)
  edit('lib/types/index.d.ts', patchRegistryTypes)
  controllerHelper('src/session-move.js', SESSION_MOVE)
  controllerHelper('lib/types/session-move.d.ts', SESSION_MOVE_TYPES)
  controllerEdit('package.json', patchControllerPackage)
  controllerEdit('src/index.ts', patchControllerIndex)
  controllerEdit('src/commands.ts', patchControllerCommands)
  controllerEdit('lib/index.js', patchControllerBundle)
  uiEdit('src/client/index.ts', patchClientIndex)
  uiEdit('src/client/contract/slots.ts', patchClientSlots)
  uiEdit('src/client/toast/register.ts', patchClientToasts)
  uiEdit('src/client/locales.ts', patchClientLocales)
  uiEdit('src/client/rows/WorkspaceBrowser.tsx', patchClientBrowser)
  uiEdit('src/client/rows/Rows.tsx', patchClientRows)
  uiEdit('src/client/rows/Rows.module.css', patchClientRowsStyles)
  uiEdit('lib/types/client/contract/slots.d.ts', patchClientSlotTypes)
  uiEdit('lib/types/client/rows/Rows.d.ts', patchClientRowTypes)
  uiEdit('lib/client.js', patchClientBundle)

  for (const [path, text] of updates) writeFileSync(path, text)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  try {
    patchSessionWorkspaceMove(runtimeRoot)
    console.log(`Patched Session Workspace moves in ${runtimeRoot}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
