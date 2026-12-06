// Refuse file tools on credential locations (the list is in secret-paths.cjs).
// dsh's file tools run in the host, outside the command sandbox, and every mode
// lets them read anywhere. Paths are compared after resolving symlinks, so a link
// planted in the workspace does not reach a hidden target. The tool still reads
// after this check, so a link swapped in between could slip past; the command
// sandbox masks the same paths for anything that runs as a command.
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parsePatch } from '@deepseek-ai/dsh-fs-patch'
import secretPaths from './secret-paths.cjs'

export const name = 'dsh-linux-secret-paths'
export const inject = ['tools']

// The path-valued arguments of dsh's file tools: read, read_image, write and
// edit (file_path), glob and grep (path), str_replace_editor (path). apply_patch
// names its paths inside the patch, and office_* takes the path as `input`.
const PATH_ARGS = ['file_path', 'path', 'destination', 'root']
// dsh trims header lines, so a header may start with any whitespace.
const PATCH_PATH = /^[\p{White_Space}\uFEFF]*\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gmu

/** Every path one call names, as the model wrote it. */
export function pathsOf(toolName, args) {
  const raw = PATH_ARGS.map((key) => args?.[key]).concat(Array.isArray(args?.paths) ? args.paths : [])
  if (toolName === 'apply_patch' && typeof args?.input === 'string') {
    // dsh's own parser names exactly what it will touch; the scan also covers a patch it would reject.
    try { for (const op of parsePatch(args.input)) raw.push(op.path, op.moveTo) } catch {}
    raw.push(...[...args.input.matchAll(PATCH_PATH)].map((m) => m[1].trim()))
  }
  if (toolName.startsWith('office_')) raw.push(args?.input)
  return raw.filter((p) => typeof p === 'string')
}

/** The real path, following links in whatever part of it exists. */
export function realish(path) {
  const rest = []
  for (let cur = path; ;) {
    try { return join(realpathSync(cur), ...rest) } catch {}
    const parent = resolve(cur, '..')
    if (parent === cur) return path
    rest.unshift(cur.slice(parent.length).replace(/^\/+/, ''))
    cur = parent
  }
}

const within = (path, root) => path === root || path.startsWith(root + sep)

/** The reason to refuse one call, or undefined. `cwd` resolves relative paths. */
export function refusal(toolName, args, hidden, cwd, home = process.env.HOME || homedir()) {
  const raw = pathsOf(toolName, args)
  if (toolName === 'grep' && args?.path === undefined) raw.push(cwd)
  const targets = hidden.flatMap((p) => [p, realish(p)])
  for (const p of raw) {
    // dsh's file backend expands a leading ~ the same way.
    const expanded = p === '~' || p.startsWith('~/') ? home + p.slice(1) : p
    const abs = realish(isAbsolute(expanded) ? expanded : resolve(cwd, expanded))
    const inside = targets.find((h) => within(abs, h))
    if (inside) return `Refused: ${p} is or leads into a credential location (${inside}), kept out of the agent's reach. Ask the user to run anything that needs it.`
    // grep skips hidden files and folders, so only a non-hidden one inside the search root matters,
    // unless `include` is set: any ripgrep glob that matches a hidden file (even `*`) searches it.
    const reachable = toolName === 'grep' && targets.find((h) => within(h, abs) && (args?.include !== undefined || !relative(abs, h).split(sep).some((part) => part.startsWith('.'))))
    if (reachable) return `Refused: searching ${p} would read ${reachable}, a credential location. Search a narrower folder.`
  }
}

export function apply(ctx) {
  const hidden = secretPaths.hiddenPaths(process.env)
  ctx.tools.guard((exec) => {
    const session = exec.agent?.session
    const cwd = (session && ctx.get('workingDirectory')?.get(session)) || process.cwd()
    return refusal(exec.name, exec.arguments, hidden, cwd)
  })
}
