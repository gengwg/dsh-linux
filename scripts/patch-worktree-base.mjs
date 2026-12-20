import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-experimental-client-ui-forge'

const SOURCE_HELPER = `/**
 * The base a worktree request starts from when it asks for HEAD or the
 * checked-out branch: the repository's configured default, from the
 * \`dshLinuxWorktreeBase\` service, else the request's own base.
 * @param from - requested base, or null for HEAD.
 * @param current - checked-out branch, or null when HEAD is detached.
 * @param configured - full ref of the repository's configured default, or null.
 * @returns the base ref to request.
 */
export function defaultWorktreeBase(from: string | null, current: string | null, configured: string | null): string | null {
  if (configured === null || configured === from) return from
  if (from === null) return configured
  if (current !== null && from === \`\${LOCAL_REF_PREFIX}\${current}\`) return configured
  return from
}

export class ForgePanelController extends TypertRemoteService {`

const SOURCE_METHOD = `  /** Replace an implicit worktree base with the repository's configured default, when one is configured. */
  private async applyDefaultWorktreeBase(session: Session, from: string | null, signal: AbortSignal): Promise<string | null> {
    const service = (this.home as unknown as {
      get(name: string): { refFor?(root: string): Promise<string | null> } | undefined
    }).get('dshLinuxWorktreeBase')
    if (typeof service?.refFor !== 'function') return from
    if (from !== null && !from.startsWith(LOCAL_REF_PREFIX)) return from
    let inspection: Inspection
    try {
      inspection = await this.checkoutOf(session, signal)
    } catch (error) {
      if (signal.aborted) throw error
      this.home.logger.warn(\`forge-panel: worktree base lookup failed; keeping the requested base: \${error instanceof Error ? error.message : String(error)}\`)
      return from
    }
    const configured = await service.refFor(inspection.checkout.root)
    if (typeof configured !== 'string' || configured.length === 0) return from
    return defaultWorktreeBase(from, inspection.checkout.branch, configured)
  }

  private editableWorktree(session: Session): ForgeWorktreeState {`

const LIB_HELPER = `/**
* The base a worktree request starts from when it asks for HEAD or the
* checked-out branch: the repository's configured default, from the
* \`dshLinuxWorktreeBase\` service, else the request's own base.
* @param from - requested base, or null for HEAD.
* @param current - checked-out branch, or null when HEAD is detached.
* @param configured - full ref of the repository's configured default, or null.
* @returns the base ref to request.
*/
function defaultWorktreeBase(from, current, configured) {
\tif (configured === null || configured === from) return from;
\tif (from === null) return configured;
\tif (current !== null && from === \`\${LOCAL_REF_PREFIX}\${current}\`) return configured;
\treturn from;
}
export { ForgePanelController, ForgePanelController as default, defaultWorktreeBase };`

const LIB_METHOD = `\t\t/** Replace an implicit worktree base with the repository's configured default, when one is configured. */
\t\tasync applyDefaultWorktreeBase(session, from, signal) {
\t\t\tconst service = this.home.get("dshLinuxWorktreeBase");
\t\t\tif (typeof service?.refFor !== "function") return from;
\t\t\tif (from !== null && !from.startsWith(LOCAL_REF_PREFIX)) return from;
\t\t\tlet inspection;
\t\t\ttry {
\t\t\t\tinspection = await this.checkoutOf(session, signal);
\t\t\t} catch (error) {
\t\t\t\tif (signal.aborted) throw error;
\t\t\t\tthis.home.logger.warn(\`forge-panel: worktree base lookup failed; keeping the requested base: \${error instanceof Error ? error.message : String(error)}\`);
\t\t\t\treturn from;
\t\t\t}
\t\t\tconst configured = await service.refFor(inspection.checkout.root);
\t\t\tif (typeof configured !== "string" || configured.length === 0) return from;
\t\t\treturn defaultWorktreeBase(from, inspection.checkout.branch, configured);
\t\t}
\t\teditableWorktree(session) {`

