import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const packages = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).packages : {})

/** Packages in shell/package-lock.json that node_modules lacks or has at another version. */
export function staleShellDeps(shell) {
  const installed = packages(join(shell, 'node_modules/.package-lock.json'))
  return Object.entries(packages(join(shell, 'package-lock.json')))
    .filter(([path, want]) => path && !want.optional && installed[path]?.version !== want.version)
    .map(([path, want]) => `${path.replace(/^node_modules\//, '')} (${installed[path]?.version ?? 'missing'}, want ${want.version})`)
}

/**
 * Bring shell/node_modules in line with its lockfile. The desktop tests run the
 * app from there, and a pull that adds a dependency does not install it.
 */
export function ensureShellDeps(shell, { npm, node }) {
  const stale = staleShellDeps(shell)
  const failure = (what, r) => ({ ok: false, detail: `${what} failed: ${(r.stderr || r.error?.message || `exit ${r.status}`).slice(-400)}` })
  if (stale.length) {
    const r = npm(['ci', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: shell })
    if (r.status !== 0) return failure('npm ci in shell/', r)
    const left = staleShellDeps(shell)
    if (left.length) return { ok: false, detail: `shell packages still differ from the lockfile: ${left.slice(0, 5).join(', ')}` }
  }
  // Electron's own install script downloads the binary; it does not run when npm skips scripts.
  if (!existsSync(join(shell, 'node_modules/electron/dist/electron'))) {
    const r = node([join(shell, 'node_modules/electron/install.js')], { cwd: shell })
    if (r.status !== 0) return failure('Electron download', r)
  }
  return { ok: true, detail: stale.length ? `installed ${stale.length}: ${stale.slice(0, 5).join(', ')}` : 'match the lockfile' }
}
