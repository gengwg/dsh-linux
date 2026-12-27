import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const CONTROLLER_PACKAGE = 'node_modules/@deepseek-ai/dsh-api-workspace-controller'
const CONTROLLER_EXPECTED = {
  'src/index.ts': { pristine: '8b678519670309966a0eee2ec74af3449c73aa4e709d1a65c82939c2d74b2d19', patched: '80a0b9d47218bb1007e6ca44b5335569cce62aa150e336621ec13a98481f801b' },
  'src/commands.ts': { pristine: 'd07bb4931e21449320610256680340d3712771eb07758fb04d87f5c397f86c10', patched: '81a6722d8ab2ef51eb12522daf501a26789f5e9020a58da3434aeade789bc190' },
  'lib/index.js': { pristine: '6ab21c176586473de03a08e855e85eb1d8497927fc94b5f18ee8630911d401d0', patched: '4674f466c3bb384d057a1c9f328ac24e4970ba354eb77f56efa72f76c52a5b8f' },
}
const UI_PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
// `pristine` is the release, or the activity-order patch's output where that
// patch runs first. `patched` is this patch's output; `final` lists states
// produced by later local UI patches, which must be accepted unchanged.
const UI_EXPECTED = {
  'src/client/index.ts': { pristine: '5c78de8191cd392b103f3b3db9bdfa365f3c52194bde7a39fb1dccc510856ce0', patched: '55d4baba265d63e72090cde341ee2f7fb0ca2cf75b627d4b38b624204c164440' },
  'src/client/contract/slots.ts': { pristine: '00e82312757e5ac321c14eb116300277e4fbf2e725ca566ddab1d7880daa6796', patched: 'cfff9eb1bb7bfd7e4ff61a09d61a53695b235b0dd07f77a7e5d0ed11a1e41632' },
  'src/client/toast/register.ts': { pristine: 'befe1a0624b179ecd64da59c2026de50a55cd0b883fd8333469f694942498ab9', patched: '054de41d124853198e717afda2f997538ff656a5865b44006a112affeb1d2860' },
  'src/client/locales.ts': { pristine: 'ae689203abff5592dcfcfc0926f0365c55f62394b6d7e9946dbbadf5840cb1d1', patched: '468b77a98b535f3b0c55da236e1cdaf04929cbf0fe07ce99a7104573808e1596' },
  'src/client/rows/WorkspaceBrowser.tsx': { pristine: '2bbb6e425ce99ec0679c7336103fbf085f64ec14f75ef0c5cc651a266ce63a8f', patched: '49998a6501452f97f3c14889aeba6cf66d43e843f643866b8a30d7a1210547cf', final: ['18bc90bb4e0e4375d5ac01d075fc1eb1a98a1ff6e8a92b551a6ba8e058328adb'] },
  'src/client/rows/Rows.tsx': { pristine: '1a9d0650e623da8fab7510ea13fc93aec05479acb63f2279f9e0fbb909d6d04f', patched: 'b53b649e8dc000c266eec56b277f6cb7c2cfa476542f9ce9a3141db7f9535021', final: ['921138d6a09e70bcf0c191263bad07c0165623e762151c5ff0c8a52dc98c7272'] },
  'src/client/rows/Rows.module.css': { pristine: '672f775f2ab09494cb6490de88733c2ef2f266a939c4ab7e3093e2ce8ff373ef', patched: '82a153a58f8b77ea4aae231fc9c43a382c582e4fa1d51c925792bdd37f40af44' },
  'lib/client.js': { pristine: '9ee71e2f01e001822577efac676b39cb4abe1ac618579ff617b9f00427c73454', patched: '2ae5407fef980563c157356801f582946a771c7c4e5a20a56956383fac32d5c6', final: ['e4c9461469c06e293d4f9b51f61892e159c7ea9c64be2d6c6f3b143a073b8b7a'] },
  'lib/types/client/contract/slots.d.ts': { pristine: '853822bac10fbade219d422ad752ab080944d13c7161548cb5e63f58a5543a0b', patched: '90c03a756c43b63cec1c929275819c62d276d76fc2e0e8a2739d43c2272cdaea' },
  'lib/types/client/rows/Rows.d.ts': { pristine: '15a1ffcfc0e9f29d2d37bed2811a6470a7ce3af504939a7c4e999a954e881cfa', patched: '294412272bc33031bdf1283f34d4334722dc80c9fb0d09238e71f4a69b6e3a69' },
}
const sha256 = text => createHash('sha256').update(text).digest('hex')
const isAlreadyPatched = (expected, hash) => hash === expected.patched || expected.final?.includes(hash) === true
let writeGeneration = 0

