// Detached plain-Node owner for DSH, its process group, redacted logs and
// private handoff state. Packaged outside ASAR; keep this file self-contained.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, createWriteStream, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const LAUNCH_LINE = /^dsh web: (https?:\/\/([^\s/?#]+)\/\?token=([A-Za-z0-9._~-]+))\r?\n/m
const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d+\//
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function redact(text) {
  return String(text).replace(/([?&]token=)[^\s&]+/g, '$1[redacted]')
}

export function parseLaunchUrl(text, remote) {
  const m = LAUNCH_LINE.exec(text)
  if (!m) return undefined
  const [, url, host, token] = m
  if (LOOPBACK_URL.test(url)) return url
  if (remote && url.startsWith('https://') && host === remote.host) return `http://127.0.0.1:${remote.port}/?token=${token}`
  return undefined
}

function procFields(pid) {
  const text = readFileSync(`/proc/${pid}/stat`, 'utf8')
  return text.slice(text.lastIndexOf(') ') + 2).split(' ')
}

export function processIdentity(pid) {
  return { pid, startTime: procFields(pid)[19] }
}

function ensurePrivateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw new Error(`host state is not an owned directory: ${path}`)
  chmodSync(path, 0o700)
}

function writeJsonAtomic(path, value) {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
  const fd = openSync(temp, 'wx', 0o600)
  try {
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`)
    fsyncSync(fd)
  } finally { closeSync(fd) }
  renameSync(temp, path)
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

function signalOthers(pgid, signal) {
  for (const pid of groupMembers(pgid)) {
    if (pid !== process.pid) try { process.kill(pid, signal) } catch {}
  }
}

async function waitForGroupExit(pgid, timeoutMs) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(50)) {
    if (!groupMembers(pgid).some((pid) => pid !== process.pid)) return true
  }
  return !groupMembers(pgid).some((pid) => pid !== process.pid)
}

function retireLock(hostDir, nonce) {
  const lock = join(hostDir, 'lock')
  try {
    const current = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'))
    if (current.nonce !== nonce) return
    const retired = join(hostDir, `.retired-${nonce}`)
    renameSync(lock, retired)
    rmSync(retired, { recursive: true, force: true })
  } catch {}
}

// An import rather than NODE_COMPILE_CACHE, which every node the agents run would inherit.
function compileCacheArgs(dir) {
  const source = `import { enableCompileCache } from 'node:module'; enableCompileCache(${JSON.stringify(dir)})`
  return ['--import', `data:text/javascript,${encodeURIComponent(source)}`]
}

export async function runSupervisor(config) {
  const { node, dshBin, profile, env = process.env, cwd, stateDir, logFile, identity, userData, remote, compileCache } = config
  const hostDir = join(stateDir, 'host')
  ensurePrivateDir(hostDir)
  const nonce = randomUUID()
  const supervisor = processIdentity(process.pid)
  const lock = join(hostDir, 'lock')
  const claim = join(hostDir, `.claim-${process.pid}-${nonce}`)
  let record = { version: 1, status: 'starting', nonce, supervisor, dsh: null, url: null, identity, userData }
  mkdirSync(claim, { mode: 0o700 })
  writeJsonAtomic(join(claim, 'owner.json'), record)
  try { renameSync(claim, lock) } catch {
    rmSync(claim, { recursive: true, force: true })
    return 75
  }

  mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 })
  const logFd = openSync(logFile, 'a', 0o600)
  chmodSync(logFile, 0o600)
  const log = createWriteStream(logFile, { fd: logFd, mode: 0o600 })
  log.write(`\n--- ${new Date().toISOString()} starting supervised dsh (${profile})\n`)
  let stopping = false
  let forceTimer
  const stop = () => {
    if (stopping) return
    stopping = true
    signalOthers(supervisor.pid, 'SIGTERM')
    forceTimer = setTimeout(() => signalOthers(supervisor.pid, 'SIGKILL'), 5000)
  }
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, stop)

  let child
  let exited
  try {
    if (config.gate) {
      const gateTimeoutMs = config.gateTimeoutMs ?? 120_000
      const gateDeadline = Date.now() + gateTimeoutMs
      while (!existsSync(join(lock, 'start'))) {
        if (stopping) {
          clearTimeout(forceTimer)
          retireLock(hostDir, nonce)
          log.end()
          return 0
        }
        if (Date.now() >= gateDeadline) throw new Error(`supervisor start authorization was not received within ${gateTimeoutMs}ms`)
        await sleep(20)
      }
      if (readFileSync(join(lock, 'start'), 'utf8') !== nonce) throw new Error('supervisor start authorization does not match its owner')
    }
    if (stopping) {
      clearTimeout(forceTimer)
      retireLock(hostDir, nonce)
      log.end()
      return 0
    }
    const args = ['--use-system-ca', ...compileCache ? compileCacheArgs(compileCache) : [], dshBin, '--profile', profile, '--no-open', ...remote?.args ?? ['--port', '0']]
    child = spawn(node, args, { env: { ...env, DSH_LINUX_HOST_OWNER: nonce }, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    record = { ...record, dsh: processIdentity(child.pid) }
    writeJsonAtomic(join(lock, 'owner.json'), record)
    exited = new Promise((resolve) => {
      child.once('error', (error) => { log.write(`supervisor spawn error: ${error.message}\n`); resolve({ code: 1, signal: null }) })
      child.once('exit', (code, signal) => resolve({ code, signal }))
    })
    let buffered = ''
    const lineWriter = () => {
      let partial = ''
      return {
        write(text) {
          const lines = (partial + text).split('\n')
          partial = lines.pop() ?? ''
          for (const line of lines) log.write(`${redact(line)}\n`)
        },
        flush() { if (partial) log.write(`${redact(partial)}\n`); partial = '' },
      }
    }
    const out = lineWriter()
    const err = lineWriter()
    child.stdout.on('data', (data) => {
      const text = data.toString()
      out.write(text)
      if (record.status === 'ready') return
      buffered = `${buffered}${text}`.slice(-1_000_000)
      const url = parseLaunchUrl(buffered, remote)
      if (url) {
        record = { ...record, status: 'ready', url }
        writeJsonAtomic(join(lock, 'owner.json'), record)
      }
    })
    child.stderr.on('data', (data) => err.write(data.toString()))
    const result = await exited
    out.flush()
    err.flush()
    log.write(`--- dsh exited (code ${result.code}, signal ${result.signal})\n`)
    stop()
    await waitForGroupExit(supervisor.pid, 5500)
    clearTimeout(forceTimer)
    retireLock(hostDir, nonce)
    log.end()
    return stopping && result.code === null ? 0 : (result.code ?? 0)
  } catch (error) {
    log.write(`supervisor failed: ${error.message}\n`)
    stop()
    await waitForGroupExit(supervisor.pid, 5500)
    clearTimeout(forceTimer)
    retireLock(hostDir, nonce)
    log.end()
    return 1
  } finally {
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.off(signal, stop)
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await runSupervisor(JSON.parse(process.argv[2]))
  } catch (error) {
    console.error(`dsh-linux supervisor: ${error.message}`)
    process.exitCode = 1
  }
}
