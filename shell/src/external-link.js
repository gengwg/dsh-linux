import { execFile } from 'node:child_process'

// Links leaving the app open in the system browser only for web addresses;
// other schemes (file:, custom app handlers) could start local programs.
export function opensInBrowser(url) {
  try { return ['http:', 'https:'].includes(new URL(url).protocol) } catch { return false }
}

// Chromium sets no-new-privs, which prevents snap-confine from launching a Snap
// browser. The desktop portal runs outside this process tree and can open it.
export function openInBrowser(url, { env = process.env, onError = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    execFile('busctl', [
      '--user', 'call', 'org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop',
      'org.freedesktop.portal.OpenURI', 'OpenURI', 'ssa{sv}', '', url, '0',
    ], { env, timeout: 5000 }, (error) => {
      if (!error) { resolve(); return }
      // The portal may have accepted the link before its reply was lost; do not
      // open a second browser tab on an ambiguous timeout.
      if (error.killed) {
        onError('web link open was not confirmed: desktop portal timed out')
        reject(new Error('Desktop portal timed out'))
        return
      }
      import('electron').then(({ shell }) => shell.openExternal(url)).then(resolve).catch((openError) => {
        onError(`could not open a web link: ${openError.message}`)
        reject(openError)
      })
    })
  })
}
