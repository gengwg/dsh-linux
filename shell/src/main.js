// DSH for Linux: a desktop window around the official dsh web app.
// The main process prepares the profile, runs first-run setup once, starts
// the pinned dsh on loopback and shows it in a locked-down window.
import { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, session, shell } from 'electron'
import { appendFileSync, existsSync, statSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { hostEnv, selectEngram, startHost, stopHost, userPath } from './host.js'
import { ensureProfile, dshHome, PROFILE } from './profile.js'
import { applySetup, keyringAvailable, loadSettingsModule, setupState } from './setup.js'
import { watchInstall } from './install-watch.js'
import { createRestartCoordinator, runningSessionsScript, withTimeout } from './idle-restart.js'
import { aboutPanelOptions } from './about.js'
import { installPageKeysScript } from './page-keys.js'
import { opensInBrowser } from './external-link.js'
import { ensureSessionScript, onceWithin, pageReadyScript, selectRowScript, shiftTitle, wantsOncall } from './oncall-launch.js'
import { cursorHostEnv } from './cursor.js'
import { openAgentAccounts } from './agent-accounts.js'
import { importSessionsMenuItem, openSessionImport } from './session-import.js'

const here = import.meta.dirname
const arch = process.arch === 'arm64' ? 'arm64' : 'x64'

// Packaged: everything sits in resources/. From a checkout: the repo layout.
function resourcePaths() {
  const base = process.env.DSH_LINUX_RESOURCES ?? (app.isPackaged ? process.resourcesPath : undefined)
  if (base) {
    return { runtime: join(base, 'runtime'), node: join(base, 'node/bin/node'), engram: join(base, 'engram/engram'), grafana: join(base, 'mcp-grafana/mcp-grafana'), bin: join(base, 'bin'), icon: join(base, 'icon.png') }
  }
  const repo = resolve(here, '../..')
  return {
    runtime: join(repo, 'runtime'),
    node: join(repo, 'vendor', arch, 'node/bin/node'),
    engram: join(repo, 'vendor', arch, 'engram/engram'),
    grafana: join(repo, 'vendor', arch, 'mcp-grafana/mcp-grafana'),
    bin: join(repo, 'vendor', arch, 'bin'),
    icon: join(repo, 'packaging/icons/512x512.png'),
  }
}

// Chromium's sandbox stays on: the app never passes --no-sandbox. The package's
// install script provides the AppArmor profile (or SUID helper) it needs.
app.setName('DSH for Linux')

const paths = resourcePaths()
const env = process.env
const home = env.HOME || homedir()
const stateDir = join(env.XDG_STATE_HOME || join(home, '.local/state'), 'dsh-linux')
const logFile = join(stateDir, 'dsh.log')
let host
let mainWindow
let tray
let quitting = false

// A package upgrade replaces resources/app.asar under the running app (see
// install-watch.js). Electron's fs treats .asar paths as archives, so stat it raw.
const install = watchInstall(app.isPackaged ? [join(process.resourcesPath, 'app.asar')] : [], (path) => {
  const previous = process.noAsar
  process.noAsar = true
  try { return statSync(path) } finally { process.noAsar = previous }
})
let askingRestart = false

/** Bring the window back, or offer a restart when the package changed underneath. */
async function showMain() {
  if (install.changed() && !restarts.pending) {
    if (askingRestart) return
    askingRestart = true
    try { appendFileSync(logFile, `--- ${new Date().toISOString()} the package was updated while running; asking to restart\n`) } catch {}
    const { response } = await dialog.showMessageBox({
      type: 'info', message: 'DSH for Linux was updated',
      detail: 'A new version was installed while this one was running. Restart to use it.',
      buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
    })
    askingRestart = false
    if (response === 0) {
      const outcome = await restarts.request(() => { app.relaunch(); quitting = true; app.quit() }, {
        message: 'Restart DSH for Linux to use the new version', detail: 'DSH is still working:', cancelLabel: 'Later',
      })
      if (outcome === 'restarted') return
    }
  }
  mainWindow?.show()
  mainWindow?.focus()
}

// Titles of sessions with a turn running; empty when the page cannot say.
async function runningSessions() {
  const contents = mainWindow?.webContents
  if (!contents || contents.isDestroyed()) return []
  try {
    // A stuck page or host would otherwise hold the restart with nothing on screen.
    return JSON.parse(await withTimeout(contents.executeJavaScript(runningSessionsScript), 10_000))
  } catch (error) {
    try { appendFileSync(logFile, `--- ${new Date().toISOString()} could not check for running sessions: ${error.message}\n`) } catch {}
    return []
  }
}

// Restarting the host disposes running turns, and dsh does not resume them, so
// our own restarts wait for them unless told otherwise (see idle-restart.js).
let trayMenu
// While a restart waits: say so in the title, and offer Restart now in both menus.
function showRestartPending(on) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(on ? 'DSH for Linux (restart pending)' : 'DSH for Linux')
  for (const menu of [Menu.getApplicationMenu(), trayMenu]) {
    const item = menu?.getMenuItemById('restart-now')
    if (item) item.visible = on
  }
  redrawMenus()
}
// Linux menus do not redraw on their own after an item changes.
function redrawMenus() {
  const appMenu = Menu.getApplicationMenu()
  if (appMenu) Menu.setApplicationMenu(appMenu)
  if (tray && trayMenu) tray.setContextMenu(trayMenu)
}
async function askRestart(titles, { message, detail, cancelLabel }) {
  const shown = titles.slice(0, 5).map((t) => `• ${t}`).join('\n') + (titles.length > 5 ? `\n…and ${titles.length - 5} more` : '')
  const { response } = await dialog.showMessageBox({
    type: 'question', message,
    detail: `${detail}\n\n${shown}\n\nRestarting now stops ${titles.length === 1 ? 'this task' : 'these tasks'}.`,
    buttons: ['Restart when idle', 'Restart now', ...(cancelLabel ? [cancelLabel] : [])], defaultId: 0, cancelId: cancelLabel ? 2 : 0,
  })
  return ['wait', 'now', 'cancel'][response]
}
const restarts = createRestartCoordinator({
  listRunning: runningSessions,
  ask: askRestart,
  onPending: showRestartPending,
  isQuitting: () => quitting,
  log: (line) => { try { appendFileSync(logFile, `--- ${new Date().toISOString()} ${line}\n`) } catch {} },
})

