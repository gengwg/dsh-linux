// Drive the real Electron app over the Chrome DevTools Protocol with Node's
// built-in WebSocket: launch under Xvfb, attach to a window, run DOM steps.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '../..')
export const electronBin = join(repo, 'shell/node_modules/electron/dist/electron')

export function freePort() {
  return new Promise((res) => {
    const srv = createServer().listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)) })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startDisplay() {
  for (let number = 90; number < 200; number++) {
    if (existsSync(`/tmp/.X${number}-lock`) || existsSync(`/tmp/.X11-unix/X${number}`)) continue
    const child = spawn('Xvfb', [`:${number}`, '-screen', '0', '1440x920x24', '-ac'], { detached: true, stdio: 'ignore' })
    let exited = false
    child.once('exit', () => { exited = true })
    for (let i = 0; i < 100 && !exited; i++) {
      if (existsSync(`/tmp/.X11-unix/X${number}`)) return { child, name: `:${number}` }
      await sleep(30)
    }
    try { process.kill(-child.pid, 'SIGKILL') } catch {}
  }
  throw new Error('no free Xvfb display for a relaunch test')
}

async function stopDisplay(display) {
  if (!display || display.child.exitCode !== null || display.child.signalCode !== null) return
  const done = new Promise((resolve) => display.child.once('exit', resolve))
  try { process.kill(-display.child.pid, 'SIGTERM') } catch {}
  const timer = setTimeout(() => { try { process.kill(-display.child.pid, 'SIGKILL') } catch {} }, 2000)
  await done
  clearTimeout(timer)
}
// A child killed by a signal keeps exitCode null and sets signalCode instead.
const hasExited = (child) => child.exitCode !== null || child.signalCode !== null
const CDP_REPLY_TIMEOUT_MS = 60_000

// CDP key modifier bits shared by tests that send physical key chords.
export const MODIFIERS = Object.freeze({ ALT: 1, CTRL: 2, META: 4, SHIFT: 8 })
export const ARROW_KEY_CODES = Object.freeze({ ArrowDown: 40, ArrowUp: 38 })
// Windows virtual-key codes (VK_LEFT=0x25, VK_RIGHT=0x27, VK_BACK=0x08,
// VK_ESCAPE=0x1B, VK_OEM_COMMA=0xBC, 'N'=0x4E): Electron's CDP input needs them
// alongside `code` for arrows, Backspace, Escape, and punctuation shortcuts.
export const KEYS = Object.freeze({
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Comma: { key: ',', code: 'Comma', keyCode: 188 },
  KeyN: { key: 'n', code: 'KeyN', keyCode: 78 },
})

/**
 * Start the app. `command` defaults to the checkout (`electron shell/`);
 * pass the installed binary to test a package. `wrap` prefixes the command
 * (xvfb-run, dbus-run-session).
 */
export async function launchApp({ env, command, args = [], checkout = false, inspect = false, persistentDisplay = false, wrap = ['xvfb-run', '-a', '-s', '-screen 0 1440x920x24'] }) {
  const port = await freePort()
  const inspectPort = inspect ? await freePort() : undefined
  const display = persistentDisplay ? await startDisplay() : undefined
  if (display) wrap = []
  const pages = new Set()
  const cmd = command ?? [electronBin, join(repo, 'shell')]
  // A checkout's Electron has no root-owned sandbox helper and installing one
  // needs root. Only an explicit checkout launch may disable it; an installed
  // binary always keeps Chromium's sandbox, including with a custom entrypoint.
  const devFlags = command && !checkout ? [] : ['--no-sandbox']
  // Under Xvfb, never pick up the desktop's Wayland session.
  env = { ...env, XDG_SESSION_TYPE: 'x11', ELECTRON_OZONE_PLATFORM_HINT: 'x11' }
  if (display) env.DISPLAY = display.name
  delete env.WAYLAND_DISPLAY
  const argv = [...wrap, cmd[0], ...(inspectPort ? [`--inspect=${inspectPort}`] : []), ...cmd.slice(1), ...devFlags, '--ozone-platform=x11', `--remote-debugging-port=${port}`, ...args]
  const child = spawn(argv[0], argv.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  let output = ''
  child.stdout.on('data', (d) => { output += d })
  child.stderr.on('data', (d) => { output += d })
  const attachPage = async (match, timeoutMs) => {
    try {
      const page = await attach(port, match, timeoutMs)
      pages.add(page)
      return page
    } catch (error) {
      throw new Error(`${error.message}\napp output (tail):\n${output.slice(-3000)}`)
    }
  }
  // The inspector answers before Electron has finished starting, and a Restart's
  // replacement is attached in that window. Requiring 'electron' before Electron
  // registers it can load the npm package instead and keep returning it, so look
  // for the registration first. Return only once the main process can be scripted.
  const attachInspector = async (timeoutMs) => {
    if (!inspectPort) throw new Error('launchApp was not given inspect: true')
    const page = await attach(inspectPort, () => true, timeoutMs)
    pages.add(page)
    await page.waitFor(`!!process.getBuiltinModule('module')._cache.electron && typeof require('electron').app === 'object' && typeof require('electron').BrowserWindow?.getAllWindows === 'function'`, { what: 'Electron windows in the inspected main process' })
    return page
  }
  // For a launch that should quit by itself, such as a second instance handing over.
  const exited = (timeoutMs = 60_000) => new Promise((res, rej) => {
    if (hasExited(child)) return res()
    const timer = setTimeout(() => {
      killTree(child, port)
      rej(new Error(`the app did not exit within ${timeoutMs}ms\napp output (tail):\n${output.slice(-3000)}`))
    }, timeoutMs)
    child.once('exit', () => { clearTimeout(timer); res() })
  })
  return { child, port, inspectPort, display: display?.name, output: () => output, attach: attachPage, attachInspector, exited, kill: async () => {
    for (const page of pages) page.close()
    await killTree(child, port)
    await stopDisplay(display)
  } }
}

// The app's main process: it carries the debugging port, is not a Chromium
// helper (--type=), and is the innermost such process under the wrappers.
export function appMainPid(port) {
  let pids
  try { pids = execFileSync('pgrep', ['-f', `remote-debugging-port=${port}`], { encoding: 'utf8' }).trim().split('\n').map(Number) } catch { return undefined }
  const procs = pids.flatMap((pid) => {
    try {
      if (readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('--type=')) return []
      return [{ pid, ppid: Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[1]) }]
    } catch { return [] }
  })
  return procs.find((p) => !procs.some((q) => q.ppid === p.pid))?.pid
}

