// Electron fixture for the native accounts window. The untrusted second window
// has the same preload but must not pass the sender-ownership check.
import { app, BrowserWindow, ipcMain } from 'electron'
import { appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openAgentAccounts } from '../../shell/src/agent-accounts.js'

const root = resolve(import.meta.dirname, '../..')
const runtimeDir = process.env.DSH_LINUX_RUNTIME ?? join(root, 'runtime')
const actions = process.env.AGENT_ACCOUNTS_ACTIONS
const record = (value) => { if (actions) appendFileSync(actions, `${JSON.stringify(value)}\n`) }

app.whenReady().then(async () => {
  const settings = await import(pathToFileURL(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/settings.js')).href)
  openAgentAccounts({
    env: process.env.AGENT_ACCOUNTS_BUS_ADDRESS ? { ...process.env, DBUS_SESSION_BUS_ADDRESS: process.env.AGENT_ACCOUNTS_BUS_ADDRESS } : process.env,
    runtimeDir,
    settings,
    nodeExecutable: process.env.DSH_LINUX_NODE ?? join(root, 'vendor', process.arch === 'arm64' ? 'arm64' : 'x64', 'node/bin/node'),
    onDelegationChange: async (enabled) => {
      record({ type: 'restart', enabled })
      if (process.env.AGENT_ACCOUNTS_RESTART_REJECT === '1') throw new Error('restart failed')
    },
    onError: (message) => record({ type: 'open-error', message }),
    ...(process.env.AGENT_ACCOUNTS_REAL_OPENER === '1' ? {} : { openExternal: (url) => { record({ type: 'open', url }); return Promise.resolve() } }),
  })
  if (process.env.AGENT_ACCOUNTS_IPC_REJECT === '1') {
    ipcMain.removeHandler('agent-accounts:set-enabled')
    ipcMain.handle('agent-accounts:set-enabled', async () => { throw new Error('ipc failed') })
  }
  const attacker = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(root, 'shell/src/preload-agent-accounts.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  attacker.loadFile(join(root, 'shell/ui/agent-accounts.html'), { query: { attacker: '1' } })
}).catch((error) => {
  console.error(error)
  app.exit(1)
})
app.on('window-all-closed', () => app.quit())