// The forge panel Host records the base it is asked for and creates the worktree
// from that record. Rewriting the implicit base here makes the toggle's chip,
// retries and creation agree on the configured repository default.
export const WORKTREE_BASE_EDITS = {
  'src/index.ts': [
    {
      name: 'default worktree base helper',
      before: 'export class ForgePanelController extends TypertRemoteService {',
      after: SOURCE_HELPER,
    },
    {
      name: 'default worktree base method',
      before: '  private editableWorktree(session: Session): ForgeWorktreeState {',
      after: SOURCE_METHOD,
    },
    {
      name: 'requestWorktree default base',
      before: `    if (from?.length === 0) throw new RemoteError('forgePanel/invalid-branch', 'The base branch name is empty', {})
    this.editableWorktree(session)`,
      after: `    if (from?.length === 0) throw new RemoteError('forgePanel/invalid-branch', 'The base branch name is empty', {})
    from = await this.applyDefaultWorktreeBase(session, from, signal)
    this.editableWorktree(session)`,
    },
  ],
  'lib/index.js': [
    {
      name: 'default worktree base helper',
      before: 'export { ForgePanelController, ForgePanelController as default };',
      after: LIB_HELPER,
    },
    {
      name: 'default worktree base method',
      before: `\t\teditableWorktree(session) {
\t\t\tif (this.home.get("worktrees") === void 0) throw new RemoteError("forgePanel/worktrees-unavailable", "No worktree service is mounted", {});`,
      after: `${LIB_METHOD}
\t\t\tif (this.home.get("worktrees") === void 0) throw new RemoteError("forgePanel/worktrees-unavailable", "No worktree service is mounted", {});`,
    },
    {
      name: 'requestWorktree default base',
      before: `\t\t\tif (from?.length === 0) throw new RemoteError("forgePanel/invalid-branch", "The base branch name is empty", {});
\t\t\tthis.editableWorktree(session);`,
      after: `\t\t\tif (from?.length === 0) throw new RemoteError("forgePanel/invalid-branch", "The base branch name is empty", {});
\t\t\tfrom = await this.applyDefaultWorktreeBase(session, from, signal);
\t\t\tthis.editableWorktree(session);`,
    },
  ],
}

function transform(text, edits, file, version) {
  for (const edit of edits) {
    // Insertion edits keep their anchor in the replacement, so the anchor also
    // appears inside the applied text and counts cannot ignore it.
    const inAfter = edit.after.split(edit.before).length - 1
    const count = text.split(edit.before).length - 1
    const afterCount = text.split(edit.after).length - 1
    if (afterCount === 1 && count === inAfter) continue
    if (afterCount === 1) throw new Error(`${file}: ${edit.name} mixed pristine and replacement blocks (${version})`)
    if (afterCount > 1) throw new Error(`${file}: ${edit.name} replacement matched ${afterCount} times (${version})`)
    if (count === 1) {
      text = text.replace(edit.before, edit.after)
      continue
    }
    if (count === 0) throw new Error(`${file}: ${edit.name} anchor not found (${version})`)
    throw new Error(`${file}: ${edit.name} anchor matched ${count} times (${version})`)
  }
  return text
}

/** Let the forge panel Host start a worktree from a repository's configured default base branch. */
export function patchWorktreeBase(runtimeRoot, writeFile = writeFileSync) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const version = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).version
  const updates = new Map()
  const originals = new Map()
  for (const [relative, edits] of Object.entries(WORKTREE_BASE_EDITS)) {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    originals.set(path, original)
    const updated = transform(original, edits, relative, version)
    updates.set(path, updated)
  }
  const written = []
  try {
    for (const [path, text] of updates) {
      written.push(path)
      writeFile(path, text)
    }
  } catch (error) {
    const rollbackErrors = []
    for (const path of written) {
      try { writeFile(path, originals.get(path)) } catch (rollbackError) { rollbackErrors.push({ path, error: rollbackError }) }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError([error, ...rollbackErrors.map(({ error }) => error)], `Worktree base patch rollback failed for: ${rollbackErrors.map(({ path }) => path).join(', ')}; reinstall the pinned upstream package before re-running dev-install.sh to restore the runtime`)
    }
    throw error
  }
}

const invoked = process.argv[1] ? realpathSync(resolve(process.argv[1])) : ''
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  try {
    patchWorktreeBase(runtimeRoot)
    console.log(`Patched default worktree base in ${runtimeRoot}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
