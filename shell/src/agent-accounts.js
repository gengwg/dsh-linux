// Native Agent accounts window: Cursor status, opt-in delegation and a bounded
// smoke test. The renderer never supplies executable paths, settings or URLs.
import { BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CURSOR_USAGE_URL, findCursorAgent, readCursorStatus } from './cursor.js'
import { openInBrowser } from './external-link.js'
import { smokeTestCursor } from './cursor-smoke.js'

const CHANNELS = ['state', 'set-enabled', 'test', 'open-usage']
let accountWindow

function detail(error) {
  return String(error?.message ?? error ?? 'Action failed').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) || 'Action failed'
}

export function openAgentAccounts({ env = process.env, runtimeDir, settings, nodeExecutable = process.execPath, onDelegationChange = async () => {}, onError = () => {}, openExternal = (url) => openInBrowser(url, { env, openExternal: shell.openExternal, onError }) }) {
  if (accountWindow && !accountWindow.isDestroyed()) {
    accountWindow.show()
    accountWindow.focus()
    return accountWindow
  }
  const html = join(import.meta.dirname, '../ui/agent-accounts.html')
  const htmlUrl = pathToFileURL(html).href
  const win = accountWindow = new BrowserWindow({
    width: 640, height: 620, title: 'DSH for Linux: agent accounts', backgroundColor: '#151517', show: false, autoHideMenuBar: true,
    webPreferences: { preload: join(import.meta.dirname, 'preload-agent-accounts.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const guard = (event, url) => { if (url !== htmlUrl) event.preventDefault() }
  win.webContents.on('will-navigate', guard)
  win.webContents.on('will-redirect', guard)
  const allowed = (event) => event.sender === win.webContents && event.senderFrame?.url === htmlUrl
  const status = () => readCursorStatus({ env, enabled: settings.readSettings(env).cursorDelegation === true })

  ipcMain.handle('agent-accounts:state', async (event) => {
    if (!allowed(event)) return { ok: false, error: 'Refused' }
    try { return { ok: true, ...(await status()) } } catch (error) { return { ok: false, error: detail(error) } }
  })
  ipcMain.handle('agent-accounts:set-enabled', async (event, enabled) => {
    if (!allowed(event)) return { ok: false, error: 'Refused' }
    if (typeof enabled !== 'boolean') return { ok: false, error: 'Invalid delegation choice' }
    try {
      if (enabled) {
        const current = await status()
        if (!current.found || current.authenticated !== true) return { ok: false, error: 'Cursor must be installed and signed in first' }
      }
      settings.writeSettings({ cursorDelegation: enabled }, env)
      try {
        await onDelegationChange(enabled)
      } catch (error) {
        return { ok: true, enabled, warning: `Setting saved, but restart failed: ${detail(error)}` }
      }
      return { ok: true, enabled }
    } catch (error) { return { ok: false, error: detail(error) } }
  })
  ipcMain.handle('agent-accounts:test', async (event) => {
    if (!allowed(event)) return { ok: false, error: 'Refused' }
    try {
      const current = await status()
      if (!current.found || current.authenticated !== true) return { ok: false, error: 'Cursor must be installed and signed in first' }
      const result = await smokeTestCursor({ runtimeDir, executable: findCursorAgent(env), env, nodeExecutable })
      return { ok: true, message: `Cursor ACP test passed in Ask mode (${result.rejectedPermissions} permission requests rejected)` }
    } catch (error) { return { ok: false, error: detail(error) } }
  })
  ipcMain.handle('agent-accounts:open-usage', async (event) => {
    if (!allowed(event)) return { ok: false, error: 'Refused' }
    try { await openExternal(CURSOR_USAGE_URL); return { ok: true } } catch (error) { return { ok: false, error: detail(error) } }
  })
  win.once('ready-to-show', () => win.show())
  win.once('closed', () => {
    if (accountWindow !== win) return
    for (const channel of CHANNELS) ipcMain.removeHandler(`agent-accounts:${channel}`)
    accountWindow = undefined
  })
  win.loadFile(html).catch((error) => {
    console.error('Agent accounts page failed to load:', detail(error))
    win.destroy()
  })
  return win
}
