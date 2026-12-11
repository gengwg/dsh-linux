// Start and supervise the dsh web host: a child process running the pinned
// dsh under the bundled Node, on loopback with an OS-assigned port, or the
// fixed port remote access asks for. The launch URL (it carries a one-time
// token) is read from the child's stdout and never logged or passed on the
// command line.
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'

// Only a complete line counts: output can arrive mid-token.
const LAUNCH_LINE = /^dsh web: (https?:\/\/([^\s/?#]+)\/\?token=([A-Za-z0-9._~-]+))\r?\n/m
const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d+\//

export function parseLaunchUrl(text, remote) {
  const m = LAUNCH_LINE.exec(text)
  if (!m) return undefined
  const [, url, host, token] = m
  if (LOOPBACK_URL.test(url)) return url
  // With remote access dsh announces the public address; the window stays on loopback.
  if (remote && url.startsWith('https://') && host === remote.host) return `http://127.0.0.1:${remote.port}/?token=${token}`
  return undefined
}

// Opt-in access from other devices, from settings.json `remoteAccess`:
// { port, publicUrl }. dsh keeps listening on loopback, on a fixed port that a
// reverse proxy such as `tailscale serve` fronts with HTTPS, and advertises
// that address, so its Remote Connection page offers QR sign-in for it.
export function remoteAccess(setting) {
  if (setting === undefined || setting === null) return undefined
  const { port, publicUrl } = setting
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('remoteAccess.port must be a whole number from 1024 to 65535')
  let url
  try { url = new URL(publicUrl) } catch { throw new Error('remoteAccess.publicUrl must be a URL') }
  if (url.protocol !== 'https:') throw new Error('remoteAccess.publicUrl must be https://, such as the address `tailscale serve` gives')
  // dsh refuses a public URL with any path, query or fragment, even an empty `?` or `#`.
  if (url.href !== `${url.origin}/`) throw new Error('remoteAccess.publicUrl must be an origin with no path, such as https://<machine>.<tailnet>.ts.net/')
  return { port, host: url.host, args: ['--port', String(port), '--public-url', url.href, '--trusted-host', url.host] }
}

export function redact(text) {
  return String(text).replace(/([?&]token=)[^\s&]+/g, '$1[redacted]')
}

// Environment for the host: the user's environment minus what belongs to the
// Electron process, plus what the bundle reads. Electron variables leaking into
// a Node child would make it behave as Electron.
export function hostEnv(base, extra) {
  const env = { ...base }
  for (const key of Object.keys(env)) {
    if (key.startsWith('ELECTRON_') || key === 'NODE_OPTIONS' || key === 'CHROME_DESKTOP') delete env[key]
  }
  return { ...env, ...extra }
}

export function selectEngram(configured, shared, bundled, exists = existsSync) {
  return [configured, shared, bundled].find((path) => path && exists(path))
}

// A desktop launch gets the session's PATH, which on Ubuntu lacks the user bin
// folders that ~/.profile adds for login shells, so tools installed there
// (gcx, uv) were "not found" in the app. Add them the way ~/.profile does.
export function userPath(path, home, exists = existsSync) {
  const have = new Set((path ?? '').split(':'))
  const add = [join(home, '.local/bin'), join(home, 'bin')].filter((d) => !have.has(d) && exists(d))
  return [...add, path].filter(Boolean).join(':')
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

/**
 * Spawn `node dsh --profile <profile> --no-open --port 0` (a web-app profile),
 * or with the remote access flags when `remoteAccessSetting` is valid and its
 * port is free; otherwise the reason is logged and the host stays on this
 * computer only, so a bad setting or a busy port never keeps the app from starting.
 * Resolves with { url, child } once the launch line appears; rejects if the
 * child exits first or the deadline passes.
 */
export async function startHost({ node, dshBin, profile, env, cwd, logFile, timeoutMs = 120_000, onChild, remoteAccessSetting }) {
  mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 })
  const log = createWriteStream(logFile, { flags: 'a', mode: 0o600 })
  let remote
  let remoteProblem
  try { remote = remoteAccess(remoteAccessSetting) } catch (error) { remoteProblem = error.message }
  if (remote && !(await portFree(remote.port))) {
    remoteProblem = `port ${remote.port} is in use`
    remote = undefined
  }
  // Its own process group, so stopping it also stops what it started (MCP
  // servers, Engram, sandboxed commands).
  const child = spawn(node, [dshBin, '--profile', profile, '--no-open', ...remote?.args ?? ['--port', '0']], {
    env, cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  })
  // The caller owns the child from now on, so quitting mid-start can stop it.
  onChild?.(child, log)
  // Redact whole lines only: a token split across two chunks must not leak.
  const lineWriter = () => {
    let partial = ''
    return {
      write(text) {
        const lines = (partial + text).split('\n')
        partial = lines.pop()
        if (lines.length) log.write(`${lines.map(redact).join('\n')}\n`)
      },
      flush() { if (partial) log.write(`${redact(partial)}\n`); partial = '' },
    }
  }
  const out = lineWriter()
  const err = lineWriter()
  log.write(`\n--- ${new Date().toISOString()} starting dsh (${profile})\n`)
  if (remoteProblem) log.write(`remote access off: ${remoteProblem}\n`)
  else if (remote) log.write(`remote access on: port ${remote.port}, public ${remote.host}\n`)
  return new Promise((resolve, reject) => {
    let buffered = ''
    let settled = false
    const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value) } }
    const fail = (error) => { if (!settled) { finish(reject, error); stopHost(child).then(() => log.end()) } }
    const timer = setTimeout(() => fail(new Error(`dsh did not start within ${timeoutMs / 1000}s; see ${logFile}`)), timeoutMs)
    child.stdout.on('data', (d) => {
      const text = d.toString()
      out.write(text)
      if (settled) return
      buffered += text
      const url = parseLaunchUrl(buffered, remote)
      if (url) finish(resolve, { url, child, log })
    })
    child.stderr.on('data', (d) => err.write(d.toString()))
    child.on('exit', (code, signal) => {
      out.flush()
      err.flush()
      log.write(`--- dsh exited (code ${code}, signal ${signal})\n`)
      fail(new Error(`dsh exited before it was ready (code ${code}); see ${logFile}`))
    })
    child.on('error', (error) => fail(error))
  })
}

function signalGroup(child, signal) {
  try { process.kill(-child.pid, signal) } catch { try { child.kill(signal) } catch {} }
}

/** Ask the host and everything it started to stop, then make sure they do. */
export function stopHost(child, graceMs = 5000) {
  return new Promise((resolve) => {
    if (!child) return resolve()
    // Already gone: what it started (MCP servers, Engram, commands) may not be.
    if (child.exitCode !== null || child.signalCode !== null) { signalGroup(child, 'SIGTERM'); return resolve() }
    const timer = setTimeout(() => signalGroup(child, 'SIGKILL'), graceMs)
    child.once('exit', () => { clearTimeout(timer); signalGroup(child, 'SIGTERM'); resolve() })
    signalGroup(child, 'SIGTERM')
  })
}
