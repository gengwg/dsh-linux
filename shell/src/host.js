// Ensure, attach and stop the detached plain-Node supervisor for the pinned dsh.
// The supervisor owns logging and the reusable process token; this module owns
// validation and recovery so a shell never starts a second host over a live one.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'

const LAUNCH_LINE = /^dsh web: (https?:\/\/([^\s/?#]+)\/\?token=([A-Za-z0-9._~-]+))\r?\n/m
const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d+\//

export function parseLaunchUrl(text, remote) {
  const m = LAUNCH_LINE.exec(text)
  if (!m) return undefined
  const [, url, host, token] = m
  if (LOOPBACK_URL.test(url)) return url
  if (remote && url.startsWith('https://') && host === remote.host) return `http://127.0.0.1:${remote.port}/?token=${token}`
  return undefined
}

export function redact(text) {
  return String(text).replace(/([?&]token=)[^\s&]+/g, '$1[redacted]')
}

function procFields(pid) {
  const text = readFileSync(`/proc/${pid}/stat`, 'utf8')
  return text.slice(text.lastIndexOf(') ') + 2).split(' ')
}

export function processIdentity(pid) {
  return { pid, startTime: procFields(pid)[19] }
}

export function groupMembers(pgid) {
  const members = []
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const fields = procFields(Number(entry))
      if (fields[0] !== 'Z' && Number(fields[2]) === pgid) members.push(Number(entry))
    } catch {}
  }
  return members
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const ownerPath = (stateDir) => join(stateDir, 'host/lock/owner.json')
const preparations = new Map()

function readOwner(stateDir) {
  let record
  try { record = JSON.parse(readFileSync(ownerPath(stateDir), 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw new Error(`invalid host owner state: ${error.message}`)
  }
  if (record?.version !== 1 || !['starting', 'ready'].includes(record.status) || typeof record.nonce !== 'string' ||
      !Number.isInteger(record.supervisor?.pid) || typeof record.supervisor?.startTime !== 'string' ||
      (record.dsh !== null && (!Number.isInteger(record.dsh?.pid) || typeof record.dsh?.startTime !== 'string'))) {
    throw new Error('invalid host owner state schema')
  }
  return record
}

function sameProcess(identity) {
  if (!identity) return false
  try { return processIdentity(identity.pid).startTime === identity.startTime } catch { return false }
}

function hasOwner(pid, nonce) {
  if (!nonce) return false
  try { return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`DSH_LINUX_HOST_OWNER=${nonce}`) } catch { return false }
}

function isDsh(pid, nonce, dshBin) {
  try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(dshBin) && hasOwner(pid, nonce) } catch { return false }
}

function retire(stateDir, nonce) {
  if (!nonce) return
  const lock = join(stateDir, 'host/lock')
  try {
    if (JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')).nonce !== nonce) return
    const retired = join(stateDir, `host/.retired-${nonce}-${process.pid}`)
    renameSync(lock, retired)
    rmSync(retired, { recursive: true, force: true })
  } catch {}
}

function inspectHost(stateDir, dshBin) {
  const record = readOwner(stateDir)
  if (!record) return undefined
  const supervisorAlive = sameProcess(record.supervisor)
  let dshAlive = sameProcess(record.dsh)
  const members = groupMembers(record.supervisor.pid)
  if (!dshAlive) {
    const pid = members.find((member) => isDsh(member, record.nonce, dshBin))
    if (pid) {
      record.dsh = processIdentity(pid)
      dshAlive = true
    }
  }
  if (!supervisorAlive && !dshAlive && members.length === 0) {
    retire(stateDir, record.nonce)
    return undefined
  }
  if (!supervisorAlive && !dshAlive && !members.some((pid) => hasOwner(pid, record.nonce))) {
    throw new Error(`cannot identify the processes in host group ${record.supervisor.pid}`)
  }
  return { record, supervisorAlive, dshAlive, orphaned: !supervisorAlive }
}

function validReady(record, remote) {
  return record.status === 'ready' && typeof record.url === 'string' && parseLaunchUrl(`dsh web: ${record.url}\n`, remote) === record.url
}

function handle(stateDir, identity, found, child, remote) {
  const { record, orphaned } = found
  if (record.status === 'ready' && !validReady(record, remote)) throw new Error('host owner record has an invalid launch URL')
  const owned = child && record.supervisor.pid === child.pid
  const result = {
    ...record, stateDir, attached: !owned, stale: record.identity !== identity,
    orphaned, child: owned ? child : undefined,
  }
  if (owned) Object.assign(child, result)
  return result
}

async function authorize(stateDir, record, beforeStart) {
  const start = join(stateDir, 'host/lock/start')
  if (existsSync(start)) return
  let pending = preparations.get(start)
  if (!pending) {
    pending = (async () => {
      await beforeStart?.()
      // Renamed into place: the supervisor polls for this file and rejects an empty one.
      const temp = `${start}.${process.pid}.tmp`
      writeFileSync(temp, record.nonce, { mode: 0o600 })
      if (existsSync(start)) rmSync(temp)
      else renameSync(temp, start)
    })().finally(() => preparations.delete(start))
    preparations.set(start, pending)
  }
  await pending
}

/** Ensure one ready host, or return a live stale/orphaned host for coordinated recovery. */
export async function startHost({ node, supervisor = join(import.meta.dirname, 'host-process.js'), dshBin, profile, env, cwd, logFile,
  stateDir = dirname(logFile), identity = '', userData, beforeStart, timeoutMs = 120_000, onChild, remoteAccessSetting, compileCache }) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  let remote
  let remoteProblem
  try { remote = remoteAccess(remoteAccessSetting) } catch (error) { remoteProblem = error.message }
  if (remote && !(await portFree(remote.port))) {
    remoteProblem = `port ${remote.port} is in use`
    remote = undefined
  }
  if (remoteProblem) appendFileSync(logFile, `remote access off: ${remoteProblem}\n`)
  else if (remote) appendFileSync(logFile, `remote access on: port ${remote.port}, public ${remote.host}\n`)
  // The single-instance lock lives in userData, so only shells that share it may
  // share a host: any attached shell stops the host when it quits. That includes
  // a stale or orphaned host, whose recovery also stops it. Records from before
  // userData was kept have none and still attach.
  const inspect = () => {
    const found = inspectHost(stateDir, dshBin)
    const owner = found?.record.userData
    if (userData && owner && owner !== userData) {
      throw new Error(`the running dsh host belongs to the app using ${owner}, not ${userData}; set XDG_STATE_HOME to run a separate copy`)
    }
    return found
  }
  let child
  let spawnError
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(25)) {
    const found = inspect()
    if (found) {
      const { record, supervisorAlive, dshAlive, orphaned } = found
      if (orphaned || record.identity !== identity) return handle(stateDir, identity, found, child, remote)
      if (record.status === 'starting' && supervisorAlive && !record.dsh) {
        try { await authorize(stateDir, record, beforeStart) } catch (error) {
          if (child && record.supervisor.pid === child.pid) await stopHost(child, 1000)
          throw error
        }
      } else if (validReady(record, remote) && supervisorAlive && dshAlive) {
        return handle(stateDir, identity, found, child, remote)
      }
    } else if (!child || child.exitCode !== null || child.signalCode !== null) {
      if (spawnError) throw spawnError
      if (child && child.exitCode !== 75) throw new Error(`dsh exited before it was ready (code ${child.exitCode}); see ${logFile}`)
      child = spawn(node, [supervisor, JSON.stringify({
        node, dshBin, profile, cwd, stateDir, logFile, identity, userData, remote, compileCache, gate: true, gateTimeoutMs: timeoutMs,
      })], { env, detached: true, stdio: 'ignore' })
      child.stateDir = stateDir
      child.once('error', (error) => { spawnError = error })
      onChild?.(child)
    }
  }
  const found = inspect()
  if (found) return handle(stateDir, identity, found, child, remote)
  if (child) await stopHost(child, 1000)
  throw new Error(`dsh did not start within ${timeoutMs / 1000}s; see ${logFile}`)
}

async function waitForEmptyGroup(pgid, timeoutMs) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(25)) {
    if (groupMembers(pgid).length === 0) return true
  }
  return groupMembers(pgid).length === 0
}

