// The accounts page's only bridge. No executable path, credential or arbitrary
// external URL crosses this surface.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dshAgentAccounts', {
  state: () => ipcRenderer.invoke('agent-accounts:state'),
  setEnabled: (enabled) => ipcRenderer.invoke('agent-accounts:set-enabled', enabled),
  test: () => ipcRenderer.invoke('agent-accounts:test'),
  openUsage: () => ipcRenderer.invoke('agent-accounts:open-usage'),
})
