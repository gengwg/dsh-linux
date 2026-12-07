export const IMPORT_SESSIONS_EVENT = 'dsh-linux:import-sessions'

export async function openSessionImport({ mainWindow, showMain }) {
  await showMain()
  if (!mainWindow || mainWindow.isDestroyed()) return
  const script = `window.dispatchEvent(new Event(${JSON.stringify(IMPORT_SESSIONS_EVENT)}))`
  await mainWindow.webContents.executeJavaScript(script).catch(() => {})
}

export function importSessionsMenuItem(open) {
  return { label: 'Import sessions…', click: open }
}