/** Remove leftovers of an interrupted update; surviving files resolve forward on the next hash-checked run. */
function sweepUpdateLeftovers(root) {
  for (const entry of readdirSync(root)) {
    const path = join(root, entry)
    const stat = statSync(path, { throwIfNoEntry: false })
    if (stat === undefined) continue
    if (stat.isDirectory()) sweepUpdateLeftovers(path)
    else {
      const match = /\.session-move-(\d+)-\d+\.(tmp|bak)$/.exec(entry)
      if (match === null) continue
      const owner = Number(match[1])
      // PID-only ownership is conservative: a reused pid can keep a leftover
      // longer, but an in-flight backup is never deleted.
      if (!Number.isSafeInteger(owner) || !processAlive(owner)) rmSync(path, { force: true })
    }
  }
}

const PATCH_LOCK = '.session-move-patch.lock'
// Long enough for a lock winner to publish its pid after mkdirSync; an older
// pid-less lock directory is treated as abandoned.
const UNPUBLISHED_LOCK_STALE_MS = 30_000

const processAlive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** The process start time Linux reports for a pid; elsewhere liveness alone guards the lock. */
function processStartTime(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const close = stat.lastIndexOf(')')
    return stat.slice(close + 2).split(' ')[19]
  } catch {
    return undefined
  }
}

/** Claim the patch lock so a concurrent run cannot sweep an in-flight transaction. */
function acquirePatchLock(runtimeRoot) {
  const lockDir = join(runtimeRoot, PATCH_LOCK)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(lockDir)
      try {
        writeFileSync(join(lockDir, 'pid'), `${process.pid}\n${processStartTime(process.pid) ?? ''}`)
      } catch (writeError) {
        rmSync(lockDir, { recursive: true, force: true })
        throw writeError
      }
      return lockDir
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      let owner = NaN
      let started = ''
      let published = true
      try {
        const [pid, startTime] = readFileSync(join(lockDir, 'pid'), 'utf8').split(/\r?\n/)
        owner = Number(pid)
        started = startTime ?? ''
      } catch {
        published = false
      }
      let age
      try {
        age = Date.now() - statSync(lockDir).mtimeMs
      } catch {
        continue
      }
      // A just-created directory may belong to a live run that has not published
      // its pid yet; only an old unpublished lock is stale.
      const stale = published
        ? !Number.isSafeInteger(owner)
          || !processAlive(owner)
          || (started !== '' && processStartTime(owner) !== started)
        : age > UNPUBLISHED_LOCK_STALE_MS
      if (stale) {
        rmSync(lockDir, { recursive: true, force: true })
        continue
      }
      throw new Error(`another Session move patch run is in progress (lock: ${lockDir})`)
    }
  }
  throw new Error(`another Session move patch run is in progress (lock: ${lockDir})`)
}

/** Apply staged runtime writes as one rollback-capable transaction. */
export function commitRuntimeUpdates(updates) {
  const generation = `${process.pid}-${++writeGeneration}`
  const staged = []
  const backups = []
  const stagedHashes = new Map()
  try {
    for (const [path, text] of updates) {
      const temporary = `${path}.session-move-${generation}.tmp`
      try {
        writeFileSync(temporary, text)
      } catch (error) {
        rmSync(temporary, { force: true })
        throw error
      }
      stagedHashes.set(path, sha256(text))
      staged.push([path, temporary])
    }
    for (const [path] of updates) {
      const backup = `${path}.session-move-${generation}.bak`
      const existed = existsSync(path)
      if (existed) cpSync(path, backup, { recursive: true })
      backups.push([path, backup, existed])
    }
    for (const [path, temporary] of staged) renameSync(temporary, path)
  } catch (error) {
    const rollbackErrors = []
    const failedBackups = new Set()
    for (const [path, backup, existed] of backups) {
      try {
        if (existed) renameSync(backup, path)
        else if (!existsSync(path)) continue // a new file that never reached rename is already absent
        else if (sha256(readFileSync(path, 'utf8')) === stagedHashes.get(path)) rmSync(path, { recursive: true, force: true })
        else rollbackErrors.push(new Error(`rollback skipped ${path}: its content differs from the staged update`))
      } catch (rollbackError) {
        failedBackups.add(backup)
        rollbackErrors.push(new Error(`rollback failed for ${path}: ${rollbackError.message}`, { cause: rollbackError }))
      }
    }
    for (const [, temporary] of staged) rmSync(temporary, { force: true })
    // Keep a failed restore's backup: it is now the only copy of the original.
    for (const [, backup] of backups) if (!failedBackups.has(backup)) rmSync(backup, { recursive: true, force: true })
    if (rollbackErrors.length > 0) throw new AggregateError([error, ...rollbackErrors], 'runtime update and rollback both failed')
    throw error
  }
  for (const [, backup] of backups) rmSync(backup, { recursive: true, force: true })
}

