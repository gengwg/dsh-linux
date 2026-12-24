import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-workspace'
const CONTROLLER_PACKAGE = 'node_modules/@deepseek-ai/dsh-api-workspace-controller'
const EXPECTED = {
  'src/spec.ts': { pristine: '5066b6bd70c579cd84c2e3bfc16e0262483d0bcffbb269ea0b1b1a3ca2ad6b41', previous: ['cf442f31c5897f9a7dff1f7a105f3ac80ef4525945e7eb52ddd164b37380ea0e', '1727d4f5b7e42f0e92654e4260fcf28c0566b8f5ee2b977bd62339205fd4a2e2', '9ce8c3a30d3ef3144d497b5f860ba9bab17f8af5781de998ab60b9272430f874'], patched: '1727d4f5b7e42f0e92654e4260fcf28c0566b8f5ee2b977bd62339205fd4a2e2' },
  'src/entity.ts': { pristine: 'c525de7671cc2e93143bcfe413034107f50b3d87d5f568d058b6fe1d1a817d0e', previous: ['4b8eb8db2a3940d9d2be9905febda788808103fe9431ae330b54e9e13f1cea0f', 'ef82c5a0f33cafb470ecfe5a01cf7d05a57e86cebc1417f9621d67fa9ceb101b', '0cdcffe2b8d173eca5193c3369a171408d81324452645e25c62a77391dde1a02', '22bc85e821acf9d1bdf57dd6c5fa5da558a57ec8b968baa485e9ba259b5479da', '5ec66fbdef4f68f0cc72173be2f39bb369a10742299876c32fe0d9c4a26f11d2'], patched: '2052603de16f5b66bf8f63bbf1b1787bcb17e56b29f69d24dbe90620a8c59e6e' },
  'src/index.ts': { pristine: '9240a563f3ae9c3148c1dda51f463d92ccc54498d024334efe5ddc944c72738b', previous: ['55c7e7c2ad44b5b3a8fcb823213859bc70bd0d515c6a1d41a9dd917554b72a72', '0c4769176b764025581534e77274879a97bd11ace732c46ddd458fd215fb4298', '1509f7634a49bfa2f13adbc84803dd13a937e8e6951e12052dc060f944ec9563'], patched: '437bf6865109acd13d865147f2357d51a446c5a862d93eea2c242e0e36360bfc' },
  'lib/index.js': { pristine: 'cfdcbf33f6b672a99d07447db36b7bb6a6eb18848813ba4854f4ed9a5b11cda5', previous: ['8ae61dbe59dde6ae7c5c38ea4c38277f92cc0b93196553ba54fa97facaffba83', '5cf985e4b8a8b5e366eb5403e747d80356966c5ec731ec6f0da75305b1c25a1d', '94cada67b1389437242e6e9d2091071bff07d23d37a1867b4e6ce685788e4d26', '6889b05cfc4e3dc1374d5930e3ef8d0dd869e792521e912728408d9830bc3a11', '33786ab86013d88a6ca6a336253896fe08511684cd2528016c8ac51f12760302', '25c8ad6689bbe682061b8ea2676b9dd34edba90f86c01b250c9a1ab25e41d39a'], patched: 'a8dbb96e1f6bae2cd1ae183386237a1a3bbd7f1f8abe94a54f5daf9acc4d7caa' },
  'lib/types/spec.d.ts': { pristine: 'ee033503c25c0a66a4e35623ba780b32f5ac2b1c9edc558daddb0f01a635c2ef', previous: ['ea480f107caf056887d7b8aab55ff0ee9be5515211582315e6c75f51bb7b8c06', '69853344e3b80585e21b4322d618f07f68c6d52684c0a014f2561b9a632956bc'], patched: '530166f56e39176eec77e571f6c8fb2059415203c67fbf2e067ff3e98c37a39d' },
  'lib/types/entity.d.ts': { pristine: '69e187aecd15eb3686dc763b41d4bd00c42fd12e446ba9e0e230fc0cdb99c6b4', previous: ['5c34cf1c8f99edfe796b628b04095ea247d8f15449f7d8533d5ec0bcd81a2582', '05979a0c448d695125725de9f775f040e109029250c8fc313bb967c3b542032e'], patched: 'd8c5d9343d072a927a26f6ab95f05968cc71d396df523b209d1ec91a83643d79' },
  'lib/types/index.d.ts': { pristine: '62c10059b009ea16ea0d5adc355cb3117a0524d108581bf8cd3abf395ad4d0d7', previous: ['9cb7f36b1790822f91e31774d500b8a9480ecf873d0b47fae2f1bbb9b996e211', '2c9b27c52b2c5d46f84f56c2e3097cb46ebf0d45fee5ec55d726f2db5773b359', '035d7aef766d3781708ec7d7c51c2f6e747c526045d8474fc076869a6193dcb3'], patched: '36f2471fb7d83a8240b60f773e6daa402793ac3758fc473578319b5caaadc789' },
}
const CONTROLLER_EXPECTED = {
  'package.json': { pristine: 'ff3655dfa0b529f96b3db40f3c402f169d4480afdab1201b392e3360d107c4d9', patched: '7922a333981cee1a76ccc067d8dc22b629a6e87db948edef70b5eccaa32be96c' },
  'src/index.ts': { pristine: 'faf0685e86e52f674d33fca5e40a3367db460e692e1dffbbfe6f4f8318508b75', patched: '5d200192ad6059006e477951bf9f528ebe4a223d296feb13d15e71e6e596004b' },
  'src/commands.ts': { pristine: 'b56f3d3399008929942f77860c9fa8a0b9dee12665fe7be117f44bc6c97087dd', patched: '1678baed556bbe986b2b27c6beba5a7469b62f8c0c1ce18623e1b8f03fea9585' },
  'lib/index.js': { pristine: '0170cd253078bc7f7e2be75b4bd07e188b939b8699113e78b778ad6c2cfa8387', previous: ['4f8c2c2e6d3e4f56f83dab0ac7b22db3082873d1d7ec230745801014ef13b391', '361e4d8f92252abc0c8d8c37b80f0666c523264f2c54f5b948f2b554adae61ff', '521f0dc1c55c1587939b3c8cb2a807fe9890f1ebaff9d9de21ef53d35d8c0609', '386046f3c4434c41271a398661e3d9106da817d3f2468ef827049569e3d68f68', '7a4942460b31f245968bb38d7894976dbab729c1fe49eda01026ef55f46ed4c4', '2fe778ffce30d8e266fdc830d6ff641940956883403970c178441c317fa11558', 'aabd0279404135e928ba09d6d41da2890f523283a390122aa9fff80c4fd57902', 'a1c5494fc9a62605bc7f6ad645d493b651bdd8003f16fe38709a4ba76c29a420', 'c6b800c36098d2902bfe9fe3a23276bf0a22f6fd662519dcd39d41cd901aecad', 'f17d3818817d3bff4a8b4da5bf9e296293b53f949e0d7843af021ed425cbbc85'], patched: 'd2d77e1e64b96c632396f7808411380605a5c6a09dd01b2b275bb0c901123576' },
  'src/feed.ts': { pristine: 'da0ed777d64fa8996083879f09d771e0fa1d5bebc6136060efbdc73cae76f4f0', patched: 'f903c94b3db47eb6fe7f1556c9ff27ddb56c80c2922df5ef2bd1a763f14aa252' },
}
const UI_PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
// `patched` is this patch's output; `final` lists states produced by later
// local UI patches that run after this one and must be accepted unchanged.
const UI_EXPECTED = {
  'src/client/index.ts': { pristine: '88c8b24154d84dd07583b4d4bb33e3bac2cd59417b6afc98c648aab3c52dfcaf', previous: ['2f2285a9c0ef8b12da098a4e767ea76ecef9fca147385a15368aa37674476a7d'], patched: '2f2285a9c0ef8b12da098a4e767ea76ecef9fca147385a15368aa37674476a7d' },
  'src/client/contract/slots.ts': { pristine: '2f53ea20faf267e9bbfb3a66d3eea29e01abee33285c5855c5f73cc744793749', previous: ['bc00748121af4236b82e4cc1284c36c2b38857591bda8c1800e3b8f6bad56c65'], patched: 'bc00748121af4236b82e4cc1284c36c2b38857591bda8c1800e3b8f6bad56c65' },
  'src/client/toast/register.ts': { pristine: 'befe1a0624b179ecd64da59c2026de50a55cd0b883fd8333469f694942498ab9', previous: ['054de41d124853198e717afda2f997538ff656a5865b44006a112affeb1d2860'], patched: '054de41d124853198e717afda2f997538ff656a5865b44006a112affeb1d2860' },
  'src/client/locales.ts': { pristine: '74b28791f7a3eada0bf2a37a8426a28e35bbc1f4435a644933ace70c5ab2235f', previous: ['c7dc28b8c9eecc14b14d77e958cdba6472bab51cf546fe50ea86f5e17e915dae'], patched: 'c7dc28b8c9eecc14b14d77e958cdba6472bab51cf546fe50ea86f5e17e915dae' },
  'src/client/rows/WorkspaceBrowser.tsx': { pristine: '86feef8bd99d98b8c9adb6ac7bfe6e32b872b95165b39b16d2eaf931d39b45b0', previous: ['fb15a56fde4fe9c04c6489d6a94d6b6491805b9654c4d7f348b3a61baa5d1652', '7c4962b88c1320f5919cf73ee3cc4384b4698b99b5505dae99ce9d7dadbc626e'], patched: 'ed871ce3a325a0a56adac96fe6e33157a2c6b8b87a15221fd529fd5192dc15f6', final: ['c3ab34a7b4952c8f25e03782fbce6a16b065e7f8d85e36aef0e9ae7e9c509e25'] },
  'src/client/rows/Rows.tsx': { pristine: 'd8312d6229080ad6f616c520e7e2342a7e9929d4ce88d3dce1081dffbe581ae7', previous: ['c8bf4861358cd74385106266c099934c64f04acab73302161d200b7650d7e4f3'], patched: 'b1e4ffa8d1f3680a4fc517a0d39c3ecdace67e6458ab2df6769d7b0f15f1cae5', final: ['d0f7d3ffbc3dae70165bfc7e3f53cc23fcc8893331fed0ae598e6c5566c7972f'] },
  'src/client/rows/Rows.module.css': { pristine: '60baf8d434011aa1916bed90c8e6fd2d6972a12410eeada55181008c2cf8045b', previous: ['40e474c09cd2a4009f4e480361305c44511690e5ba40c871049a80e6b2954bb2'], patched: '40e474c09cd2a4009f4e480361305c44511690e5ba40c871049a80e6b2954bb2' },
  'lib/client.js': { pristine: 'bfe147a8ddff478332dae87a20d95b5780e0c5d51bc8e3de10235d99f7c6dc73', previous: ['f785edf4a90648b34c07bc5c83eb225f8127568e0a03a3adfd3c90865e729aa6', '959f86f27041ab5a8f5f83543a2c5398f1c3c3cef27faefc11307ca117baafee'], patched: '8ba40cd6d77c23b374e8bfd04a4f941aeba01c9a0e946ed3f19688a0cde42f15', final: ['c37f44f0741045f1450b44ed3b466d92b9f242b0ca12c460858214b929016b46'] },
  'lib/types/client/contract/slots.d.ts': { pristine: 'c2581216927062a436357e82344d9b3f6094cbe33d58b6bbc237b25ba9a5ac24', previous: ['34e826f5d2ccfd8bc6820f3fdddde49cf10acf99db3d226d28be8476b0561d30'], patched: '34e826f5d2ccfd8bc6820f3fdddde49cf10acf99db3d226d28be8476b0561d30' },
  'lib/types/client/rows/Rows.d.ts': { pristine: '030f62fb644370f609312b97638068575460ffaa311693512a5af87331a38c22', previous: ['11e72379c8a8910dceb6db715d31f15177efab9786fdc8d4c8b846a34e96931b'], patched: '125540371729827a2e59a81a68bc51bbdeea73fec18adfb00557c8e8cc4c277e' },
}
const sha256 = text => createHash('sha256').update(text).digest('hex')
// Every release rewrites its own version throughout package.json, so hash the
// manifest with that version masked; any other difference still counts as drift.
const manifestVersion = text => JSON.parse(text).version
const controllerHash = (relative, text) => sha256(relative === 'package.json'
  ? text.replaceAll(`"${manifestVersion(text)}"`, '"<release>"')
  : text)