// The loopback origin of the current dsh host; it changes on every restart
// (the port is OS-assigned), so the window's handlers read it live.
let appOrigin

function sameOrigin(url, origin) {
  try { return !!origin && new URL(url).origin === origin } catch { return false }
}

// Chromium sets no-new-privs, which prevents snap-confine from launching a Snap
// browser. The desktop portal runs outside this process tree and can open it.
function openInBrowser(url) {
  execFile('busctl', [
    '--user', 'call', 'org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop',
    'org.freedesktop.portal.OpenURI', 'OpenURI', 'ssa{sv}', '', url, '0',
  ], { env, timeout: 5000 }, (error) => {
    if (!error) return
    // The portal may have accepted the link before its reply was lost; do not
    // open a second browser tab on an ambiguous timeout.
    if (error.killed) {
      try { appendFileSync(logFile, `--- ${new Date().toISOString()} web link open was not confirmed: desktop portal timed out\n`) } catch {}
      return
    }
    shell.openExternal(url).catch((openError) => {
      try { appendFileSync(logFile, `--- ${new Date().toISOString()} could not open a web link: ${openError.message}\n`) } catch {}
    })
  })
}

// Navigation stays on the app origin; http(s) links open in the system browser;
// everything else is refused. Attached once per webContents.
function hardenWebContents(contents, originOf) {
  const guard = (event, url) => {
    if (sameOrigin(url, originOf())) return
    event.preventDefault()
    if (opensInBrowser(url)) openInBrowser(url)
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (!sameOrigin(url, originOf()) && opensInBrowser(url)) openInBrowser(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', guard)
  contents.on('will-redirect', guard)
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

function lockDownSession(ses) {
  const allowed = new Set(['clipboard-sanitized-write', 'notifications', 'fullscreen'])
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)))
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission))
}

