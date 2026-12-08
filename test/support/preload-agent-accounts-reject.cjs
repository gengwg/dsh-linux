// Test-only preload that forces an IPC rejection without a production hook.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dshAgentAccounts', {
  state: () => ipcRenderer.invoke('agent-accounts:state'),
  setEnabled: () => Promise.reject(new Error('ipc failed')),
  test: () => ipcRenderer.invoke('agent-accounts:test'),
  openUsage: () => ipcRenderer.invoke('agent-accounts:open-usage'),
})
