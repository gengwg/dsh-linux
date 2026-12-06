// Notice when the package was upgraded under the running app. dpkg writes each
// new file under a temporary name and renames it into place, so the inode of
// app.asar changes on every install, even a reinstall of the same version. The
// old process then serves a window from files that are gone: a blank window.
import { statSync } from 'node:fs'

const fingerprint = (files, stat) => files.map((f) => {
  try { const s = stat(f); return `${s.ino}:${s.size}:${s.mtimeMs}` } catch { return 'missing' }
}).join('|')

/** `stat` defaults to fs.statSync; in Electron pass one that bypasses asar archives. */
export function watchInstall(files, stat = statSync) {
  const start = fingerprint(files, stat)
  return { changed: () => fingerprint(files, stat) !== start }
}