const isAlreadyPatched = (expected, hash) =>
  expected.patched !== null && (hash === expected.patched || expected.final?.includes(hash) === true)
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

// Same-process moves stay strictly ordered; cross-restart ordering relies on the wall clock not stepping backwards.
let lastMoveAt = 0
function nextMoveAt() {
  lastMoveAt = Math.max(Date.now(), lastMoveAt + 1)
  return new Date(lastMoveAt).toISOString()
}

/** Put one explicitly moved Session into an account without touching other records. */
export function moveAccount(record, sessionId, beforeSessionId, fromDirectory, append = false) {
  const without = record.sessionIds.filter(id => id !== sessionId)
  if (beforeSessionId !== undefined && !without.includes(beforeSessionId)) {
    throw new WorkspaceMoveInvalidError(
      \`cannot move session '\${sessionId}' before '\${beforeSessionId}' in workspace '\${record.path}': \`
      + 'the anchor session is not accounted',
    )
  }
  let at
  if (append) at = without.length
  else if (beforeSessionId !== undefined) at = without.indexOf(beforeSessionId)
  else at = 0
  return {
    ...record,
    sessionIds: [...without.slice(0, at), sessionId, ...without.slice(at)],
    movedSessionIds: [sessionId, ...(record.movedSessionIds ?? []).filter(id => id !== sessionId)],
    ...fromDirectory === undefined ? {} : {
      movedFromPaths: { ...record.movedFromPaths, [sessionId]: fromDirectory },
    },
    movedAtPaths: { ...record.movedAtPaths, [sessionId]: nextMoveAt() },
  }
}

/** Remove a Session and any explicit-move marker from one account. */
export function detachAccount(record, sessionId) {
  if (!record.sessionIds.includes(sessionId) && !(record.movedSessionIds ?? []).includes(sessionId)) return record
  const movedFromPaths = { ...record.movedFromPaths }
  delete movedFromPaths[sessionId]
  const movedAtPaths = { ...record.movedAtPaths }
  delete movedAtPaths[sessionId]
  return {
    ...record,
    sessionIds: record.sessionIds.filter(id => id !== sessionId),
    movedSessionIds: (record.movedSessionIds ?? []).filter(id => id !== sessionId),
    movedFromPaths,
    movedAtPaths,
  }
}
`

const ACCOUNT_TYPES = `import type { SessionId } from '@deepseek-ai/dsh-session';
import type { WorkspaceRecord } from './spec.ts';
export declare class WorkspaceMoveInvalidError extends Error {
    constructor(message: string);
}
export declare function moveAccount(record: WorkspaceRecord, sessionId: SessionId, beforeSessionId?: SessionId, fromDirectory?: string, append?: boolean): WorkspaceRecord;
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

/** Recheck activity inside the working-directory access waterfall before its commit. */
export async function admitDirectoryMove(ctx, sessionId, next) {
  const activity = await ctx.waterfall(
    'workspace/session-activity', { sessionId }, () => Promise.resolve([]),
  )
  if (activity.length > 0) {
    const error = new WorkspaceActiveSessionError(sessionId, activity)
    throw new RemoteError('workspace/session-active', error.message, { sessionId, activity }, { cause: error })
  }
  return next()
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

  return queueSessionMove(request.sessionId, async () => {
  if (ctx.get('agents') === undefined) {
    throw new RemoteError('gateway/internal', 'workspace activity provider is unavailable', { sessionId: request.sessionId })
  }
  // Admission must cover every await below, so it is installed first and
  // released on every exit; installation itself sits inside the try so a
  // registration failure cannot leave a hook behind.
  let admissionActive = true
  let admissionDisposed = false
  let disposeAdmission = () => {}
  const releaseAdmission = () => {
    if (admissionDisposed) return
    admissionDisposed = true
    admissionActive = false
    disposeAdmission()
  }
  try {
  const registeredAdmission = ctx.on('working-directory/access', (access, next) => {
    if (!admissionActive || access.agent.session.id !== request.sessionId) return next()
    return admitDirectoryMove(ctx, request.sessionId, next)
  })
  if (typeof registeredAdmission !== 'function') {
    // The registration cannot be disposed; releaseAdmission makes it inert.
    throw new Error('working-directory admission disposer is not a function')
  }
  disposeAdmission = registeredAdmission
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

  const previousOwner = ctx.workspaceRegistry.list().find(candidate => candidate.sessionIds.includes(request.sessionId))
  const previousIndex = previousOwner?.sessionIds.indexOf(request.sessionId) ?? -1
  const previousAnchor = previousIndex < 0 ? undefined : previousOwner.sessionIds[previousIndex + 1]
  const previousDirectory = ctx.workingDirectory.get(found.agent.session)
  try {
    await ctx.workspaceRegistry.moveSession(request.sessionId, workspace.id, request.beforeSessionId, previousDirectory)
    await ctx.workingDirectory.set(found.agent, workspace.path)
    await ctx.workspaceRegistry.clearMoveOrigin(request.sessionId)
  } catch (error) {
    const rollbackErrors = []
    try {
      if (previousOwner === undefined) await workspace.detachSession(request.sessionId)
      else {
        const restoreAnchor = previousAnchor !== undefined && previousOwner.sessionIds.includes(previousAnchor)
          ? previousAnchor
          : undefined
        await ctx.workspaceRegistry.moveSession(
          request.sessionId, previousOwner.id, restoreAnchor, previousDirectory, restoreAnchor === undefined,
        )
      }
      await ctx.workingDirectory.set(found.agent, previousDirectory)
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError)
    }
    try {
      await ctx.workspaceRegistry.clearMoveOrigin(request.sessionId)
    } catch (clearError) {
      rollbackErrors.push(clearError)
    }
    if (rollbackErrors.length > 0) {
      const first = rollbackErrors[0]
      throw new AggregateError(
        [error, ...rollbackErrors],
        \`Session Workspace move failed and rollback failed: \${first instanceof Error ? first.message : String(first)}\`,
      )
    }
    throw error
  }
  } finally {
    releaseAdmission()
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

const DIRECTORY_ASSIGNMENT = `/** Resolve a directory only when a membership-first move was interrupted before its directory write. */
export function assignedDirectory(ctx, session, path, current) {
  if (path !== undefined) return path
  const assignment = ctx.get('workspaceRegistry')?.moveOrigin(session.id)
  return assignment !== undefined && current === assignment.fromPath ? assignment.path : undefined
}
`

const DIRECTORY_ASSIGNMENT_TYPES = `import type { Context } from '@deepseek-ai/cordis';
import type { Session, SessionId } from '@deepseek-ai/dsh-session/types';
export declare function assignedDirectory(ctx: Context, session: Session, path: string | undefined, current: string): string | undefined;
`

const WORKING_DIRECTORY_PACKAGE = 'node_modules/@deepseek-ai/dsh-working-directory'
const WORKING_DIRECTORY_EXPECTED = {
  'src/index.ts': { pristine: '2ffb0ba4130f4af0082a623ada51f4a989924d95e3c4ec9ca7903e05fc9a1c98', previous: ['e33509be67ffe687ec823b488c35c951e8bbf70e975b17165dd8b6e1f786a193'], patched: 'e33509be67ffe687ec823b488c35c951e8bbf70e975b17165dd8b6e1f786a193' },
  'lib/index.js': { pristine: '551a79b6f5c11f11e4b9a5b7c688b900b218ef399069097a8612c5ad4ad8f5f8', previous: ['dbde6c41fd17eeb261c21c5c630a7032abc8570f54000c5648efdf948caba9b1', 'fac956dc3c67354a7b1d57b95307492980211ee4fe0bed1ce4abe11a2e9d168c'], patched: '2369a43c84b501c07a9127b966bcb65c9df7d41f67e0c6cada60be6e31add794' },
}

function replaceOnce(text, before, after, file, name) {
  const count = text.split(before).length - 1
  if (count === 1) return text.replace(before, after)
  if (count === 0 && text.split(after).length - 1 === 1) return text
  throw new Error(`${file}: session workspace move ${name} anchor did not match exactly once`)
}

function patchWorkingDirectorySource(text, file) {
  if (!text.includes("import { assignedDirectory } from './directory-assignment.js'")) {
    text = replaceOnce(text,
      "import { WorkingDirectoryError } from './error.ts'\n",
      "import { WorkingDirectoryError } from './error.ts'\nimport { assignedDirectory } from './directory-assignment.js'\n",
      file, 'assignment import')
  }
  return replaceOnce(text,
    '      const current = this.get(agent.session)\n      const target = await this.ctx.fs.resolve(current, { signal: control })',
    '      const current = assignedDirectory(this.ctx, agent.session, undefined, this.get(agent.session)) ?? this.get(agent.session)\n      const target = await this.ctx.fs.resolve(current, { signal: control })',
    file, 'assignment recovery')
}

function patchWorkingDirectoryBundle(text, file) {
  const existing = `function assignedDirectory(ctx, session, path, current) {
	if (path !== void 0) return path;
	const assignment = ctx.get("workspaceRegistry")?.moveOrigin(session.id);
	return assignment !== void 0 && current === assignment.fromPath ? assignment.path : void 0;
}
`
  const occurrences = () => text.split('function assignedDirectory(').length - 1
  if (occurrences() === 1) return text
  if (text.includes(existing)) {
    // Collapse repeated applications of the exact helper, then reject any residue.
    while (text.includes(existing + existing)) text = text.replaceAll(existing + existing, existing)
    if (occurrences() === 1) return text
    throw new Error(`${file}: assignedDirectory helper state is unrecognized`)
  }
  text = replaceOnce(text,
    'var WorkingDirectoryService = class extends Service {',
    `function assignedDirectory(ctx, session, path, current) {
	if (path !== void 0) return path;
	const assignment = ctx.get("workspaceRegistry")?.moveOrigin(session.id);
	return assignment !== void 0 && current === assignment.fromPath ? assignment.path : void 0;
}
var WorkingDirectoryService = class extends Service {`,
    file, 'assignment helper')
  return replaceOnce(text,
    '\t\t\tconst current = this.get(agent.session);\n\t\t\tconst target = await this.ctx.fs.resolve(current, { signal: control });',
    '\t\t\tconst current = assignedDirectory(this.ctx, agent.session, void 0, this.get(agent.session)) ?? this.get(agent.session);\n\t\t\tconst target = await this.ctx.fs.resolve(current, { signal: control });',
    file, 'assignment recovery')
}

function patchClientIndex(text, file) {
  if (text.includes('moveSessionToWorkspace')) return text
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
  if (text.includes('moveSessionToWorkspace')) return text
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
  if (text.includes("key: 'sessionMoveFailed'")) return text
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
  if (text.includes('toast.sessionMoveFailed')) return text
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
    if (text.includes(`'toast.sessionMoveFailed': '${translated}'`)) continue
    text = replaceOnce(text,
      `'toast.createFailed': '${original}',`,
      `'toast.createFailed': '${original}',\n  'toast.sessionMoveFailed': '${translated}',`,
      file, `move locale ${original}`)
  }
  return text
}

function patchClientRows(text, file) {
  if (text.includes('sessionMoveTarget')) {
    if (!text.includes('leave: () => void')) {
      text = replaceOnce(text,
        '  drop: () => void\n}',
        '  drop: () => void\n  leave: () => void\n}',
        file, 'Session drop leave prop')
    }
    if (!text.includes('onDragLeave={sessionDrop')) {
      text = replaceOnce(text,
        '      onDrop={sessionDrop === undefined ? undefined : (e) => {',
        `      onDragLeave={sessionDrop === undefined ? undefined : (e) => {
        const related = e.relatedTarget as Node | null
        if (related === null || !e.currentTarget.contains(related)) sessionDrop.leave()
      }}
      onDrop={sessionDrop === undefined ? undefined : (e) => {`,
        file, 'Session drop leave handler')
    }
    return text
  }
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
  if (text.includes('.sessionMoveTarget')) return text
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
  if (text.includes('sessionMoveTarget')) {
    if (!text.includes('leave: () =>')) {
      text = replaceOnce(text,
        '        hover: () => { setSessionMoveTarget(group.key) },\n        drop:',
        '        hover: () => { setSessionMoveTarget(group.key) },\n        leave: () => { setSessionMoveTarget(current => current === group.key ? null : current) },\n        drop:',
        file, 'Session drop leave handler')
    }
    if (!text.includes("console.warn('session move did not complete', error)")) {
      text = replaceOnce(text,
        '    }).catch(() => {})',
        "    }).catch((error: unknown) => {\n      console.warn('session move did not complete', error)\n    })",
        file, 'Session move failure warning')
    }
    return text
  }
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
    '                insertWorkspaceBefore={reorderWorkspace}\n                revealSessionId={revealSessionId}',
    '                insertWorkspaceBefore={reorderWorkspace}\n                moveSessionToWorkspace={moveSessionToWorkspace}\n                revealSessionId={revealSessionId}',
    file, 'browser move binding')
}

function patchClientBundle(text, file) {
  if (text.includes('sessionMoveTarget')) {
    if (!text.includes('onDragLeave:sessionDrop')) {
      text = replaceOnce(text,
        'onDrop:sessionDrop===void 0?void 0:e=>{e.preventDefault();e.stopPropagation();sessionDrop.drop()},children:',
        'onDragLeave:sessionDrop===void 0?void 0:e=>{const related=e.relatedTarget;if(related===null||!e.currentTarget.contains(related))sessionDrop.leave()},onDrop:sessionDrop===void 0?void 0:e=>{e.preventDefault();e.stopPropagation();sessionDrop.drop()},children:',
        file, 'Session drop leave handler')
    }
    if (!text.includes('leave:()=>')) {
      text = replaceOnce(text,
        'hover:()=>{setSessionMoveTarget(group.key)},drop:',
        'hover:()=>{setSessionMoveTarget(group.key)},leave:()=>{setSessionMoveTarget(current=>current===group.key?null:current)},drop:',
        file, 'Session drop leave handler')
    }
    if (!text.includes('session move did not complete')) {
      text = replaceOnce(text,
        ').catch(()=>{})};const childrenByParent=',
        ').catch((error)=>{console.warn("session move did not complete",error)})};const childrenByParent=',
        file, 'Session move failure warning')
    }
    return text
  }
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
    ['Не удалось создать новый сеанс: {message}.', 'Не удалось переместить сеанс: {message}.'],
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
  if (text.includes('sessionMoveFailed')) return text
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
  if (text.includes('SessionWorkspaceDropProps') && !text.includes('leave: () => void')) {
    return replaceOnce(text,
      '    drop: () => void;\n}',
      '    drop: () => void;\n    leave: () => void;\n}',
      file, 'Session drop leave type')
  }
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

function patchControllerPackage(text, file) {
  const version = manifestVersion(text)
  text = replaceOnce(text,
    '  "peerDependencies": {\n    "@deepseek-ai/cordis": "~4.2.1",',
    `  "peerDependencies": {\n    "@deepseek-ai/dsh-api-session-controller": "${version}",\n    "@deepseek-ai/cordis": "~4.2.1",`,
    file, 'Session controller peer')
  return replaceOnce(text,
    `    "@deepseek-ai/dsh-workspace": "${version}"\n  },\n  "devDependencies": {`,
    `    "@deepseek-ai/dsh-workspace": "${version}",\n    "@deepseek-ai/dsh-working-directory": "${version}"\n  },\n  "devDependencies": {`,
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

function patchControllerFeed(text, file) {
  text = replaceOnce(text,
    "import type { Workspace, WorkspaceRecord } from '@deepseek-ai/dsh-workspace'\n",
    "import type { Workspace, WorkspaceRecord, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'\n",
    file, 'feed registry type')
  text = replaceOnce(text,
    'function changedWorkspaceView(workspaceId: string, value: unknown): WorkspaceView {',
    'export function changedWorkspaceView(workspaceId: string, value: unknown, registry?: WorkspaceRegistry): WorkspaceView {',
    file, 'filtered feed export')
  const projectionBefore = text.includes('registry?.get(workspaceId)?.sessionIds')
    ? '    sessionIds: [...(registry?.get(workspaceId)?.sessionIds ?? record.sessionIds)],'
    : '    sessionIds: [...record.sessionIds],'
  text = replaceOnce(text,
    projectionBefore,
    '    sessionIds: [...(registry?.projectSessionIds(brandString<WorkspaceId>(workspaceId), record) ?? record.sessionIds)],',
    file, 'filtered feed projection')
  return replaceOnce(text,
    'changedWorkspaceView(change.key, change.value)',
    'changedWorkspaceView(change.key, change.value, this.ctx.workspaceRegistry)',
    file, 'filtered feed call site')
}

function replaceControllerMoveHelper(text, file) {
  const endMarker = 'var WorkspaceCommands = class {'
  const start = text.indexOf('function moveInvalid(')
  const end = text.indexOf(endMarker)
  if (end < 0) throw new Error(`${file}: WorkspaceCommands boundary is missing`)
  const helper = `function moveInvalid(request, error) {
\treturn new RemoteError("workspace/move-invalid", error.message, {
\t\tworkspaceId: request.workspaceId,
\t\tsessionId: request.sessionId,
\t\t...request.beforeSessionId === void 0 ? {} : { beforeSessionId: request.beforeSessionId }
\t}, { cause: error });
}
const sessionMoveTails = new Map();
function queueSessionMove(sessionId, action) {
\tconst previous = sessionMoveTails.get(sessionId) ?? Promise.resolve();
\tconst pending = previous.then(action, action);
\tconst tracked = pending.finally(() => {
\t\tif (sessionMoveTails.get(sessionId) === tracked) sessionMoveTails.delete(sessionId);
\t});
\tsessionMoveTails.set(sessionId, tracked);
\treturn tracked;
}
async function admitDirectoryMove(ctx, sessionId, next) {
\tconst activity = await ctx.waterfall("workspace/session-activity", { sessionId }, () => Promise.resolve([]));
\tif (activity.length > 0) {
\t\tconst error = new WorkspaceActiveSessionError(sessionId, activity);
\t\tthrow new RemoteError("workspace/session-active", error.message, { sessionId, activity }, { cause: error });
\t}
\treturn next();
}
async function insertSessionIntoWorkspace(ctx, workspace, request) {
\tif (workspace.sessionIds.includes(request.sessionId)) {
\t\ttry {
\t\t\tawait workspace.insertSessionBefore(request.sessionId, request.beforeSessionId);
\t\t} catch (error) {
\t\t\tif (!(error instanceof WorkspaceMoveInvalidError)) throw error;
\t\t\tthrow moveInvalid(request, error);
\t\t}
\t\treturn;
\t}
\treturn queueSessionMove(request.sessionId, async () => {
\t\tif (ctx.get("agents") === void 0) throw new RemoteError("gateway/internal", "workspace activity provider is unavailable", { sessionId: request.sessionId });
\t\tlet admissionActive = true;
\t\tlet admissionDisposed = false;
\t\tlet disposeAdmission = () => {};
\t\tconst releaseAdmission = () => {
\t\t\tif (admissionDisposed) return;
\t\t\tadmissionDisposed = true;
\t\t\tadmissionActive = false;
\t\t\tdisposeAdmission();
\t\t};
\t\ttry {
\t\t\tconst registeredAdmission = ctx.on("working-directory/access", (access, next) => {
\t\t\t\tif (!admissionActive || access.agent.session.id !== request.sessionId) return next();
\t\t\t\treturn admitDirectoryMove(ctx, request.sessionId, next);
\t\t\t});
\t\t\tif (typeof registeredAdmission !== "function") throw new Error("working-directory admission disposer is not a function");
\t\t\tdisposeAdmission = registeredAdmission;
\t\t\tconst found = await ctx.sessionController.resolveAgent(request.sessionId);
\t\t\tif ("error" in found) throw found.error;
\t\t\tconst activity = await ctx.waterfall("workspace/session-activity", { sessionId: request.sessionId }, () => Promise.resolve([]));
\t\t\tif (activity.length > 0) {
\t\t\t\tconst error = new WorkspaceActiveSessionError(request.sessionId, activity);
\t\t\t\tthrow new RemoteError("workspace/session-active", error.message, { sessionId: request.sessionId, activity: error.activity }, { cause: error });
\t\t\t}
\t\t\tconst previousOwner = ctx.workspaceRegistry.list().find((candidate) => candidate.sessionIds.includes(request.sessionId));
\t\t\tconst previousIndex = previousOwner?.sessionIds.indexOf(request.sessionId) ?? -1;
\t\t\tconst previousAnchor = previousIndex < 0 ? void 0 : previousOwner.sessionIds[previousIndex + 1];
\t\t\tconst previousDirectory = ctx.workingDirectory.get(found.agent.session);
\t\t\ttry {
\t\t\t\tawait ctx.workspaceRegistry.moveSession(request.sessionId, workspace.id, request.beforeSessionId, previousDirectory);
\t\t\t\tawait ctx.workingDirectory.set(found.agent, workspace.path);
\t\t\t\tawait ctx.workspaceRegistry.clearMoveOrigin(request.sessionId);
\t\t\t} catch (error) {
\t\t\t\tconst rollbackErrors = [];
\t\t\t\ttry {
\t\t\t\t\tif (previousOwner === void 0) await workspace.detachSession(request.sessionId);
\t\t\t\t\telse {
\t\t\t\t\t\tconst restoreAnchor = previousAnchor !== void 0 && previousOwner.sessionIds.includes(previousAnchor) ? previousAnchor : void 0;
\t\t\t\t\t\tawait ctx.workspaceRegistry.moveSession(request.sessionId, previousOwner.id, restoreAnchor, previousDirectory, restoreAnchor === void 0);
\t\t\t\t\t}
\t\t\t\t\tawait ctx.workingDirectory.set(found.agent, previousDirectory);
\t\t\t\t} catch (rollbackError) {
\t\t\t\t\trollbackErrors.push(rollbackError);
\t\t\t\t}
\t\t\t\ttry {
\t\t\t\t\tawait ctx.workspaceRegistry.clearMoveOrigin(request.sessionId);
\t\t\t\t} catch (clearError) {
\t\t\t\t\trollbackErrors.push(clearError);
\t\t\t\t}
\t\t\t\tif (rollbackErrors.length > 0) {
\t\t\t\t\tconst first = rollbackErrors[0];
\t\t\t\t\tthrow new AggregateError([error, ...rollbackErrors], \`Session Workspace move failed and rollback failed: \${first instanceof Error ? first.message : String(first)}\`);
\t\t\t\t}
\t\t\t\tthrow error;
\t\t\t}
\t\t} finally {
\t\t\treleaseAdmission();
\t\t}
\t});
}
`
  return text.slice(0, start < 0 ? end : start) + helper + text.slice(end)
}

function patchControllerBundle(text, file) {
  text = replaceOnce(text,
    'function changedWorkspaceView(workspaceId, value) {',
    'function changedWorkspaceView(workspaceId, value, registry) {',
    file, 'filtered feed signature')
  const projectionBefore = text.includes('registry?.get(workspaceId)?.sessionIds')
    ? '\t\tsessionIds: [...(registry?.get(workspaceId)?.sessionIds ?? record.sessionIds)],'
    : '\t\tsessionIds: [...record.sessionIds],'
  text = replaceOnce(text,
    projectionBefore,
    '\t\tsessionIds: [...(registry?.projectSessionIds(workspaceId, record) ?? record.sessionIds)],',
    file, 'filtered feed projection')
  text = replaceOnce(text,
    'changedWorkspaceView(change.key, change.value)',
    'changedWorkspaceView(change.key, change.value, this.ctx.workspaceRegistry)',
    file, 'filtered feed call site')
  text = replaceOnce(text,
    'export { DirectoryPickerController, WorkspaceController, WorkspaceController as default };',
    'export { changedWorkspaceView, DirectoryPickerController, WorkspaceController, WorkspaceController as default };',
    file, 'filtered feed export')
  text = replaceControllerMoveHelper(text, file)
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
  if (text.includes('movedAtPaths')) return text
  const before = text.includes('movedFromPaths')
    ? '  sessionIds: z.array(sessionId),\n  movedSessionIds: z.array(sessionId).default([]),\n  movedFromPaths: z.record(sessionId, z.string()).default({}),\n  createdAt:'
    : text.includes('movedSessionIds')
      ? '  sessionIds: z.array(sessionId),\n  movedSessionIds: z.array(sessionId).default([]),\n  createdAt:'
      : '  sessionIds: z.array(sessionId),\n  createdAt:'
  return replaceOnce(text, before,
    '  sessionIds: z.array(sessionId),\n  movedSessionIds: z.array(sessionId).default([]),\n  movedFromPaths: z.record(sessionId, z.string()).default({}),\n  movedAtPaths: z.record(sessionId, z.string()).default({}),\n  createdAt:',
    file, 'record schema')
}

function replaceEntityMoveMethods(text, file) {
  const bundled = file === 'lib/index.js'
  const startMarker = bundled ? '\tasync moveSessionHere(' : '  async moveSessionHere('
  const endMarker = bundled ? '\tasync status() {' : '  async status():'
  let start = text.indexOf(startMarker)
  if (start < 0) start = text.indexOf(bundled ? '\tasync detachSession(' : '  async detachSession(')
  const end = text.indexOf(endMarker, start)
  if (start < 0 || end < 0) throw new Error(`${file}: entity move boundaries are missing`)
  const replacement = bundled ? `\tpendingMoveSessionIds = /* @__PURE__ */ new Set();
\tasync moveSessionHere(sessionId, beforeSessionId, fromDirectory, append = false) {
\t\tthis.pendingMoveSessionIds.add(sessionId);
\t\ttry {
\t\t\tawait this.mutate((record) => moveAccount(record, sessionId, beforeSessionId, fromDirectory, append));
\t\t} finally {
\t\t\tthis.pendingMoveSessionIds.delete(sessionId);
\t\t}
\t}
\tasync detachSession(sessionId) {
\t\tconst explicitlyMoved = this.record.movedSessionIds.includes(sessionId);
\t\tawait this.mutate((record) => detachAccount(record, sessionId));
\t\tif (explicitlyMoved) this.host.releaseMovedSession(sessionId, this.record.path);
\t}
` : `  private readonly pendingMoveSessionIds = new Set<SessionId>()

  async moveSessionHere(sessionId: SessionId, beforeSessionId?: SessionId, fromDirectory?: string, append = false): Promise<void> {
    this.pendingMoveSessionIds.add(sessionId)
    try {
      await this.mutate(record => moveAccount(record, sessionId, beforeSessionId, fromDirectory, append))
    } finally {
      this.pendingMoveSessionIds.delete(sessionId)
    }
  }

  async detachSession(sessionId: SessionId): Promise<void> {
    const explicitlyMoved = this.record.movedSessionIds.includes(sessionId)
    await this.mutate(record => detachAccount(record, sessionId))
    if (explicitlyMoved) this.host.releaseMovedSession(sessionId, this.record.path)
  }

`
  return text.slice(0, start) + replacement + text.slice(end)
}

function patchEntity(text, file) {
  let getterBefore = '    return this.record.sessionIds.filter(id => this.host.candidateMatches(id, this.record.path))'
  if (text.includes('this.pendingMoveSessionIds.has(id)')) {
    getterBefore = '    return this.record.sessionIds.filter(id => this.host.candidateMatches(id, this.record.path) || (this.pendingMoveSessionIds.has(id) && this.record.movedSessionIds.includes(id)))'
  } else if (text.includes('this.pendingMoveSessionId === id && this.record.movedSessionIds.includes(id)')) {
    getterBefore = '    return this.record.sessionIds.filter(id => this.host.candidateMatches(id, this.record.path) || (this.pendingMoveSessionId === id && this.record.movedSessionIds.includes(id)))'
  }
  text = replaceOnce(text,
    getterBefore,
    `    return this.projectSessionIds(this.record)
  }

  /** Project an event's committed record without reading the snapshot swapped after domain/changed. */
  projectSessionIds(record: WorkspaceRecord): readonly SessionId[] {
    return record.sessionIds.filter(id => this.host.candidateMatches(id, record.path) || (this.pendingMoveSessionIds.has(id) && record.movedSessionIds.includes(id)))`,
    file, 'explicit membership getter')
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
  text = replaceEntityMoveMethods(text, file)
  const mutationBefore = text.includes('const movedSessionIds = (changed.movedSessionIds')
    ? `        const changed = fn(current)
        const movedSessionIds = (changed.movedSessionIds ?? []).filter(id => changed.sessionIds.includes(id))
        const sessionIds = changed.sessionIds.filter(
          id => this.host.candidateMatches(id, changed.path),
        )
        if (changed === current && sessionIds.length === current.sessionIds.length
          && movedSessionIds.length === current.movedSessionIds.length) {
          throw unchangedSentinel
        }
        return { ...changed, sessionIds, movedSessionIds, updatedAt: new Date().toISOString() }`
    : `        const changed = fn(current)
        const sessionIds = changed.sessionIds.filter(
          id => this.host.candidateMatches(id, changed.path),
        )
        if (changed === current && sessionIds.length === current.sessionIds.length) {
          throw unchangedSentinel
        }
        return { ...changed, sessionIds, updatedAt: new Date().toISOString() }`
  text = replaceOnce(text,
    mutationBefore,
    `        const changed = fn(current)
        const sessionIds = changed.sessionIds.filter(
          id => this.host.candidateMatches(id, changed.path) || (this.pendingMoveSessionIds.has(id) && changed.movedSessionIds.includes(id)),
        )
        const movedSessionIds = (changed.movedSessionIds ?? []).filter(id => sessionIds.includes(id))
        if (changed === current && sessionIds.length === current.sessionIds.length
          && movedSessionIds.length === current.movedSessionIds.length) {
          throw unchangedSentinel
        }
        return { ...changed, sessionIds, movedSessionIds, updatedAt: new Date().toISOString() }`,
    file, 'mutation pruning')
  return text
}

function replaceRegistryStateValidation(text, file) {
  const bundled = file === 'lib/index.js'
  const startMarker = bundled ? '\tvalidateStoredState(state)' : '  private validateStoredState(state'
  const endMarker = bundled ? '\trebuildEntities() {' : '  private rebuildEntities(): void {'
  const start = text.indexOf(startMarker)
  const end = text.indexOf(endMarker, start)
  if (start < 0 || end < 0) throw new Error(`${file}: registry state validation boundaries are missing`)
  const replacement = bundled ? `\tvalidateStoredState(state) {
\t\tconst table = this.requireTable();
\t\tconst order = /* @__PURE__ */ new Set();
\t\tfor (const id of state.workspaceIds) {
\t\t\tif (order.has(id)) throw new Error(\`workspace domain is inconsistent: registry order repeats workspace '\${id}'\`);
\t\t\tif (table.get(id) === void 0) throw new Error(\`workspace domain is inconsistent: registry order references missing workspace '\${id}'\`);
\t\t\torder.add(id);
\t\t}
\t\tif (state.initialized && order.size !== table.size) {
\t\t\tconst orphan = [...table.keys()].find((id) => !order.has(id));
\t\t\tthrow new Error(\`workspace domain is inconsistent: workspace '\${orphan}' is absent from registry order\`);
\t\t}
\t\tconst paths = /* @__PURE__ */ new Map();
\t\tconst accounted = /* @__PURE__ */ new Map();
\t\tconst explicitlyMoved = /* @__PURE__ */ new Map();
\t\tfor (const [id, record] of table.entries()) {
\t\t\tconst pathHolder = paths.get(record.path);
\t\t\tif (pathHolder !== void 0) throw new Error(\`workspace domain is inconsistent: path '\${record.path}' is claimed by both workspace '\${pathHolder}' and workspace '\${id}'\`);
\t\t\tpaths.set(record.path, id);
\t\t\tfor (const sessionId of record.sessionIds) {
\t\t\t\tconst owners = accounted.get(sessionId) ?? [];
\t\t\t\towners.push(id);
\t\t\t\taccounted.set(sessionId, owners);
\t\t\t\tif (!record.movedSessionIds.includes(sessionId)) continue;
\t\t\t\tconst movedAt = record.movedAtPaths[sessionId] ?? record.updatedAt;
\t\t\t\tconst previous = explicitlyMoved.get(sessionId);
\t\t\t\tif (previous === void 0 || movedAt > previous.movedAt || (movedAt === previous.movedAt && id > previous.workspaceId)) explicitlyMoved.set(sessionId, { workspaceId: id, movedAt });
\t\t\t}
\t\t\tfor (const sessionId of record.movedSessionIds) if (!record.sessionIds.includes(sessionId)) throw new Error(\`workspace domain is inconsistent: workspace '\${id}' marks unaccounted session '\${sessionId}' as moved\`);
\t\t}
\t\tfor (const [sessionId, owners] of accounted) if (owners.length > 1 && !explicitlyMoved.has(sessionId)) throw new Error(\`workspace domain is inconsistent: session '\${sessionId}' is accounted by both workspace '\${owners[0]}' and workspace '\${owners[1]}'\`);
\t}
\trebuildMovedSessionPaths() {
\t\tthis.movedSessionPaths.clear();
\t\tthis.movedFromPaths.clear();
\t\tconst latest = /* @__PURE__ */ new Map();
\t\tfor (const [workspaceId, record] of this.requireTable().entries()) {
\t\t\tfor (const sessionId of record.movedSessionIds) {
\t\t\t\tconst movedAt = record.movedAtPaths[sessionId] ?? record.updatedAt;
\t\t\t\tconst previous = latest.get(sessionId);
\t\t\t\tif (previous !== void 0 && (previous.movedAt > movedAt || (previous.movedAt === movedAt && previous.workspaceId >= workspaceId))) continue;
\t\t\t\tlatest.set(sessionId, { workspaceId, path: record.path, fromPath: record.movedFromPaths[sessionId], movedAt });
\t\t\t}
\t\t}
\t\tfor (const [sessionId, move] of latest) {
\t\t\tthis.movedSessionPaths.set(sessionId, move.path);
\t\t\tif (move.fromPath !== void 0) this.movedFromPaths.set(sessionId, move.fromPath);
\t\t}
\t}
` : `  private validateStoredState(state: WorkspaceDomainState): void {
    const table = this.requireTable()
    const order = new Set<WorkspaceId>()
    for (const id of state.workspaceIds) {
      if (order.has(id)) throw new Error(\`workspace domain is inconsistent: registry order repeats workspace '\${id}'\`)
      if (table.get(id) === undefined) throw new Error(\`workspace domain is inconsistent: registry order references missing workspace '\${id}'\`)
      order.add(id)
    }
    if (state.initialized && order.size !== table.size) {
      const orphan = [...table.keys()].find(id => !order.has(id))
      throw new Error(\`workspace domain is inconsistent: workspace '\${orphan}' is absent from registry order\`)
    }

    const paths = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId[]>()
    const explicitlyMoved = new Map<SessionId, { workspaceId: WorkspaceId; movedAt: string }>()
    for (const [id, record] of table.entries()) {
      const pathHolder = paths.get(record.path)
      if (pathHolder !== undefined) throw new Error(
        \`workspace domain is inconsistent: path '\${record.path}' is claimed \`
        + \`by both workspace '\${pathHolder}' and workspace '\${id}'\`,
      )
      paths.set(record.path, id)
      for (const sessionId of record.sessionIds) {
        const owners = accounted.get(sessionId) ?? []
        owners.push(id)
        accounted.set(sessionId, owners)
        if (!record.movedSessionIds.includes(sessionId)) continue
        const movedAt = record.movedAtPaths[sessionId] ?? record.updatedAt
        const previous = explicitlyMoved.get(sessionId)
        if (previous === undefined || movedAt > previous.movedAt || (movedAt === previous.movedAt && id > previous.workspaceId)) {
          explicitlyMoved.set(sessionId, { workspaceId: id, movedAt })
        }
      }
      for (const sessionId of record.movedSessionIds) if (!record.sessionIds.includes(sessionId)) throw new Error(
        \`workspace domain is inconsistent: workspace '\${id}' marks unaccounted session '\${sessionId}' as moved\`,
      )
    }
    for (const [sessionId, owners] of accounted) if (owners.length > 1 && !explicitlyMoved.has(sessionId)) throw new Error(
      \`workspace domain is inconsistent: session '\${sessionId}' is accounted by both workspace '\${owners[0]}' and workspace '\${owners[1]}'\`,
    )
  }

  private rebuildMovedSessionPaths(): void {
    this.movedSessionPaths.clear()
    this.movedFromPaths.clear()
    const latest = new Map<SessionId, { workspaceId: WorkspaceId; path: string; fromPath: string | undefined; movedAt: string }>()
    for (const [workspaceId, record] of this.requireTable().entries()) {
      for (const sessionId of record.movedSessionIds) {
        const movedAt = record.movedAtPaths[sessionId] ?? record.updatedAt
        const previous = latest.get(sessionId)
        if (previous !== undefined && (previous.movedAt > movedAt || (previous.movedAt === movedAt && previous.workspaceId >= workspaceId))) continue
        latest.set(sessionId, { workspaceId, path: record.path, fromPath: record.movedFromPaths[sessionId], movedAt })
      }
    }
    for (const [sessionId, move] of latest) {
      this.movedSessionPaths.set(sessionId, move.path)
      if (move.fromPath !== undefined) this.movedFromPaths.set(sessionId, move.fromPath)
    }
  }
`
  return text.slice(0, start) + replacement + text.slice(end)
}

function replaceRegistryMoveMethod(text, file) {
  const bundled = file === 'lib/index.js'
  const moveMarker = bundled ? '\tasync moveSession(' : '  /** Move one Session to an explicit Workspace account'
  const archiveMarker = bundled
    ? '\t/**\n\t* The registry-global archive set'
    : '  /**\n   * The registry-global archive set'
  const method = bundled ? `\tasync moveSession(sessionId, targetWorkspaceId, beforeSessionId, fromDirectory, append = false) {
\t\treturn this.enqueueOperation(async () => {
\t\t\tconst target = this.entities.get(targetWorkspaceId);
\t\t\tif (target === void 0) throw new WorkspaceMoveInvalidError(\`cannot move session '\${sessionId}' to missing workspace '\${targetWorkspaceId}'\`);
\t\t\tconst previousFromPath = this.movedFromPaths.get(sessionId);
\t\t\tif (fromDirectory !== void 0) this.movedFromPaths.set(sessionId, fromDirectory);
\t\t\ttry {
\t\t\t\tawait target.moveSessionHere(sessionId, beforeSessionId, fromDirectory, append);
\t\t\t} catch (error) {
\t\t\t\tif (previousFromPath === void 0) this.movedFromPaths.delete(sessionId);
\t\t\t\telse this.movedFromPaths.set(sessionId, previousFromPath);
\t\t\t\tthrow error;
\t\t\t}
\t\t\tthis.movedSessionPaths.set(sessionId, target.path);
\t\t\tfor (const entity of this.entities.values()) {
\t\t\t\tif (entity.id === target.id) continue;
\t\t\t\ttry {
\t\t\t\t\tawait entity.detachSession(sessionId);
\t\t\t\t} catch (error) {
\t\t\t\t\tthis.ctx.logger.warn(\`workspace '\${entity.id}' could not prune moved session '\${sessionId}': \${String(error)}\`);
\t\t\t\t\tthis.ctx.emit('domain/changed', {
\t\t\t\t\t\tdomain: 'workspace', table: 'workspaces', key: entity.id,
\t\t\t\t\t\toperation: 'put', value: this.requireTable().get(entity.id)
\t\t\t\t\t});
\t\t\t\t}
\t\t\t}
\t\t\treturn target;
\t\t});
\t}
\tmoveOrigin(sessionId) {
\t\tconst fromPath = this.movedFromPaths.get(sessionId);
\t\tconst path = this.movedSessionPaths.get(sessionId);
\t\treturn fromPath === void 0 || path === void 0 ? void 0 : { fromPath, path };
\t}\tasync clearMoveOrigin(sessionId) {
\t\treturn this.enqueueOperation(async () => {
\t\t\tconst path = this.movedSessionPaths.get(sessionId);
\t\t\tconst owner = [...this.entities.values()].find((entity) => entity.path === path);
\t\t\tif (owner !== void 0) {
\t\t\t\tawait owner.mutate((record) => {
\t\t\t\t\tif (record.movedFromPaths[sessionId] === void 0) return record;
\t\t\t\t\tconst movedFromPaths = { ...record.movedFromPaths };
\t\t\t\t\tdelete movedFromPaths[sessionId];
\t\t\t\t\treturn { ...record, movedFromPaths };
\t\t\t\t});
\t\t\t}
\t\t\tthis.movedFromPaths.delete(sessionId);
\t\t});
\t}

` : `  /** Move one Session to an explicit Workspace account, independent of its immutable header. */
  async moveSession(sessionId: SessionId, targetWorkspaceId: WorkspaceId, beforeSessionId?: SessionId, fromDirectory?: string, append = false): Promise<Workspace> {
    return this.enqueueOperation(async () => {
      const target = this.entities.get(targetWorkspaceId)
      if (target === undefined) {
        throw new WorkspaceMoveInvalidError(\`cannot move session '\${sessionId}' to missing workspace '\${targetWorkspaceId}'\`)
      }
      const previousFromPath = this.movedFromPaths.get(sessionId)
      if (fromDirectory !== undefined) this.movedFromPaths.set(sessionId, fromDirectory)
      try {
        await target.moveSessionHere(sessionId, beforeSessionId, fromDirectory, append)
      } catch (error) {
        if (previousFromPath === undefined) this.movedFromPaths.delete(sessionId)
        else this.movedFromPaths.set(sessionId, previousFromPath)
        throw error
      }
      this.movedSessionPaths.set(sessionId, target.path)
      for (const entity of this.entities.values()) {
        if (entity.id === target.id) continue
        try {
          await entity.detachSession(sessionId)
        } catch (error) {
          this.ctx.logger.warn(\`workspace '\${entity.id}' could not prune moved session '\${sessionId}': \${String(error)}\`)
          this.ctx.emit('domain/changed', {
            domain: 'workspace', table: 'workspaces', key: entity.id,
            operation: 'put', value: this.requireTable().get(entity.id),
          })
        }
      }
      return target
    })
  }

  /** Recover the directory a membership-first move came from, for resume after an interrupted directory write. */
  moveOrigin(sessionId: SessionId): { fromPath: string; path: string } | undefined {
    const fromPath = this.movedFromPaths.get(sessionId)
    const path = this.movedSessionPaths.get(sessionId)
    return fromPath === undefined || path === undefined ? undefined : { fromPath, path }
  }

  async clearMoveOrigin(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      const path = this.movedSessionPaths.get(sessionId)
      const owner = [...this.entities.values()].find(entity => entity.path === path)
      if (owner !== undefined) {
        await owner.mutate(record => {
          if (record.movedFromPaths[sessionId] === undefined) return record
          const movedFromPaths = { ...record.movedFromPaths }
          delete movedFromPaths[sessionId]
          return { ...record, movedFromPaths }
        })
      }
      this.movedFromPaths.delete(sessionId)
    })
  }
`
  const archive = text.indexOf(archiveMarker)
  if (archive < 0) throw new Error(`${file}: registry archive boundary is missing`)
  const start = text.indexOf(moveMarker)
  if (start >= 0 && start < archive) return text.slice(0, start) + method + text.slice(archive)
  return text.slice(0, archive) + method + '\n' + text.slice(archive)
}

function patchRegistry(text, file) {
  text = replaceOnce(text,
    '  private readonly sessionPaths = new Map<SessionId, string>()\n',
    '  private readonly sessionPaths = new Map<SessionId, string>()\n  private readonly movedSessionPaths = new Map<SessionId, string>()\n  private readonly movedFromPaths = new Map<SessionId, string>()\n',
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
  text = replaceRegistryMoveMethod(text, file)
  text = replaceOnce(text,
    '  /**\n   * Synchronous workspace projection in durable registry order.',
    `  /** Project an event's committed record with current membership before or after the entity snapshot swaps. */
  projectSessionIds(workspaceId: WorkspaceId, record: WorkspaceRecord): readonly SessionId[] {
    return this.entities.get(workspaceId)?.projectSessionIds(record) ?? record.sessionIds
  }

  /**
   * Synchronous workspace projection in durable registry order.`,
    file, 'committed record projection')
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
  text = replaceRegistryStateValidation(text, file)
  text = replaceOnce(text,
    '        if (this.host.candidateMatches(sessionId, record.path)) continue',
    '        if (this.movedSessionPaths.has(sessionId) || this.host.candidateMatches(sessionId, record.path)) continue',
    file, 'intentional filtered source')
  return text
}

function replaceBundleAccountHelpers(text, file) {
  const endMarker = 'var WorkspaceEntity = class {'
  const start = text.indexOf('function moveAccount(')
  const end = text.indexOf(endMarker)
  if (end < 0) throw new Error(`${file}: WorkspaceEntity boundary is missing`)
const helpers = `let lastMoveAt = 0;
function nextMoveAt() {
\tlastMoveAt = Math.max(Date.now(), lastMoveAt + 1);
\treturn new Date(lastMoveAt).toISOString();
}
function moveAccount(record, sessionId, beforeSessionId, fromDirectory, append = false) {
\tconst without = record.sessionIds.filter((id) => id !== sessionId);
\tif (beforeSessionId !== void 0 && !without.includes(beforeSessionId)) throw new WorkspaceMoveInvalidError(\`cannot move session '\${sessionId}' before '\${beforeSessionId}' in workspace '\${record.path}': the anchor session is not accounted\`);
\tlet at;
\tif (append) at = without.length;
\telse if (beforeSessionId !== void 0) at = without.indexOf(beforeSessionId);
\telse at = 0;
\treturn {
\t\t...record,
\t\tsessionIds: [
\t\t\t...without.slice(0, at),
\t\t\tsessionId,
\t\t\t...without.slice(at)
\t\t],
\t\tmovedSessionIds: [
\t\t\tsessionId,
\t\t\t...(record.movedSessionIds ?? []).filter((id) => id !== sessionId)
\t\t],
\t\t...fromDirectory === void 0 ? {} : { movedFromPaths: { ...record.movedFromPaths, [sessionId]: fromDirectory } },
\t\tmovedAtPaths: { ...record.movedAtPaths, [sessionId]: nextMoveAt() }
\t};
}
function detachAccount(record, sessionId) {
\tif (!record.sessionIds.includes(sessionId) && !(record.movedSessionIds ?? []).includes(sessionId)) return record;
\tconst movedFromPaths = { ...record.movedFromPaths };
\tdelete movedFromPaths[sessionId];
\tconst movedAtPaths = { ...record.movedAtPaths };
\tdelete movedAtPaths[sessionId];
\treturn {
\t\t...record,
\t\tsessionIds: record.sessionIds.filter((id) => id !== sessionId),
\t\tmovedSessionIds: (record.movedSessionIds ?? []).filter((id) => id !== sessionId),
\t\tmovedFromPaths,
\t\tmovedAtPaths
\t};
}
`
  return text.slice(0, start < 0 ? end : start) + helpers + text.slice(end)
}

function patchBundle(text, file) {
  let getterBefore = 'return this.record.sessionIds.filter((id) => this.host.candidateMatches(id, this.record.path));'
  if (text.includes('this.pendingMoveSessionIds.has(id)')) {
    getterBefore = 'return this.record.sessionIds.filter((id) => this.host.candidateMatches(id, this.record.path) || (this.pendingMoveSessionIds.has(id) && this.record.movedSessionIds.includes(id)));'
  } else if (text.includes('this.pendingMoveSessionId === id && this.record.movedSessionIds.includes(id)')) {
    getterBefore = 'return this.record.sessionIds.filter((id) => this.host.candidateMatches(id, this.record.path) || (this.pendingMoveSessionId === id && this.record.movedSessionIds.includes(id)));'
  }
  text = replaceOnce(text,
    getterBefore,
    `return this.projectSessionIds(this.record);
\t}
\tprojectSessionIds(record) {
\t\treturn record.sessionIds.filter((id) => this.host.candidateMatches(id, record.path) || (this.pendingMoveSessionIds.has(id) && record.movedSessionIds.includes(id)));`,
    file, 'explicit membership getter')
  text = replaceBundleAccountHelpers(text, file)
  text = replaceEntityMoveMethods(text, file)
  const mutationBefore = text.includes('const movedSessionIds = (changed.movedSessionIds')
    ? `\t\t\t\tconst changed = fn(current);
\t\t\t\tconst movedSessionIds = (changed.movedSessionIds ?? []).filter((id) => changed.sessionIds.includes(id));
\t\t\t\tconst sessionIds = changed.sessionIds.filter((id) => this.host.candidateMatches(id, changed.path));
\t\t\t\tif (changed === current && sessionIds.length === current.sessionIds.length && movedSessionIds.length === current.movedSessionIds.length) throw unchangedSentinel;
\t\t\t\treturn {
\t\t\t\t\t...changed,
\t\t\t\t\tsessionIds,
\t\t\t\t\tmovedSessionIds,
\t\t\t\t\tupdatedAt: (/* @__PURE__ */ new Date()).toISOString()
\t\t\t\t};`
    : `\t\t\t\tconst changed = fn(current);
\t\t\t\tconst sessionIds = changed.sessionIds.filter((id) => this.host.candidateMatches(id, changed.path));
\t\t\t\tif (changed === current && sessionIds.length === current.sessionIds.length) throw unchangedSentinel;
\t\t\t\treturn {
\t\t\t\t\t...changed,
\t\t\t\t\tsessionIds,
\t\t\t\t\tupdatedAt: (/* @__PURE__ */ new Date()).toISOString()
\t\t\t\t};`
  text = replaceOnce(text,
    mutationBefore,
    `\t\t\t\tconst changed = fn(current);
\t\t\t\tconst sessionIds = changed.sessionIds.filter((id) => this.host.candidateMatches(id, changed.path) || (this.pendingMoveSessionIds.has(id) && changed.movedSessionIds.includes(id)));
\t\t\t\tconst movedSessionIds = (changed.movedSessionIds ?? []).filter((id) => sessionIds.includes(id));
\t\t\t\tif (changed === current && sessionIds.length === current.sessionIds.length && movedSessionIds.length === current.movedSessionIds.length) throw unchangedSentinel;
\t\t\t\treturn {
\t\t\t\t\t...changed,
\t\t\t\t\tsessionIds,
\t\t\t\t\tmovedSessionIds,
\t\t\t\t\tupdatedAt: (/* @__PURE__ */ new Date()).toISOString()
\t\t\t\t};`,
    file, 'mutation pruning')
  let schemaBefore = '\tsessionIds: z$1.array(sessionId),\n\tcreatedAt:'
  if (text.includes('movedAtPaths: z$1.record')) {
    schemaBefore = null
  } else if (text.includes('movedFromPaths: z$1.record')) {
    schemaBefore = '\tsessionIds: z$1.array(sessionId),\n\tmovedSessionIds: z$1.array(sessionId).default([]),\n\tmovedFromPaths: z$1.record(sessionId, z$1.string()).default({}),\n\tcreatedAt:'
  } else if (text.includes('movedSessionIds: z$1.array')) {
    schemaBefore = '\tsessionIds: z$1.array(sessionId),\n\tmovedSessionIds: z$1.array(sessionId).default([]),\n\tcreatedAt:'
  }
  if (schemaBefore !== null) text = replaceOnce(text,
    schemaBefore,
    '\tsessionIds: z$1.array(sessionId),\n\tmovedSessionIds: z$1.array(sessionId).default([]),\n\tmovedFromPaths: z$1.record(sessionId, z$1.string()).default({}),\n\tmovedAtPaths: z$1.record(sessionId, z$1.string()).default({}),\n\tcreatedAt:',
    file, 'record schema')
  text = replaceOnce(text,
    '\tsessionPaths = /* @__PURE__ */ new Map();\n',
    '\tsessionPaths = /* @__PURE__ */ new Map();\n\tmovedSessionPaths = /* @__PURE__ */ new Map();\n\tmovedFromPaths = /* @__PURE__ */ new Map();\n',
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
  text = replaceRegistryMoveMethod(text, file)
  text = replaceOnce(text,
    '\tlist() {',
    `\tprojectSessionIds(workspaceId, record) {
\t\treturn this.entities.get(workspaceId)?.projectSessionIds(record) ?? record.sessionIds;
\t}
\tlist() {`,
    file, 'committed record projection')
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
  text = replaceRegistryStateValidation(text, file)
  text = replaceOnce(text,
    '				if (this.host.candidateMatches(sessionId, record.path)) continue;',
    '				if (this.movedSessionPaths.has(sessionId) || this.host.candidateMatches(sessionId, record.path)) continue;',
    file, 'intentional filtered source')
  return text
}

function patchSpecTypes(text, file) {
  if (text.includes('movedAtPaths')) return text
  let schemaBefore = '    sessionIds: z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>;\n    createdAt:'
  if (text.includes('movedFromPaths: z.ZodDefault')) {
    schemaBefore = '    sessionIds: z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>;\n    movedSessionIds: z.ZodDefault<z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>>;\n    movedFromPaths: z.ZodDefault<z.ZodRecord<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>, z.ZodString>>;\n    createdAt:'
  } else if (text.includes('movedSessionIds: z.ZodDefault')) {
    schemaBefore = '    sessionIds: z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>;\n    movedSessionIds: z.ZodDefault<z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>>;\n    createdAt:'
  }
  text = replaceOnce(text,
    schemaBefore,
    '    sessionIds: z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>;\n    movedSessionIds: z.ZodDefault<z.ZodArray<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>>>;\n    movedFromPaths: z.ZodDefault<z.ZodRecord<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>, z.ZodString>>;\n    movedAtPaths: z.ZodDefault<z.ZodRecord<z.ZodPipe<z.ZodString, z.ZodTransform<SessionId, string>>, z.ZodString>>;\n    createdAt:',
    file, 'schema declaration')
  let recordBefore = '            sessionIds: SessionId[];\n            createdAt: string;'
  if (text.includes('movedFromPaths: Record<SessionId, string>')) {
    recordBefore = '            sessionIds: SessionId[];\n            movedSessionIds: SessionId[];\n            movedFromPaths: Record<SessionId, string>;\n            createdAt: string;'
  } else if (text.includes('movedSessionIds: SessionId[]')) {
    recordBefore = '            sessionIds: SessionId[];\n            movedSessionIds: SessionId[];\n            createdAt: string;'
  }
  return replaceOnce(text,
    recordBefore,
    '            sessionIds: SessionId[];\n            movedSessionIds: SessionId[];\n            movedFromPaths: Record<SessionId, string>;\n            movedAtPaths: Record<SessionId, string>;\n            createdAt: string;',
    file, 'record declaration')
}

function patchEntityTypes(text, file) {
  text = replaceOnce(text,
    '    rememberSessionPath(id: SessionId, path: string): void;\n}',
    '    rememberSessionPath(id: SessionId, path: string): void;\n    releaseMovedSession(id: SessionId, path: string): void;\n}',
    file, 'host release declaration')
  const before = text.includes('moveSessionHere')
    ? '    insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>;\n    moveSessionHere(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>;\n    detachSession'
    : '    insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>;\n    detachSession'
  text = replaceOnce(text,
    before,
    '    insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>;\n    moveSessionHere(sessionId: SessionId, beforeSessionId?: SessionId, fromDirectory?: string, append?: boolean): Promise<void>;\n    detachSession',
    file, 'entity move declaration')
  return replaceOnce(text,
    '    get sessionIds(): readonly SessionId[];',
    '    get sessionIds(): readonly SessionId[];\n    projectSessionIds(record: WorkspaceRecord): readonly SessionId[];',
    file, 'committed record projection declaration')
}

function patchRegistryTypes(text, file) {
  text = replaceOnce(text,
    "export type { WorkspaceDomainState, WorkspaceRecord } from './spec.ts';",
    "import type { WorkspaceRecord } from './spec.ts';\nexport type { WorkspaceDomainState, WorkspaceRecord } from './spec.ts';",
    file, 'record projection import')
  text = replaceOnce(text,
    '    /**\n     * Synchronous workspace projection in durable registry order.',
    '    projectSessionIds(workspaceId: WorkspaceId, record: WorkspaceRecord): readonly SessionId[];\n    /**\n     * Synchronous workspace projection in durable registry order.',
    file, 'committed record projection declaration')
  const before = text.includes('moveSession(')
    ? '    insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>;\n    moveSession(sessionId: SessionId, targetWorkspaceId: WorkspaceId, beforeSessionId?: SessionId, fromDirectory?: string, append?: boolean): Promise<Workspace>;\n    moveOrigin(sessionId: SessionId): { fromPath: string; path: string } | undefined;\n'
    : '    insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>;\n'
  return replaceOnce(text,
    before,
    '    insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>;\n    moveSession(sessionId: SessionId, targetWorkspaceId: WorkspaceId, beforeSessionId?: SessionId, fromDirectory?: string, append?: boolean): Promise<Workspace>;\n    moveOrigin(sessionId: SessionId): { fromPath: string; path: string } | undefined;\n    clearMoveOrigin(sessionId: SessionId): Promise<void>;\n',
    file, 'registry move declaration')
}

/** Patch durable Session moves into the published Workspace registry. */
export function patchSessionWorkspaceMove(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const controllerRoot = join(runtimeRoot, CONTROLLER_PACKAGE)
  const uiRoot = join(runtimeRoot, UI_PACKAGE)
  const workingRoot = join(runtimeRoot, WORKING_DIRECTORY_PACKAGE)
  const lockDir = acquirePatchLock(runtimeRoot)
  try {
    for (const root of [packageRoot, controllerRoot, uiRoot, workingRoot]) sweepUpdateLeftovers(root)
    const updates = patchUpdates(runtimeRoot, packageRoot, controllerRoot, uiRoot, workingRoot)
    commitRuntimeUpdates(updates)
  } finally {
    rmSync(lockDir, { recursive: true, force: true })
  }
}

function patchUpdates(runtimeRoot, packageRoot, controllerRoot, uiRoot, workingRoot) {
  const updates = new Map()
  const edit = (relative, transform) => {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    const expected = EXPECTED[relative]
    const beforeHash = sha256(original)
    if (isAlreadyPatched(expected, beforeHash)) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine && !expected.previous?.includes(beforeHash)) {
      throw new Error(`${relative}: session workspace move content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (expected.patched !== null && sha256(updated) !== expected.patched) {
      throw new Error(`${relative}: session workspace move patched content hash mismatch`)
    }
    updates.set(path, updated)
  }
  const helper = (relative, content, previousHashes = []) => {
    const path = join(packageRoot, relative)
    if (existsSync(path) && readFileSync(path, 'utf8') !== content
      && !previousHashes.includes(sha256(readFileSync(path, 'utf8')))) {
      throw new Error(`${relative}: session workspace move helper differs from the expected local patch`)
    }
    updates.set(path, content)
  }
  const controllerEdit = (relative, transform) => {
    const path = join(controllerRoot, relative)
    const original = readFileSync(path, 'utf8')
    const expected = CONTROLLER_EXPECTED[relative]
    const beforeHash = controllerHash(relative, original)
    if (isAlreadyPatched(expected, beforeHash)) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine && !expected.previous?.includes(beforeHash)) {
      throw new Error(`${relative}: session workspace move controller content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (expected.patched !== null && controllerHash(relative, updated) !== expected.patched) {
      throw new Error(`${relative}: session workspace move controller patched content hash mismatch`)
    }
    updates.set(path, updated)
  }
  const controllerHelper = (relative, content, previousHashes = []) => {
    const path = join(controllerRoot, relative)
    if (existsSync(path) && readFileSync(path, 'utf8') !== content
      && !previousHashes.includes(sha256(readFileSync(path, 'utf8')))) {
      throw new Error(`${relative}: session workspace move controller helper differs from the expected local patch`)
    }
    updates.set(path, content)
  }
  const uiEdit = (relative, transform) => {
    const path = join(uiRoot, relative)
    const original = readFileSync(path, 'utf8')
    const expected = UI_EXPECTED[relative]
    const beforeHash = sha256(original)
    if (isAlreadyPatched(expected, beforeHash)) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine && !expected.previous?.includes(beforeHash)) {
      throw new Error(`${relative}: session workspace move client content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (expected.patched !== null && sha256(updated) !== expected.patched) {
      throw new Error(`${relative}: session workspace move client patched content hash mismatch`)
    }
    updates.set(path, updated)
  }
  const workingEdit = (relative, transform) => {
    const path = join(workingRoot, relative)
    const original = readFileSync(path, 'utf8')
    const expected = WORKING_DIRECTORY_EXPECTED[relative]
    const beforeHash = sha256(original)
    if (isAlreadyPatched(expected, beforeHash)) {
      updates.set(path, original)
      return
    }
    if (beforeHash !== expected.pristine && !expected.previous?.includes(beforeHash)) {
      throw new Error(`${relative}: session workspace move working-directory content anchor is unrecognized`)
    }
    const updated = transform(original, relative)
    if (expected.patched !== null && sha256(updated) !== expected.patched) {
      throw new Error(`${relative}: session workspace move working-directory patched content hash mismatch`)
    }
    updates.set(path, updated)
  }
  const workingHelper = (relative, content) => {
    const path = join(workingRoot, relative)
    if (existsSync(path) && readFileSync(path, 'utf8') !== content) {
      throw new Error(`${relative}: session workspace move working-directory helper differs from the expected local patch`)
    }
    updates.set(path, content)
  }

  helper('src/account.js', ACCOUNT, ['486fbb01b2fa2afb760ff86e4b0babe17bb707160b57da459c3732cfa6c7fc08', '03c836da372ddb1b290454eb97b813f482441ce1195dde25a08f8b71923d37e9', '824fac98817d8fac635f5e685bd3e4ea0fc22ef1c3c03bef42ed0f8faa42df58', '9bca6d5c28ef7294bb49684aa5df0e40991d8225dbcde5ae8720cdf3dbd6989a', '7e15ab6d4a33974331d17afbec3434458cb5de4360c7b65d85aefda09a60c727'])
  helper('lib/types/account.d.ts', ACCOUNT_TYPES, ['175763675a743e5dd25bc458f68bd63a8657a0a9729ee8b9105f8009c275d59a', '304dbdf8c875af15ff8e5263807d98ad8b21b85dffecd90d962328de0317f040', '902e047067788c3ff9cecf1fa7060a98fe6781073840f4f148dee4dd70cfe9e4'])
  edit('src/spec.ts', patchSpec)
  edit('src/entity.ts', patchEntity)
  edit('src/index.ts', patchRegistry)
  edit('lib/index.js', patchBundle)
  edit('lib/types/spec.d.ts', patchSpecTypes)
  edit('lib/types/entity.d.ts', patchEntityTypes)
  edit('lib/types/index.d.ts', patchRegistryTypes)
  controllerHelper('src/session-move.js', SESSION_MOVE, ['d4c50f359e8109972b0d943da73f1e6b7c509d50b02aa57da55fc7b5bbcacf22', 'f7fad1ce14c8cdb0746fdc3dd93a7413528d4401aa9caf53f824eb7f3ded9682', 'dc14c6b8f2f04b5138ad8971a7e0934952ec7cfe36cdd1275fe6c63fb0af1a6a', '9af99a60158272242e275dddc5b19345ef905c5b1f13bbe9a82cc38e6dcfd925', '3a3a2bb5316d42bf555b3bde8bb3b1d2d29cc0a96dec76a9461bff97d6b3e69a', '82cd0ae74287b0256c2198adab4846abf1f184efe65dc6326daab8b012fe8c6d'])
  controllerHelper('lib/types/session-move.d.ts', SESSION_MOVE_TYPES, ['1d07f5f307972d3e94a03f3283847bf3683a53fbbd550f513cc2b71fc22bd18f', 'b0ff6c8d6c8ddc287705468f98aea4e2fc49941f7eed525729c477eddbab1bec'])
  controllerEdit('package.json', patchControllerPackage)
  controllerEdit('src/index.ts', patchControllerIndex)
  controllerEdit('src/commands.ts', patchControllerCommands)
  controllerEdit('src/feed.ts', patchControllerFeed)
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
  workingHelper('src/directory-assignment.js', DIRECTORY_ASSIGNMENT)
  workingHelper('lib/types/directory-assignment.d.ts', DIRECTORY_ASSIGNMENT_TYPES)
  workingEdit('src/index.ts', patchWorkingDirectorySource)
  workingEdit('lib/index.js', patchWorkingDirectoryBundle)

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