// Stop the app first, as a logout would, so it shuts down its dsh host (its
// own process group); signalling the whole wrapper group at once takes Xvfb
// down under the app before it can, and the host outlives the test.
function killTree(child, port) {
  return new Promise((res) => {
    const group = (signal = 'SIGTERM') => { try { process.kill(-child.pid, signal) } catch { try { child.kill(signal) } catch {} } }
    const timers = [setTimeout(() => group('SIGTERM'), 10_000), setTimeout(() => group('SIGKILL'), 18_000)]
    // The wrapper can exit before Chromium's helpers, which then write into a
    // home the test has already removed; wait for the whole group.
    const finish = async () => {
      timers.forEach(clearTimeout)
      const alive = () => { try { process.kill(-child.pid, 0); return true } catch { return false } }
      for (let i = 0; i < 100 && alive(); i++) await new Promise((r) => setTimeout(r, 100))
      if (alive()) group('SIGKILL')
      res()
    }
    if (hasExited(child)) void finish()
    else child.once('exit', finish)
    const main = appMainPid(port)
    if (main) { try { process.kill(main, 'SIGTERM') } catch {} } else group('SIGTERM')
  })
}

export async function targets(port) {
  try { return await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json() } catch { return [] }
}

/** Wait for a page target whose URL matches, then connect to it. */
export async function attach(port, match, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const t = (await targets(port)).find((x) => (x.type === 'page' || x.type === 'node') && match(x.url))
    if (t) return connect(t.webSocketDebuggerUrl, t.url)
    await sleep(300)
  }
  throw new Error(`no page matching ${match} within ${timeoutMs}ms; targets: ${JSON.stringify((await targets(port)).map((x) => x.url))}`)
}

async function connect(wsUrl, url) {
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let id = 0
  const pending = new Map()
  const events = []
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    else events.push(msg)
  }
  // A renderer that stops answering, or a page that goes away, must fail the
  // call that waited on it: an unanswered call otherwise hangs the whole run.
  ws.onclose = () => {
    for (const settle of pending.values()) settle({ error: { message: `connection to ${url} closed` } })
    pending.clear()
  }
  const send = (method, params = {}) => new Promise((res, rej) => {
    if (ws.readyState >= WebSocket.CLOSING) return rej(new Error(`${method}: connection to ${url} closed`))
    const n = ++id
    const timer = setTimeout(() => { pending.delete(n); rej(new Error(`${method} ${JSON.stringify(params).slice(0, 160)}: no reply within ${CDP_REPLY_TIMEOUT_MS / 1000}s`)) }, CDP_REPLY_TIMEOUT_MS)
    pending.set(n, (msg) => { clearTimeout(timer); msg.error ? rej(new Error(`${method}: ${msg.error.message}`)) : res(msg.result) })
    ws.send(JSON.stringify({ id: n, method, params }))
  })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true })
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    return r.result.value
  }
  const waitFor = async (expression, { timeoutMs = 60_000, what = expression } = {}) => {
    const deadline = Date.now() + timeoutMs
    let last
    while (Date.now() < deadline) {
      try { last = await evaluate(expression); if (last) return last } catch (e) { last = e.message }
      await sleep(250)
    }
    throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)?.slice(0, 300)})`)
  }
  // Type like a user: focus the element, then insert text through the input pipeline.
  const typeInto = async (selector, text) => {
    await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); return true })()`)
    await send('Input.insertText', { text })
  }
  // modifiers is CDP's bitmask: Alt 1, Ctrl 2, Meta 4, Shift 8.
  const press = async (key, { code = key, keyCode = { Enter: 13 }[key] ?? 0, modifiers = 0 } = {}) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
  }
  // Real key events that carry text, as a keyboard sends them; letters and digits only.
  const typeKeys = async (text) => {
    for (const ch of text) {
      const upper = ch.toUpperCase()
      const code = /[a-z]/i.test(ch) ? `Key${upper}` : `Digit${ch}`
      const keyCode = upper.charCodeAt(0)
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
    }
  }
  return { url, send, evaluate, waitFor, typeInto, press, typeKeys, events, close: () => ws.close() }
}
