// Start and supervise the dsh web host: a child process running the pinned
// dsh under the bundled Node, on loopback with an OS-assigned port. The launch
// URL (it carries a one-time token) is read from the child's stdout and never
// logged or passed on the command line.
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Only a complete line counts: output can arrive mid-token.
const LAUNCH_LINE = /^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9._~-]+)\r?\n/m

export function parseLaunchUrl(text) {
  const m = LAUNCH_LINE.exec(text)
  return m ? m[1] : undefined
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

/**
 * Spawn `node dsh --profile <profile> --no-open --port 0` (a web-app profile).
 * Resolves with { url, child } once the launch line appears; rejects if the
 * child exits first or the deadline passes.
 */
export function startHost({ node, dshBin, profile, env, cwd, logFile, timeoutMs = 120_000, onChild }) {
  mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 })
  const log = createWriteStream(logFile, { flags: 'a', mode: 0o600 })
  // Its own process group, so stopping it also stops what it started (MCP
  // servers, Engram, sandboxed commands).
  const child = spawn(node, [dshBin, '--profile', profile, '--no-open', '--port', '0'], {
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
      const url = parseLaunchUrl(buffered)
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
