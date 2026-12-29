// DSH for Linux: a desktop window around the official dsh web app.
// The main process prepares the profile, runs first-run setup once, starts
// the pinned dsh on loopback and shows it in a locked-down window.
import { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, session, shell } from 'electron'
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { hostEnv, processIdentity, selectEngram, startHost, stopHost, userPath } from './host.js'
import { ensureProfile, dshHome, PROFILE } from './profile.js'
import { migrateToDsh040 } from './dsh-040-migration.js'
import { migrateImportedModelList } from './model-migration.js'
import { applySetup, keyringAvailable, loadSettingsModule, setupState } from './setup.js'
import { watchInstall } from './install-watch.js'
import { createRecoveryCoordinator, createRestartCoordinator, withTimeout } from './idle-restart.js'
import { createHostClient, createProjectDirCache } from './host-client.js'
import { createQuitCoordinator } from './quit.js'
import { createHostMonitor, createReplacementMarker, createShellLifecycle, hostPage, requestRecovery, restartForRecovery } from './lifecycle.js'
import { aboutPanelOptions } from './about.js'
import { installPageKeysScript } from './page-keys.js'
import { isSetupLink, opensInBrowser, openInBrowser as openPortal } from './external-link.js'
import { ensureSessionScript, onceWithin, pageReadyScript, selectRowScript, shiftTitle, wantsOncall } from './oncall-launch.js'
import { cursorHostEnv } from './cursor.js'
import { claudeChromeHostEnv } from './claude-chrome.js'
import { openAgentAccounts } from './agent-accounts.js'
import { importSessionsMenuItem, openSessionImport } from './session-import.js'
import { lockDownSession } from './permissions.js'
import { prepareCompileCache } from './compile-cache.js'

const here = import.meta.dirname
const arch = process.arch === 'arm64' ? 'arm64' : 'x64'

// Packaged: everything sits in resources/. From a checkout: the repo layout.
function resourcePaths() {
  const base = process.env.DSH_LINUX_RESOURCES ?? (app.isPackaged ? process.resourcesPath : undefined)
  if (base) {
    return { runtime: join(base, 'runtime'), node: join(base, 'node/bin/node'), engram: join(base, 'engram/engram'), grafana: join(base, 'mcp-grafana/mcp-grafana'), bin: join(base, 'bin'), icon: join(base, 'icon.png'), supervisor: join(base, 'host-process.js') }
  }
  const repo = resolve(here, '../..')
  return {
    runtime: join(repo, 'runtime'),
    node: join(repo, 'vendor', arch, 'node/bin/node'),
    engram: join(repo, 'vendor', arch, 'engram/engram'),
    grafana: join(repo, 'vendor', arch, 'mcp-grafana/mcp-grafana'),
    bin: join(repo, 'vendor', arch, 'bin'),
    icon: join(repo, 'packaging/icons/512x512.png'),
    supervisor: join(repo, 'shell/src/host-process.js'),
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
const shellLog = (line) => { try { appendFileSync(logFile, `--- ${new Date().toISOString()} shell ${process.pid} ${line}\n`) } catch {} }
const replacementMarker = createReplacementMarker(stateDir)
let host
let hostClient
let hostMonitor
let mainWindow
let startingPage
let tray
let quitting = false
let recoveryNeeded = false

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
      const outcome = await restarts.request(() => shellLifecycle.restart(false), {
        message: 'Restart DSH for Linux to use the new version', detail: 'DSH is still working:', cancelLabel: 'Later',
      })
      if (outcome === 'restarted') return
    }
  }
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.show()
  mainWindow.focus()
}