// Upstream keeps Workspace membership apart from a Session's directory, so a
// move is a directory change, a membership change and an environment record,
// each through the service that owns it.
const SESSION_MOVE = `import { WorkspaceActiveSessionError, WorkspaceMoveInvalidError } from '@deepseek-ai/dsh-workspace'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

function moveInvalid(request, error) {
  return new RemoteError('workspace/move-invalid', error.message, {
    workspaceId: request.workspaceId,
    sessionId: request.sessionId,
    ...request.beforeSessionId === undefined ? {} : { beforeSessionId: request.beforeSessionId },
  }, { cause: error })
}

const sessionMoveTails = new Map()

function queueSessionMove(sessionId, action) {
  const previous = sessionMoveTails.get(sessionId) ?? Promise.resolve()
  const pending = previous.then(action, action)
  const tracked = pending.finally(() => {
    if (sessionMoveTails.get(sessionId) === tracked) sessionMoveTails.delete(sessionId)
  })
  sessionMoveTails.set(sessionId, tracked)
  return tracked
}

async function assertInactive(ctx, sessionId) {
  const activity = await ctx.waterfall(
    'workspace/session-activity', { sessionId }, () => Promise.resolve([]),
  )
  if (activity.length === 0) return
  const error = new WorkspaceActiveSessionError(sessionId, activity)
  throw new RemoteError('workspace/session-active', error.message, { sessionId, activity }, { cause: error })
}

/** Recheck activity inside the working-directory access waterfall before its commit. */
export async function admitDirectoryMove(ctx, sessionId, next) {
  await assertInactive(ctx, sessionId)
  return next()
}

async function relocateSession(ctx, workspace, { sessionId, beforeSessionId }) {
  const found = await ctx.sessionController.resolveAgent(sessionId)
  if ('error' in found) throw found.error
  const { agent } = found
  await assertInactive(ctx, sessionId)
  const owner = ctx.workspaceRegistry.list().find(candidate => candidate.sessionIds.includes(sessionId))
  const previousAnchor = owner?.sessionIds[owner.sessionIds.indexOf(sessionId) + 1]
  const previousDirectory = ctx.workingDirectory.get(agent.session)
  // The directory goes first: when it is refused, or the Host stops here, the
  // Session is still in its Workspace and the drag can be repeated.
  await ctx.workingDirectory.set(agent, ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId))
  try {
    await owner?.detachSession(sessionId)
    await workspace.attachSession(sessionId)
    if (beforeSessionId !== undefined) await workspace.insertSessionBefore(sessionId, beforeSessionId)
    // The last record wins, so later turns get the target Workspace's folders.
    agent.session.append('environment/change', { id: workspace.defaultEnvironmentId })
  } catch (error) {
    const rollbackErrors = []
    const undo = async (step) => {
      try { await step() } catch (rollbackError) { rollbackErrors.push(rollbackError) }
    }
    await undo(() => workspace.detachSession(sessionId))
    if (owner !== undefined) {
      await undo(async () => {
        await owner.attachSession(sessionId)
        await owner.insertSessionBefore(sessionId, owner.sessionIds.includes(previousAnchor) ? previousAnchor : undefined)
      })
    }
    await undo(() => ctx.workingDirectory.set(agent, previousDirectory))
    if (rollbackErrors.length === 0) throw error
    const first = rollbackErrors[0]
    throw new AggregateError(
      [error, ...rollbackErrors],
      \`Session Workspace move failed and rollback failed: \${first instanceof Error ? first.message : String(first)}\`,
    )
  }
}

/** Insert into the current account by reorder, or perform a real cross-Workspace move. */
export async function insertSessionIntoWorkspace(ctx, workspace, request) {
  const { sessionId, beforeSessionId } = request
  if (workspace.sessionIds.includes(sessionId)) {
    try {
      await workspace.insertSessionBefore(sessionId, beforeSessionId)
    } catch (error) {
      if (!(error instanceof WorkspaceMoveInvalidError)) throw error
      throw moveInvalid(request, error)
    }
    return
  }
  if (beforeSessionId !== undefined && !workspace.sessionIds.includes(beforeSessionId)) {
    throw moveInvalid(request, new WorkspaceMoveInvalidError(
      \`cannot move session '\${sessionId}' before '\${beforeSessionId}' in workspace '\${workspace.id}': the anchor session is not accounted\`,
    ))
  }
  return queueSessionMove(sessionId, async () => {
    if (ctx.get('agents') === undefined) {
      throw new RemoteError('gateway/internal', 'workspace activity provider is unavailable', { sessionId })
    }
    // A turn can wake between the check and the directory commit; the access
    // hook refuses it there, and stays installed through any rollback.
    const release = ctx.on('working-directory/access', (access, next) =>
      access.agent.session.id === sessionId ? admitDirectoryMove(ctx, sessionId, next) : next())
    try {
      await relocateSession(ctx, workspace, request)
    } finally {
      release()
    }
  })
}
`

