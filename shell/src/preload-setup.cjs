// The setup page's only bridge to the main process: read the summary, send
// the choice. The page never sees keys after they are submitted.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dshSetup', {
  state: () => ipcRenderer.invoke('setup:state'),
  apply: (choice) => ipcRenderer.invoke('setup:apply', choice),
  openExternal: (url) => ipcRenderer.invoke('setup:open-external', url),
})
