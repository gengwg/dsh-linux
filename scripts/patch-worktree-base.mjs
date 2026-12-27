import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-experimental-worktree'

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
  if (current !== null && from === \`refs/heads/\${current}\`) return configured
  return from
}

export class WorktreeService extends Service {`

const SOURCE_METHOD = `  /** Replace an implicit worktree base with the repository's configured default, when one is configured. */
  private async applyDefaultWorktreeBase(session: Session, from: string | null, signal: AbortSignal): Promise<string | null> {
    const service = (this.ctx as unknown as {
      get(name: string): { refFor?(root: string): Promise<string | null> } | undefined
    }).get('dshLinuxWorktreeBase')
    if (typeof service?.refFor !== 'function') return from
    if (from !== null && !from.startsWith('refs/heads/')) return from
    let source: SourceCheckout
    try {
      source = await this.checkoutOf(session, signal)
    } catch (error) {
      if (signal.aborted) throw error
      this.ctx.logger.warn(\`worktree: default base lookup failed; keeping the requested base: \${error instanceof Error ? error.message : String(error)}\`)
      return from
    }
    const configured = await service.refFor(source.root)
    if (typeof configured !== 'string' || configured.length === 0) return from
    return defaultWorktreeBase(from, source.branch, configured)
  }

  private async checkoutOf(session: Session, signal: AbortSignal): Promise<SourceCheckout> {`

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
\tif (current !== null && from === \`refs/heads/\${current}\`) return configured;
\treturn from;
}
export { WorktreeError, WorktreeService, WorktreeService as default, defaultWorktreeBase };`

const LIB_METHOD = `\t/** Replace an implicit worktree base with the repository's configured default, when one is configured. */
\tasync applyDefaultWorktreeBase(session, from, signal) {
\t\tconst service = this.ctx.get("dshLinuxWorktreeBase");
\t\tif (typeof service?.refFor !== "function") return from;
\t\tif (from !== null && !from.startsWith("refs/heads/")) return from;
\t\tlet source;
\t\ttry {
\t\t\tsource = await this.checkoutOf(session, signal);
\t\t} catch (error) {
\t\t\tif (signal.aborted) throw error;
\t\t\tthis.ctx.logger.warn(\`worktree: default base lookup failed; keeping the requested base: \${error instanceof Error ? error.message : String(error)}\`);
\t\t\treturn from;
\t\t}
\t\tconst configured = await service.refFor(source.root);
\t\tif (typeof configured !== "string" || configured.length === 0) return from;
\t\treturn defaultWorktreeBase(from, source.branch, configured);
\t}
\tasync checkoutOf(session, signal) {`

// The worktree service records the base it is asked for and creates the worktree
// from that record. Rewriting the implicit base here makes the option's chip,
// retries and creation agree on the configured repository default. The Session
// is checked again afterwards: it may have started while Git answered.
export const WORKTREE_BASE_EDITS = {
  'src/index.ts': [
    {
      name: 'default worktree base helper',
      before: 'export class WorktreeService extends Service {',
      after: SOURCE_HELPER,
    },
    {
      name: 'default worktree base method',
      before: '  private async checkoutOf(session: Session, signal: AbortSignal): Promise<SourceCheckout> {',
      after: SOURCE_METHOD,
    },
    {
      name: 'request default base',
      before: `      this.changeable(session)
      if (name !== null) {
        await this.assertNewBranch(`,
      after: `      this.changeable(session)
      from = await this.applyDefaultWorktreeBase(session, from, control)
      this.changeable(session)
      if (name !== null) {
        await this.assertNewBranch(`,
    },
  ],
  'lib/index.js': [
    {
      name: 'default worktree base helper',
      before: 'export { WorktreeError, WorktreeService, WorktreeService as default };',
      after: LIB_HELPER,
    },
    {
      name: 'default worktree base method',
      before: `\tasync checkoutOf(session, signal) {`,
      after: LIB_METHOD,
    },
    {
      name: 'request default base',
      before: `\t\t\tthis.changeable(session);
\t\t\tif (name !== null) {
\t\t\t\tawait this.assertNewBranch(`,
      after: `\t\t\tthis.changeable(session);
\t\t\tfrom = await this.applyDefaultWorktreeBase(session, from, control);
\t\t\tthis.changeable(session);
\t\t\tif (name !== null) {
\t\t\t\tawait this.assertNewBranch(`,
    },
  ],
}

function transform(text, edits, file, version) {
  for (const edit of edits) {
    const count = text.split(edit.before).length - 1
    const afterCount = text.split(edit.after).length - 1
    if (afterCount > 1) throw new Error(`${file}: ${edit.name} replacement matched ${afterCount} times (${version})`)
    if (afterCount === 1) {
      // Insertion edits keep their anchor in the replacement, so look for a
      // stray pristine block only after removing the applied replacement.
      if (text.replace(edit.after, '').includes(edit.before)) {
        throw new Error(`${file}: ${edit.name} mixed pristine and replacement blocks (${version})`)
      }
      continue
    }
    if (count === 1) {
      text = text.replace(edit.before, edit.after)
      continue
    }
    if (count === 0) throw new Error(`${file}: ${edit.name} anchor not found (${version})`)
    throw new Error(`${file}: ${edit.name} anchor matched ${count} times (${version})`)
  }
  return text
}

/** Let the worktree service start a worktree from a repository's configured default base branch. */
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