const SESSION_MOVE_TYPES = `import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { Workspace } from '@deepseek-ai/dsh-workspace';
import type { WorkspaceInsertSessionBeforeRequest } from './types.ts';
export declare function admitDirectoryMove(ctx: Context, sessionId: SessionId, next: () => Promise<string>): Promise<string>;
export declare function insertSessionIntoWorkspace(ctx: Context, workspace: Workspace, request: WorkspaceInsertSessionBeforeRequest): Promise<void>;
`

function replaceOnce(text, before, after, file, name) {
  const count = text.split(before).length - 1
  if (count === 1) return text.replace(before, after)
  if (count === 0 && text.split(after).length - 1 === 1) return text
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
    ['Не удалось создать новую сессию: {message}', 'Не удалось переместить сессию: {message}'],
    ['Falha na nova sessão: {message}', 'Falha ao mover a sessão: {message}'],
  ]
  for (const [original, translated] of entries) {
    if (text.includes(`'toast.sessionMoveFailed': '${translated}'`)) continue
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
  leave: () => void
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
    '      className={clsx(css.projectRow, menuOpen && css.menuOpen, sessionDrop?.active && css.sessionMoveTarget)}\n      data-session-move-target={sessionDrop?.active ? true : undefined}',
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
      onDragLeave={sessionDrop === undefined ? undefined : (e) => {
        const related = e.relatedTarget as Node | null
        if (related === null || !e.currentTarget.contains(related)) sessionDrop.leave()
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
    }).catch((error: unknown) => {
      console.warn('session move did not complete', error)
    })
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
        leave: () => { setSessionMoveTarget(current => current === group.key ? null : current) },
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
    '              insertWorkspaceBefore={reorderWorkspace}\n              revealSessionId={revealSessionId}',
    '              insertWorkspaceBefore={reorderWorkspace}\n              moveSessionToWorkspace={moveSessionToWorkspace}\n              revealSessionId={revealSessionId}',
    file, 'browser move binding')
}