/** Stop the owned process group, escalating until no descendants remain. */
export async function stopHost(handle, graceMs = 5000) {
  if (!handle) return true
  let record = handle.nonce ? handle : undefined
  if (!record && handle.stateDir) {
    try { record = readOwner(handle.stateDir) } catch {}
  }
  const supervisor = record?.supervisor ?? handle.supervisor ?? (handle.pid ? { pid: handle.pid } : undefined)
  if (!supervisor?.pid) return true
  const pgid = supervisor.pid
  const nonce = record?.nonce ?? handle.nonce
  const stateDir = record?.stateDir ?? handle.stateDir
  const members = groupMembers(pgid)
  let owned = sameProcess(supervisor) || sameProcess(record?.dsh ?? handle.dsh) || members.some((pid) => hasOwner(pid, nonce))
  if (!record && handle.pid && handle.exitCode === null && handle.signalCode === null) {
    try { processIdentity(handle.pid); owned = true } catch {}
  }
  if (members.length === 0) {
    if (stateDir) retire(stateDir, nonce)
    return true
  }
  if (!owned) return false
  try { process.kill(-pgid, 'SIGTERM') } catch {}
  if (await waitForEmptyGroup(pgid, graceMs)) {
    if (stateDir) retire(stateDir, nonce)
    return true
  }
  try { process.kill(-pgid, 'SIGKILL') } catch {}
  const empty = await waitForEmptyGroup(pgid, graceMs)
  if (empty && stateDir) retire(stateDir, nonce)
  return empty
}