let setupWindow
async function runSetup(useKeyring) {
  if (setupWindow && !setupWindow.isDestroyed()) { setupWindow.focus(); throw new Error('setup already open') }
  const ctx = { runtimeDir: paths.runtime, env, useKeyring, dshHome: dshHome(env) }
  const win = setupWindow = new BrowserWindow({
    width: 820, height: 900, title: 'DSH for Linux: set up', backgroundColor: '#151517', show: false, autoHideMenuBar: true,
    webPreferences: { preload: join(here, 'preload-setup.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  hardenWebContents(win.webContents, () => undefined)
  // Only the setup page itself may call these.
  const fromSetup = (event) => event.sender === win.webContents && event.senderFrame?.url.startsWith('file://')
  return new Promise((resolvePromise, reject) => {
    let applying
    let done = false
    ipcMain.handle('setup:state', (event) => (fromSetup(event) ? setupState(ctx) : undefined))
    ipcMain.handle('setup:apply', async (event, choice) => {
      if (!fromSetup(event) || applying) return { ok: false }
      applying = applySetup(choice && typeof choice === 'object' ? choice : {}, ctx)
      try { await applying } finally { applying = undefined }
      done = true
      if (!win.isDestroyed()) win.close()
      return { ok: true }
    })
    ipcMain.handle('setup:open-external', (event, url) => {
      if (fromSetup(event) && /^https:\/\/(platform\.deepseek\.com|openrouter\.ai)\//.test(url)) openInBrowser(url)
    })
    win.on('closed', async () => {
      for (const ch of ['setup:state', 'setup:apply', 'setup:open-external']) ipcMain.removeHandler(ch)
      setupWindow = undefined
      // Closed while saving: let the save finish and count it.
      if (applying) { try { await applying; done = true } catch {} }
      if (done) resolvePromise()
      else reject(new Error('setup closed'))
    })
    win.once('ready-to-show', () => win.show())
    win.loadFile(join(here, '../ui/setup.html'))
  })
}

function showStartError(error) {
  if (quitting) return
  dialog.showMessageBox({
    type: 'error', title: 'DSH could not start', message: error.message, detail: `Log: ${logFile}`,
    buttons: ['Retry', 'Open log', 'Quit'], defaultId: 0,
  }).then(({ response }) => {
    if (response === 0) startMain()
    else if (response === 1) { shell.openPath(logFile); app.quit() }
    else app.quit()
  })
}

async function launchHost(useKeyring) {
  if (!existsSync(paths.node)) throw new Error(`bundled Node is missing at ${paths.node}`)
  const extra = { DSH_LINUX_CREDENTIALS: useKeyring ? 'keyring' : 'file' }
  Object.assign(extra, cursorHostEnv(env, settingsModule.readSettings(env).cursorDelegation === true))
  const engram = selectEngram(env.DSH_LINUX_ENGRAM, join(home, '.local/bin/engram'), paths.engram)
  if (engram) extra.DSH_LINUX_ENGRAM = engram
  if (existsSync(paths.grafana)) extra.DSH_LINUX_MCP_GRAFANA = paths.grafana
  // dsh runs `pnpm` (plugin installs) and `node` (worktrees) from PATH, and a
  // desktop session may have neither. The bundled ones go last, as a fallback:
  // your own node and pnpm, if any, still win for your projects' commands.
  extra.PATH = [userPath(env.PATH, home), paths.bin, dirname(paths.node)].filter(Boolean).join(':')
  if (quitting) throw new Error('quitting')
  let pending
  const started = await startHost({
    node: paths.node,
    dshBin: join(paths.runtime, 'node_modules/@deepseek-ai/dsh/lib/bin.js'),
    profile: PROFILE,
    env: hostEnv(env, extra),
    cwd: home,
    logFile,
    remoteAccessSetting: settingsModule.readSettings(env).remoteAccess,
    onChild: (child, log) => { pending = host = { child, log } },
  }).catch((error) => {
    if (host === pending) host = undefined
    throw error
  })
  host = started
  started.child.on('exit', (code) => {
    if (quitting || started.stopping || host?.child !== started.child) return
    // Its group may still hold MCP servers and commands; stop them before asking.
    stopHost(started.child).then(() => started.log?.end())
    host = undefined
    dialog.showMessageBox({
      type: 'error', title: 'DSH stopped', message: `The dsh process stopped unexpectedly (code ${code}).`,
      detail: `Its log is at ${logFile}`, buttons: ['Restart', 'Open log', 'Quit'], defaultId: 0,
    }).then(({ response }) => {
      if (response === 0) startMain()
      else if (response === 1) { shell.openPath(logFile); app.quit() }
      else app.quit()
    })
  })
  return started
}

async function openMain(useKeyring) {
  const { url } = await launchHost(useKeyring)
  appOrigin = new URL(url).origin
  if (!mainWindow || mainWindow.isDestroyed()) {
    const ses = session.fromPartition('persist:dsh-linux')
    lockDownSession(ses)
    mainWindow = new BrowserWindow({
      width: 1440, height: 920, minWidth: 720, minHeight: 520, title: 'DSH for Linux', backgroundColor: '#151517', show: false,
      icon: existsSync(paths.icon) ? paths.icon : undefined,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: true },
    })
    hardenWebContents(mainWindow.webContents, () => appOrigin)
    // Keep our own name in the title bar: this is a community client, and the
    // page's "DeepSeek Harness" title would read as the official app.
    mainWindow.on('page-title-updated', (event) => event.preventDefault())
    mainWindow.webContents.on('dom-ready', () => mainWindow.webContents.executeJavaScript(`window.__dshLinuxTypeToFocus = ${typeToFocus};${installPageKeysScript}`).catch(() => {}))
    mainWindow.once('ready-to-show', () => mainWindow.show())
    mainWindow.on('close', (event) => {
      // Keep agents running when the window closes if a tray icon can bring it back.
      if (!quitting && tray) { event.preventDefault(); mainWindow.hide() }
    })
  }
  await mainWindow.loadURL(url)
}

// (Re)start the host and show it; failures get a dialog instead of vanishing.
let currentKeyring = false
// Every path here replaces the current host, so stop it first: a Retry after a
// page-load error, or a Restart after a crash, must not leave one behind.
// One at a time: a crash dialog's Restart and Keys and connectors can overlap.
let restarting = Promise.resolve()
function startMain() {
  restarting = restarting.catch(() => {}).then(async () => {
    await stopCurrentHost()
    if (quitting) return
    await openMain(currentKeyring).catch(showStartError)
  })
  return restarting
}

async function stopCurrentHost() {
  if (!host) return
  const current = host
  current.stopping = true
  await stopHost(current.child)
  current.log?.end()
  if (host === current) host = undefined
}

// Settings are read when dsh boots, so applying new ones restarts the host.
async function restartAfterSettings(message) {
  await restarts.request(async () => { await stopCurrentHost(); await startMain() }, {
    message, detail: 'They take effect when DSH restarts, and DSH is still working:',
  })
}
async function reconfigure() {
  try { await runSetup(currentKeyring) } catch { return }
  await restartAfterSettings('Your keys and connectors are saved')
}
function showAgentAccounts() {
  openAgentAccounts({
    env, runtimeDir: paths.runtime, settings: settingsModule, nodeExecutable: paths.node,
    onDelegationChange: () => restartAfterSettings('Your Cursor delegation setting is saved'),
  })
}

// `dsh-linux --oncall`: open today's shift session in settings.oncall.workspace,
// creating it (and sending "start oncall") only when it does not exist yet.
let oncallRun = Promise.resolve()
// A second launch can hand over --oncall while first-run setup is still open.
let mainStarted
const mainReady = new Promise((resolve) => { mainStarted = resolve })
function startOncall() {
  oncallRun = oncallRun.catch(() => {}).then(() => runOncall().catch((error) => {
    appendFileSync(logFile, `--- ${new Date().toISOString()} on-call launch failed: ${error.message}\n`)
    notice('The on-call session could not be opened', error.message)
  }))
  return oncallRun
}

function notice(message, detail) {
  dialog.showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, { type: 'info', title: 'DSH for Linux', message, detail })
}

async function runOncall() {
  const settings = await loadSettingsModule(paths.runtime)
  const workspace = settings.oncallSettings(env)?.workspace
  let isDir = false
  try { isDir = !!workspace && statSync(workspace).isDirectory() } catch {}
  if (!isDir) {
    notice('Set a folder for on-call shifts first', `Add "oncall": { "workspace": "~/path/to/repo" } to ${settings.settingsPath(env)}, pointing at a folder that exists.${workspace ? `\n\nNot found: ${workspace}` : ''}`)
    return
  }
  await mainReady
  await restarting
  const contents = mainWindow?.webContents
  if (!contents || contents.isDestroyed()) throw new Error('the DSH window is not open')
  const poll = async (script, timeoutMs) => {
    for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await new Promise((r) => setTimeout(r, 500))) {
      if (await contents.executeJavaScript(script).catch(() => false)) return true
    }
    return false
  }
  if (!(await poll(pageReadyScript, 60_000))) throw new Error('the DSH page did not finish loading')
  const title = shiftTitle(new Date())
  await contents.executeJavaScript(ensureSessionScript({ workspace, title, prompt: 'start oncall' }))
  // The sidebar only lists a session created this way after a reload.
  contents.reload()
  // Bounded: a page that crashes mid-reload must not hold up later launches.
  await onceWithin(contents, 'did-finish-load', 30_000)
  showMain()
  if (!(await poll(selectRowScript(title), 20_000))) notice(`The on-call session ${title} is ready`, 'Open it from the sidebar.')
}

// Typing outside a text field goes to the message box (page-keys.js) unless
// settings.typeToFocus is false; the menus switch it without a reload.
let settingsModule
let typeToFocus = true
function typeToFocusItem() {
  return { id: 'type-to-focus', type: 'checkbox', label: 'Typing goes to the message box', checked: typeToFocus, click: (item) => setTypeToFocus(item.checked) }
}
// A setting that cannot be saved stays as it was, so the menus, the page and
// settings.json agree.
function setTypeToFocus(on) {
  try {
    settingsModule.writeSettings({ typeToFocus: on }, env)
    typeToFocus = on
  } catch (error) {
    notice('Could not save the setting', `${error.message}\n\n${settingsModule.settingsPath(env)}`)
  }
  for (const menu of [Menu.getApplicationMenu(), trayMenu]) {
    const item = menu?.getMenuItemById('type-to-focus')
    if (item) item.checked = typeToFocus
  }
  redrawMenus()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.executeJavaScript(`window.__dshLinuxTypeToFocus = ${typeToFocus}`).catch(() => {})
}

function createTray() {
  if (!existsSync(paths.icon)) return
  try {
    tray = new Tray(nativeImage.createFromPath(paths.icon).resize({ width: 22, height: 22 }))
  } catch { tray = undefined; return }
  tray.setToolTip('DSH for Linux')
  tray.setContextMenu(trayMenu = Menu.buildFromTemplate([
    { label: 'Show DSH', click: () => showMain() },
    { id: 'restart-now', label: 'Restart now (stops running tasks)', visible: restarts.waiting, click: () => restarts.now() },
    { label: 'Keys and connectors…', click: () => reconfigure() },
    { label: 'Agent accounts…', click: () => showAgentAccounts() },
    importSessionsMenuItem(() => { void openSessionImport({ mainWindow, showMain }) }),
    typeToFocusItem(),
    { label: 'Open log', click: () => shell.openPath(logFile) },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit() } },
  ]))
  tray.on('click', () => showMain())
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => { showMain(); if (wantsOncall(argv)) startOncall() })
  app.on('before-quit', () => { quitting = true })
  app.on('will-quit', (event) => {
    if (host?.child && host.child.exitCode === null) {
      event.preventDefault()
      stopCurrentHost().finally(() => { host = undefined; app.quit() })
    }
  })
  // A terminal or session logout ends us with a signal: take the host down too.
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(sig, () => { quitting = true; app.quit() })
  // Only once the main window has existed: closing the first-run window must not
  // quit before the host starts (a cancelled setup quits on its own).
  app.on('window-all-closed', () => { if (!tray && mainWindow) app.quit() })

  app.whenReady().then(async () => {
    const settings = settingsModule = await loadSettingsModule(paths.runtime)
    typeToFocus = settings.readSettings(env).typeToFocus !== false
    app.setAboutPanelOptions(aboutPanelOptions({ appVersion: app.getVersion(), runtime: paths.runtime, icon: existsSync(paths.icon) ? paths.icon : undefined }))
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'DSH', submenu: [{ role: 'about', label: 'About DSH for Linux' }, { type: 'separator' }, { label: 'Keys and connectors…', click: () => reconfigure() }, { label: 'Agent accounts…', click: () => showAgentAccounts() }, importSessionsMenuItem(() => { void openSessionImport({ mainWindow, showMain }) }), typeToFocusItem(), { id: 'restart-now', label: 'Restart now (stops running tasks)', visible: false, click: () => restarts.now() }, { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { label: 'Quit', accelerator: 'Ctrl+Q', click: () => { quitting = true; app.quit() } }] },
      { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    ]))
    ensureProfile(env)
    const useKeyring = env.DSH_LINUX_CREDENTIALS_OVERRIDE ? env.DSH_LINUX_CREDENTIALS_OVERRIDE === 'keyring' : keyringAvailable()
    currentKeyring = useKeyring
    if (!settings.readSettings(env).setupDone) {
      try { await runSetup(useKeyring) } catch { app.quit(); return }
    }
    createTray()
    await startMain()
    mainStarted()
    if (wantsOncall(process.argv)) startOncall()
  }).catch((error) => {
    dialog.showErrorBox('DSH for Linux could not start', `${error.message}\n\nLog: ${logFile}`)
    app.quit()
  })
}