function patchClientBundle(text, file) {
  text = replaceOnce(text,
    'insertWorkspaceBefore:async(workspaceId,beforeWorkspaceId)=>{await workspaces.insertBefore(workspaceId,beforeWorkspaceId)},unarchiveSession:',
    'insertWorkspaceBefore:async(workspaceId,beforeWorkspaceId)=>{await workspaces.insertBefore(workspaceId,beforeWorkspaceId)},moveSessionToWorkspace:async(sessionId,targetWorkspaceId)=>{try{await workspaces.insertSessionBefore(targetWorkspaceId,sessionId)}catch(reason){const message=reason instanceof Error?reason.message:String(reason);notify({kind:`sessionMoveFailed`,message});throw reason}},unarchiveSession:',
    file, 'move callback')
  if (!text.includes('key:`sessionMoveFailed`')) {
    text = replaceOnce(text,
      'yield ctx.slots.register({name:`workspace.toast`,key:`createFailed`,locale:`workspace`,',
      'yield ctx.slots.register({name:`workspace.toast`,key:`sessionMoveFailed`,locale:`workspace`,inject:()=>({display:(notice,t)=>({text:t(`toast.sessionMoveFailed`,{message:notice.message}),tone:`warning`,holdMs:6e3})})},ToastEntry);yield ctx.slots.register({name:`workspace.toast`,key:`createFailed`,locale:`workspace`,',
      file, 'move failure toast')
  }
  const localeEntries = [
    ['新建会话失败：{message}', '移动会话失败：{message}'],
    ['New session failed: {message}', 'Session move failed: {message}'],
    ['新しいセッションの作成に失敗しました: {message}', 'セッションの移動に失敗しました: {message}'],
    ['Nueva sesión falló: {message}', 'Error al mover la sesión: {message}'],
    ['Échec de la nouvelle session\\xA0: {message}', 'Échec du déplacement de la session\\xA0: {message}'],
    ['Neue Sitzung fehlgeschlagen: {message}', 'Verschieben der Sitzung fehlgeschlagen: {message}'],
    ['Не удалось создать новую сессию: {message}', 'Не удалось переместить сессию: {message}'],
    ['Falha na nova sessão: {message}', 'Falha ao mover a sessão: {message}'],
  ]
  for (const [original, translated] of localeEntries) {
    if (text.includes(`"toast.sessionMoveFailed":\`${translated}\``)) continue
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
    'className:clsx(Rows_module_css_default.projectRow,menuOpen&&Rows_module_css_default.menuOpen,sessionDrop?.active&&Rows_module_css_default.sessionMoveTarget),"data-session-move-target":sessionDrop?.active?!0:void 0',
    file, 'Session drop highlight')
  text = replaceOnce(text,
    'onDragEnd:()=>{if(dragPreview.clear())drag?.end()},children:',
    'onDragEnd:()=>{if(dragPreview.clear())drag?.end()},onDragOver:sessionDrop===void 0?void 0:e=>{e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect=`move`;sessionDrop.hover()},onDragLeave:sessionDrop===void 0?void 0:e=>{const related=e.relatedTarget;if(related===null||!e.currentTarget.contains(related))sessionDrop.leave()},onDrop:sessionDrop===void 0?void 0:e=>{e.preventDefault();e.stopPropagation();sessionDrop.drop()},children:',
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
    'const commitSessionWorkspaceMove=targetWorkspaceId=>{if(drag===null||drag.accountKey===targetWorkspaceId||sessionDropCommitted.current)return;sessionDropCommitted.current=true;setDrag(null);setSessionMoveTarget(null);moveSessionToWorkspace(drag.sessionId,targetWorkspaceId).then(()=>{setGroupExpanded(targetWorkspaceId,true)}).catch((error)=>{console.warn("session move did not complete",error)})};const childrenByParent=(0,react.useMemo)(()=>{',
    file, 'Session move commit')
  text = replaceOnce(text,
    'const workspaceMarker=workspaceId!==void 0&&workspaceDrag?.over?.id===workspaceId',
    'const sessionDrop=workspaceId===void 0||drag===null||drag.accountKey===group.key?void 0:{active:sessionMoveTarget===group.key,hover:()=>{setSessionMoveTarget(group.key)},leave:()=>{setSessionMoveTarget(current=>current===group.key?null:current)},drop:()=>{commitSessionWorkspaceMove(workspaceId)}};const workspaceMarker=workspaceId!==void 0&&workspaceDrag?.over?.id===workspaceId',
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
    leave: () => void;
}`,
    file, 'Session drop props declaration')
  return replaceOnce(text,
    '    drag?: WorkspaceRowDragProps | undefined;\n    /** Host account home; POSIX home-rooted hover paths display as `~`. */\n    home?: string | undefined;',
    '    drag?: WorkspaceRowDragProps | undefined;\n    sessionDrop?: SessionWorkspaceDropProps | undefined;\n    /** Host account home; POSIX home-rooted hover paths display as `~`. */\n    home?: string | undefined;',
    file, 'Session drop owner declaration')
}

function patchControllerIndex(text, file) {
  return replaceOnce(text,
    "  static inject = ['remoteAccess', 'typert', 'workspaceRegistry']",
    "  static inject = ['remoteAccess', 'typert', 'workspaceRegistry', 'sessionController', 'workingDirectory']",
    file, 'Host injection')
}

function patchControllerCommands(text, file) {
  text = replaceOnce(text, '  WorkspaceMoveInvalidError,\n', '', file, 'command error import')
  text = replaceOnce(text,
    "import { environmentView, workspaceView } from './feed.ts'\n",
    "import { environmentView, workspaceView } from './feed.ts'\nimport { insertSessionIntoWorkspace } from './session-move.js'\n",
    file, 'move helper import')
  return replaceOnce(text,
    `    try {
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
`,
    '    await insertSessionIntoWorkspace(this.ctx, workspace, request)\n',
    file, 'insert command')
}

function patchControllerBundle(text, file) {
  text = replaceOnce(text, 'WorkspaceMoveInvalidError, ', '', file, 'command error import')
  text = replaceOnce(text,
    'import { runNativeCommand } from "@deepseek-ai/dsh-native-command";\n',
    'import { runNativeCommand } from "@deepseek-ai/dsh-native-command";\nimport { insertSessionIntoWorkspace } from "./session-move.js";\n',
    file, 'move helper import')
  text = replaceOnce(text,
    `		try {
			await workspace.insertSessionBefore(request.sessionId, request.beforeSessionId);
		} catch (error) {
			if (!(error instanceof WorkspaceMoveInvalidError)) throw error;
			throw new RemoteError("workspace/move-invalid", error.message, {
				workspaceId: request.workspaceId,
				sessionId: request.sessionId,
				...request.beforeSessionId === void 0 ? {} : { beforeSessionId: request.beforeSessionId }
			}, { cause: error });
		}
`,
    '		await insertSessionIntoWorkspace(this.ctx, workspace, request);\n',
    file, 'insert command')
  return replaceOnce(text,
    `			"remoteAccess",
			"typert",
			"workspaceRegistry"
		];`,
    `			"remoteAccess",
			"typert",
			"workspaceRegistry",
			"sessionController",
			"workingDirectory"
		];`,
    file, 'Host injection')
}

/** Let a Session dragged onto another Workspace move there with its future working directory. */
export function patchSessionWorkspaceMove(runtimeRoot) {
  const controllerRoot = join(runtimeRoot, CONTROLLER_PACKAGE)
  const uiRoot = join(runtimeRoot, UI_PACKAGE)
  const lockDir = acquirePatchLock(runtimeRoot)
  try {
    for (const root of [controllerRoot, uiRoot]) sweepUpdateLeftovers(root)
    commitRuntimeUpdates(patchUpdates(controllerRoot, uiRoot))
  } finally {
    rmSync(lockDir, { recursive: true, force: true })
  }
}

function patchUpdates(controllerRoot, uiRoot) {
  const updates = new Map()
  const edit = (root, expectations, relative, transform) => {
    const path = join(root, relative)
    const original = readFileSync(path, 'utf8')
    const expected = expectations[relative]
    const beforeHash = sha256(original)
    if (isAlreadyPatched(expected, beforeHash)) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine) {
      throw new Error(`${relative}: session workspace move content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (sha256(updated) !== expected.patched) {
      throw new Error(`${relative}: session workspace move patched content hash mismatch`)
    }
    updates.set(path, updated)
  }
  const helper = (relative, content) => {
    const path = join(controllerRoot, relative)
    if (existsSync(path) && readFileSync(path, 'utf8') !== content) {
      throw new Error(`${relative}: session workspace move helper differs from the expected local patch`)
    }
    updates.set(path, content)
  }
  const controllerEdit = (relative, transform) => { edit(controllerRoot, CONTROLLER_EXPECTED, relative, transform) }
  const uiEdit = (relative, transform) => { edit(uiRoot, UI_EXPECTED, relative, transform) }

  helper('src/session-move.js', SESSION_MOVE)
  helper('lib/session-move.js', SESSION_MOVE)
  helper('lib/types/session-move.d.ts', SESSION_MOVE_TYPES)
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
  return updates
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