// Main-process activity checks work without a healthy or compatible page.
async function queryRunningSessions() {
  // A host this shell is still starting has not run anything yet.
  if (!host || host.starting) return []
  if (!hostClient) throw new Error('the host has no launch URL')
  return withTimeout(hostClient.listRunning(), 10_000)
}
// The legacy compatible-page restart remains fail-open; strict recovery and
// explicit Quit call queryRunningSessions directly and preserve unknown.
async function runningSessions() {
  try {
    return await queryRunningSessions()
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
function updateRestartPending() {
  showRestartPending(restarts.waiting || recoveries.waiting || recoveryNeeded)
}
function restartNow() {
  if (recoveries.pending) recoveries.now()
  else if (recoveryNeeded) void replaceForRecovery().catch(showStartError)
  else restarts.now()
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

function sessionTitles(titles) {
  return titles.slice(0, 5).map((title) => `• ${title}`).join('\n') + (titles.length > 5 ? `\n…and ${titles.length - 5} more` : '')
}

async function askQuit({ titles, checked }) {
  const detail = checked
    ? `DSH is still working:\n\n${sessionTitles(titles)}\n\nKeeping DSH running lets these tasks continue. Stopping DSH interrupts them.`
    : 'DSH could not check for running tasks. Stopping DSH will interrupt any work that is still active.'
  const { response } = await dialog.showMessageBox({
    type: 'warning', message: 'Quit DSH for Linux?', detail,
    buttons: ['Quit and keep tasks running', 'Stop tasks and quit', 'Cancel'], defaultId: 0, cancelId: 2,
  })
  return ['preserve', 'stop', 'cancel'][response]
}

async function askRecovery({ state, titles }) {
  const busy = state === 'busy'
  const { response } = await dialog.showMessageBox({
    type: 'question', message: 'The previous DSH host needs to be replaced',
    detail: busy
      ? `DSH is still working:\n\n${sessionTitles(titles)}\n\nThe old web page will not be opened. Restart when its work is idle, or stop it now.`
      : 'DSH could not check for running tasks. Retrying is safe; stopping the previous host and restarting is destructive.',
    buttons: [busy ? 'Restart when idle' : 'Retry', 'Stop previous host and restart', 'Quit and keep tasks running'],
    defaultId: 0, cancelId: 2,
  })
  return [busy ? 'wait' : 'retry', 'now', 'cancel'][response]
}

const restarts = createRestartCoordinator({
  listRunning: runningSessions,
  ask: askRestart,
  onPending: updateRestartPending,
  isQuitting: () => quitting,
  log: (line) => { try { appendFileSync(logFile, `--- ${new Date().toISOString()} ${line}\n`) } catch {} },
})

const shellLifecycle = createShellLifecycle({
  relaunch: () => {
    try { appendFileSync(logFile, `--- ${new Date().toISOString()} shell ${process.pid} releasing instance lock for relaunch\n`) } catch {}
    app.releaseSingleInstanceLock()
    app.relaunch()
  },
  quit: () => app.quit(),
  exit: () => app.exit(0),
  stop: async () => { await stopCurrentHost(); host = undefined; app.quit() },
  onStopError: (error) => shellLog(`host cleanup failed during quit: ${error.message}`),
  onQuitting: () => { quitting = true },
})
const quitRequests = createQuitCoordinator({ checkRunning: queryRunningSessions, ask: askQuit, quit: (mode) => shellLifecycle.exit(mode) })
const recoveries = createRecoveryCoordinator({
  checkRunning: queryRunningSessions,
  ask: askRecovery,
  replace: replaceForRecovery,
  onPending: updateRestartPending,
  onCancelled: () => { void quitRequests.request() },
  isQuitting: () => quitting,
  log: (line) => { try { appendFileSync(logFile, `--- ${new Date().toISOString()} ${line}\n`) } catch {} },
})

// The loopback origin of the current dsh host; it changes on every restart
// (the port is OS-assigned), so the window's handlers read it live.
let appOrigin

function sameOrigin(url, origin) {
  try { return !!origin && new URL(url).origin === origin } catch { return false }
}

// onError logs every failure; fire-and-forget callers consume the rejection.
function logOpenError(message) {
  try { appendFileSync(logFile, `--- ${new Date().toISOString()} ${message}\n`) } catch { console.error(message) }
}
function openInBrowser(url) {
  return openPortal(url, { env, openExternal: shell.openExternal, onError: logOpenError })
}

// Navigation stays on the app origin; http(s) links open in the system browser;
// everything else is refused. Attached once per webContents.
function hardenWebContents(contents, originOf) {
  const guard = (event, url) => {
    if (sameOrigin(url, originOf())) return
    event.preventDefault()
    if (opensInBrowser(url)) openInBrowser(url).catch(() => {})
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (!sameOrigin(url, originOf()) && opensInBrowser(url)) openInBrowser(url).catch(() => {})
    return { action: 'deny' }
  })
  contents.on('will-navigate', guard)
  contents.on('will-redirect', guard)
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

// hostStarting: the first run opens this window before its host is up. The setup
// page asks the host for projects, so it loads only once that has settled.
let setupWindow
async function runSetup(useKeyring, hostStarting) {
  if (setupWindow && !setupWindow.isDestroyed()) { setupWindow.focus(); throw new Error('setup already open') }
  const ctx = { runtimeDir: paths.runtime, env, useKeyring, dshHome: dshHome(env), projectDirs: createProjectDirCache(() => hostClient?.listProjectDirs() ?? []) }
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
      if (fromSetup(event) && isSetupLink(url)) openInBrowser(url).catch(() => {})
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
    const loadSetup = () => { if (!win.isDestroyed()) win.loadFile(join(here, '../ui/setup.html')) }
    if (!hostStarting) return loadSetup()
    const starting = win.loadFile(join(here, '../ui/starting.html')).catch(() => {})
    // Closing on a failed start rejects; the caller reports the start error.
    Promise.all([hostStarting, starting]).then(loadSetup, () => { if (!win.isDestroyed()) win.close() })
  })
}

function showStartError(error) {
  if (quitting) return
  dialog.showMessageBox({
    type: 'error', title: 'DSH could not start', message: error.message, detail: `Log: ${logFile}`,
    buttons: ['Retry', 'Open log', 'Quit'], defaultId: 0,
  }).then(({ response }) => {
    if (response === 0) startMain()
    else if (response === 1) { shell.openPath(logFile); void quitRequests.request() }
    else void quitRequests.request()
  })
}

async function launchHost(useKeyring) {
  if (!existsSync(paths.node)) throw new Error(`bundled Node is missing at ${paths.node}`)
  const settings = settingsModule.readSettings(env)
  // First-run setup waits on a person; keep an orphan bound without timing it out at 120s.
  const startupTimeoutMs = settings.setupDone ? 120_000 : 3_600_000
  const extra = { DSH_LINUX_CREDENTIALS: useKeyring ? 'keyring' : 'file' }
  Object.assign(extra, cursorHostEnv(env, settings.cursorDelegation === true))
  Object.assign(extra, claudeChromeHostEnv(env, settings.claudeChrome === true))
  const engram = selectEngram(env.DSH_LINUX_ENGRAM, join(home, '.local/bin/engram'), paths.engram)
  if (engram) extra.DSH_LINUX_ENGRAM = engram
  if (existsSync(paths.grafana)) extra.DSH_LINUX_MCP_GRAFANA = paths.grafana
  // dsh runs `pnpm` (plugin installs) and `node` (worktrees) from PATH, and a
  // desktop session may have neither. The bundled ones go last, as a fallback:
  // your own node and pnpm, if any, still win for your projects' commands.
  extra.PATH = [userPath(env.PATH, home), paths.bin, dirname(paths.node)].filter(Boolean).join(':')
  if (quitting) throw new Error('quitting')
  let dshVersion = 'unknown'
  try { dshVersion = JSON.parse(readFileSync(join(paths.runtime, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8')).version } catch {}
  const identity = JSON.stringify({
    app: app.getVersion(), runtime: paths.runtime, dsh: dshVersion,
    credentials: extra.DSH_LINUX_CREDENTIALS, cursor: settings.cursorDelegation === true,
    claudeChrome: extra.DSH_LINUX_CLAUDE_CHROME,
    remoteAccess: settings.remoteAccess, engram, grafana: extra.DSH_LINUX_MCP_GRAFANA,
  })
  let pending
  hostMonitor?.dispose()
  const prepareProfile = () => {
    ensureProfile(env)
    try {
      if (migrateImportedModelList({ dshHome: dshHome(env), runtimeDir: paths.runtime })) {
        shellLog('removed an OpenRouter model list imported from the legacy settings.yaml')
      }
    } catch (error) {
      shellLog(`could not migrate the legacy OpenRouter model list: ${error.message}`)
    }
    try {
      if (migrateToDsh040({ dshHome: dshHome(env), runtimeDir: paths.runtime })) {
        shellLog('removed tools dsh 0.4.0 no longer has from the saved modes')
      }
    } catch (error) {
      shellLog(`could not prepare the profile for dsh 0.4.0: ${error.message}`)
    }
  }
  const started = await startHost({
    node: paths.node,
    supervisor: paths.supervisor,
    dshBin: join(paths.runtime, 'node_modules/@deepseek-ai/dsh/lib/bin.js'),
    profile: PROFILE,
    env: hostEnv(env, extra),
    cwd: home,
    logFile,
    stateDir,
    identity,
    userData: app.getPath('userData'),
    compileCache: prepareCompileCache({ env, home, version: `${app.getVersion()}-${dshVersion}` }),
    timeoutMs: startupTimeoutMs,
    beforeStart: prepareProfile,
    remoteAccessSetting: settings.remoteAccess,
    onChild: (child) => { pending = host = { child, stateDir, starting: true } },
  }).catch((error) => {
    if (host === pending) host = undefined
    throw error
  })
  host = replacementMarker.apply(started)
  hostClient = started.url ? createHostClient(started.url) : undefined
  if (!started.orphaned) {
    hostMonitor = createHostMonitor({
      handle: started,
      isAlive: ({ supervisor }) => processIdentity(supervisor.pid).startTime === supervisor.startTime,
      onExit: (code) => handleHostExit(started, code),
    })
  }
  return started
}

function handleHostExit(started, code) {
  if (quitting || started.stopping || host !== started) return
  host = undefined
  hostClient = undefined
  // Its group may still hold DSH, MCP servers and commands; stop them before asking.
  void stopHost(started)
  dialog.showMessageBox({
    type: 'error', title: 'DSH stopped', message: `The dsh process stopped unexpectedly (code ${code ?? 'unknown'}).`,
    detail: `Its log is at ${logFile}`, buttons: ['Restart', 'Open log', 'Quit'], defaultId: 0,
  }).then(({ response }) => {
    if (response === 0) startMain()
    else if (response === 1) { shell.openPath(logFile); void quitRequests.request() }
    else void quitRequests.request()
  })
}

function ensureMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return
  const ses = session.fromPartition('persist:dsh-linux')
  lockDownSession(ses, () => appOrigin)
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
  // The host takes seconds to start, so show something at once.
  startingPage = mainWindow.loadFile(join(here, '../ui/starting.html')).catch(() => {})
}

async function openMain(useKeyring) {
  ensureMainWindow()
  const started = await launchHost(useKeyring)
  const page = hostPage(started, join(here, '../ui/host-waiting.html'))
  appOrigin = page.kind === 'host' ? new URL(page.url).origin : undefined
  if (quitting) return false
  // It can be closed for good while the host starts when there is no tray.
  ensureMainWindow()
  // Replacing a page that is still loading can also reject the new page's load.
  await startingPage
  if (page.kind === 'waiting') {
    recoveryNeeded = true
    updateRestartPending()
    await mainWindow.loadFile(page.path)
    void requestRecovery(recoveries).then((outcome) => {
      if (outcome === 'cancelled') return quitRequests.request()
    }).catch(showStartError)
    return
  }
  recoveryNeeded = false
  updateRestartPending()
  await mainWindow.loadURL(page.url)
  mainStarted()
}

async function replaceForRecovery() {
  recoveryNeeded = true
  updateRestartPending()
  return restartForRecovery({
    startMain: () => startMain(true),
    onFailure: () => { recoveryNeeded = true; updateRestartPending() },
  })
}

// Ensure/attach the host and show its page or the local recovery view.
let currentKeyring = false
// One at a time: a crash dialog's Retry and Keys and connectors can overlap.
let restarting = Promise.resolve()
function startMain(replace = false) {
  restarting = restarting.catch(() => {}).then(async () => {
    if (quitting) return false
    if (replace) await stopCurrentHost()
    const opened = await openMain(currentKeyring).catch((error) => { showStartError(error); return false })
    return opened !== false
  })
  return restarting
}

async function stopCurrentHost() {
  hostMonitor?.dispose()
  hostMonitor = undefined
  hostClient = undefined
  if (!host) return
  const current = host
  current.stopping = true
  await stopHost(current.child ?? current)
  if (host === current) host = undefined
}

// Settings are read when dsh boots, so applying new ones restarts the host.
async function restartAfterSettings(message) {
  replacementMarker.mark()
  await restarts.request(() => startMain(true), {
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
    onError: logOpenError,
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

// Typing outside a text field goes to the message box (dsh-linux-plugins
// client) unless settings.typeToFocus is false; the menus switch it without a
// reload.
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
    { id: 'restart-now', label: 'Restart now (stops running tasks)', visible: restarts.waiting || recoveries.waiting || recoveryNeeded, click: restartNow },
    { id: 'restart-shell', label: 'Restart', click: () => shellLifecycle.restart(true) },
    { label: 'Keys and connectors…', click: () => reconfigure() },
    { label: 'Agent accounts…', click: () => showAgentAccounts() },
    importSessionsMenuItem(() => { void openSessionImport({ mainWindow, showMain }) }),
    typeToFocusItem(),
    { label: 'Open log', click: () => shell.openPath(logFile) },
    { type: 'separator' },
    { id: 'quit', label: 'Quit', click: () => { void quitRequests.request() } },
  ]))
  tray.on('click', () => showMain())
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => { showMain(); if (wantsOncall(argv)) startOncall() })
  app.on('before-quit', () => shellLifecycle.beforeQuit())
  app.on('will-quit', (event) => { void shellLifecycle.willQuit(event) })
  // A terminal or session logout ends us with a signal: take the host down too.
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(sig, () => shellLifecycle.exit('stop'))
  // Only once the main window has existed: closing the first-run window must not
  // quit before the host starts (a cancelled setup quits on its own).
  app.on('window-all-closed', () => { if (!tray && mainWindow) void quitRequests.request() })

  app.whenReady().then(async () => {
    const settings = settingsModule = await loadSettingsModule(paths.runtime)
    typeToFocus = settings.readSettings(env).typeToFocus !== false
    app.setAboutPanelOptions(aboutPanelOptions({ appVersion: app.getVersion(), runtime: paths.runtime, icon: existsSync(paths.icon) ? paths.icon : undefined }))
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'DSH', submenu: [{ role: 'about', label: 'About DSH for Linux' }, { type: 'separator' }, { label: 'Keys and connectors…', click: () => reconfigure() }, { label: 'Agent accounts…', click: () => showAgentAccounts() }, importSessionsMenuItem(() => { void openSessionImport({ mainWindow, showMain }) }), typeToFocusItem(), { id: 'restart-now', label: 'Restart now (stops running tasks)', visible: false, click: restartNow }, { id: 'restart-shell', label: 'Restart', accelerator: 'Control+Alt+R', click: () => shellLifecycle.restart(true) }, { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { id: 'quit', label: 'Quit', accelerator: 'Ctrl+Q', click: () => { void quitRequests.request() } }] },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' },
          { role: 'resetZoom' }, { role: 'zoomIn' },
          // Electron's Zoom In accelerator is Ctrl+Plus, which needs Shift on
          // keyboards where + shares the = key. Bind the unshifted key too.
          { role: 'zoomIn', accelerator: 'CommandOrControl+=', visible: false },
          { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]))
    const useKeyring = env.DSH_LINUX_CREDENTIALS_OVERRIDE ? env.DSH_LINUX_CREDENTIALS_OVERRIDE === 'keyring' : keyringAvailable()
    currentKeyring = useKeyring
    const needsSetup = !settings.readSettings(env).setupDone
    if (needsSetup) {
      let startError
      const hostStarting = launchHost(useKeyring)
      hostStarting.catch((error) => { startError = error })
      try { await runSetup(useKeyring, hostStarting) } catch {
        if (startError) throw startError
        if (setupWindow && !setupWindow.isDestroyed()) return
        // A pre-existing host is not ours to stop; a host this shell launched is stopped by will-quit cleanup.
        if (host?.attached) shellLifecycle.exit('preserve')
        else app.quit()
        return
      }
    }
    createTray()
    if (needsSetup) {
      replacementMarker.mark()
      if (await requestRecovery(recoveries) === 'cancelled') {
        await quitRequests.request()
        return
      }
    } else await startMain()
    shellLog('shell ready')
    if (wantsOncall(process.argv)) startOncall()
  }).catch((error) => {
    shellLog(`startup failed: ${error.stack || error.message}`)
    dialog.showErrorBox('DSH for Linux could not start', `${error.message}\n\nLog: ${logFile}`)
    app.quit()
  })
}
