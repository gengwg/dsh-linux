// V8 bytecode for the dsh host's modules. Compiling them is over a second of
// every start; Node can keep the result on disk (module.enableCompileCache).
import { chmodSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The cache folder for this version, or undefined when it cannot be made: a
 * start must never fail over it. Node checks entries against the source but
 * never deletes any, so other versions' folders go; a host still using one just
 * loses its cache. Private, because it is code.
 */
export function prepareCompileCache({ env, home, version }) {
  const base = join(env.XDG_CACHE_HOME || join(home, '.cache'), 'dsh-linux/compile-cache')
  try {
    mkdirSync(join(base, version), { recursive: true, mode: 0o700 })
    for (const dir of [base, join(base, version)]) chmodSync(dir, 0o700) // mkdir leaves an existing folder's mode alone
    for (const name of readdirSync(base)) if (name !== version) rmSync(join(base, name), { recursive: true, force: true })
    return join(base, version)
  } catch { return undefined }
}
