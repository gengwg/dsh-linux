import { existsSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'

const packages = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).packages : {})

/** Packages in shell/package-lock.json that node_modules lacks or has at another version. */
export function staleShellDeps(shell) {
  const installed = packages(join(shell, 'node_modules/.package-lock.json'))
  return Object.entries(packages(join(shell, 'package-lock.json')))
    .filter(([path, want]) => path && !want.optional && installed[path]?.version !== want.version)
    .map(([path, want]) => `${path.replace(/^node_modules\//, '')} (${installed[path]?.version ?? 'missing'}, want ${want.version})`)
}

const hasElectron = (shell) => existsSync(join(shell, 'node_modules/electron/dist/electron'))

/**
 * Give the scratch copy's shell/ the packages its lockfile names. The checkout's
 * are linked when they match. A pull that adds a dependency does not install it,
 * so otherwise install in the scratch copy: only --apply may change the checkout.
 */
export function provideShellDeps(checkout, scratch, { npm, node }) {
  const stale = staleShellDeps(checkout)
  if (!stale.length && hasElectron(checkout)) {
    symlinkSync(join(checkout, 'node_modules'), join(scratch, 'node_modules'))
    return { ok: true, detail: 'the checkout matches the lockfile' }
  }
  const failure = (what, r) => ({ ok: false, detail: `${what} failed: ${(r.stderr || r.stdout || r.error?.message || `exit ${r.status}`).slice(0, 400)}` })
  const install = npm(['ci', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: scratch })
  if (install.status !== 0) return failure('npm ci in shell/', install)
  const left = staleShellDeps(scratch)
  if (left.length) return { ok: false, detail: `shell packages still differ from the lockfile: ${left.slice(0, 5).join(', ')}` }
  // Electron's own install script downloads the binary; it does not run when npm skips scripts.
  if (!hasElectron(scratch)) {
    const download = node([join(scratch, 'node_modules/electron/install.js')], { cwd: scratch })
    if (download.status !== 0) return failure('Electron download', download)
  }
  return { ok: true, detail: `installed in the scratch copy; the checkout is stale, run npm ci in shell/: ${stale.slice(0, 5).join(', ') || 'no Electron binary'}` }
}
