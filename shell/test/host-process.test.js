import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const SUPERVISOR = resolve(import.meta.dirname, '../src/host-process.js')
const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const statePath = (stateDir) => join(stateDir, 'host/lock/owner.json')
const readState = (stateDir) => JSON.parse(readFileSync(statePath(stateDir), 'utf8'))

async function waitFor(check, what, timeoutMs = 5000) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(10)) {
    try { const value = await check(); if (value) return value } catch {}
  }
  throw new Error(`timed out waiting for ${what}`)
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'host-process-'))
  const fake = join(dir, 'fake-dsh.mjs')
  const marker = join(dir, 'started')
  const execArgv = join(dir, 'exec-argv.json')
  writeFileSync(fake, `
    import { appendFileSync } from 'node:fs'
    appendFileSync(${JSON.stringify(marker)}, (process.env.DSH_LINUX_HOST_OWNER || 'missing') + '\\n')
    appendFileSync(${JSON.stringify(execArgv)}, JSON.stringify(process.execArgv))
    setTimeout(() => {
      process.stdout.write('dsh web: http://127.0.0.1:4567/?token=${TOKEN.slice(0, 20)}')
      setTimeout(() => process.stdout.write('${TOKEN.slice(20)}\\n'), 20)
    }, 200)
    setInterval(() => {}, 1000)
  `)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, fake, marker, execArgv }
}

function start(t, f, stateDir = join(f.dir, 'state'), extra = {}) {
  assert.ok(existsSync(SUPERVISOR), 'standalone supervisor entry exists')
  const child = spawn(process.execPath, [SUPERVISOR, JSON.stringify({
    node: process.execPath, dshBin: f.fake, profile: 'test', env: {}, cwd: f.dir,
    stateDir, logFile: join(stateDir, 'dsh.log'), identity: 'app+dsh+settings', ...extra,
  })], { detached: true, stdio: 'ignore' })
  let exited
  const done = new Promise((resolve) => { exited = resolve })
  child.once('exit', (code, signal) => exited({ code, signal }))
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, 'SIGTERM') } catch {}
      await Promise.race([done, sleep(1500)])
      if (child.exitCode === null && child.signalCode === null) try { process.kill(-child.pid, 'SIGKILL') } catch {}
    }
  })
  return { child, done }
}

test('supervisor publishes starting before DSH and ready with private redacted connection state', async (t) => {
  const f = fixture(t)
  const stateDir = join(f.dir, 'state')
  mkdirSync(join(stateDir, 'host'), { recursive: true, mode: 0o755 })
  const host = start(t, f, stateDir)
  await waitFor(() => existsSync(f.marker) && readState(stateDir).dsh?.pid > 0, 'DSH spawn and recorded PID')
  const starting = readState(stateDir)
  assert.equal(starting.status, 'starting')
  assert.equal(starting.version, 1)
  assert.equal(starting.identity, 'app+dsh+settings')
  assert.ok(starting.nonce.length >= 32)
  assert.equal(starting.supervisor.pid, host.child.pid)
  assert.ok(starting.supervisor.startTime)
  assert.ok(starting.dsh.pid > 0)
  assert.ok(starting.dsh.startTime)
  const ready = await waitFor(() => readState(stateDir).status === 'ready' && readState(stateDir), 'ready state')
  assert.equal(ready.url, `http://127.0.0.1:4567/?token=${TOKEN}`)
  assert.equal(readFileSync(f.marker, 'utf8').trim(), ready.nonce)
  assert.equal(statSync(join(stateDir, 'host')).mode & 0o777, 0o700)
  assert.equal(statSync(statePath(stateDir)).mode & 0o777, 0o600)
  // The log is a stream, so its line can land after the ready state.
  const log = await waitFor(() => { const text = readFileSync(join(stateDir, 'dsh.log'), 'utf8'); return text.includes('dsh web:') && text }, 'the logged launch line')
  assert.ok(!log.includes(TOKEN.slice(0, 20)) && !log.includes(TOKEN.slice(20)), log)
  assert.match(log, /token=\[redacted\]/)
  try { process.kill(-host.child.pid, 'SIGTERM') } catch {}
  assert.equal((await host.done).signal, null)
  await waitFor(() => !existsSync(join(stateDir, 'host/lock')), 'owned lock cleanup')
})

test('supervisor starts DSH with system CA support', async (t) => {
  const f = fixture(t)
  const host = start(t, f)
  const execArgv = await waitFor(() => JSON.parse(readFileSync(f.execArgv, 'utf8')), 'DSH exec argv')
  assert.ok(execArgv.includes('--use-system-ca'))
  try { process.kill(-host.child.pid, 'SIGTERM') } catch {}
  await host.done
})

test('supervisor gives DSH a compile cache without passing it to the commands DSH runs', async (t) => {
  const f = fixture(t)
  const compileCache = join(f.dir, 'compile cache')
  const seen = join(f.dir, 'seen.json')
  appendFileSync(f.fake, `
    import { writeFileSync } from 'node:fs'
    import { getCompileCacheDir } from 'node:module'
    writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ dir: getCompileCacheDir() ?? null, env: process.env.NODE_COMPILE_CACHE ?? null }))
  `)
  const host = start(t, f, undefined, { compileCache })
  const { dir, env } = await waitFor(() => JSON.parse(readFileSync(seen, 'utf8')), 'DSH compile cache')
  assert.ok(dir?.startsWith(compileCache), String(dir))
  assert.equal(env, null)
  try { process.kill(-host.child.pid, 'SIGTERM') } catch {}
  await host.done
})

test('a second supervisor cannot claim a live lifetime lock or start another DSH', async (t) => {
  const f = fixture(t)
  const first = start(t, f)
  await waitFor(() => readState(f.dir + '/state').status === 'ready', 'first ready')
  const second = start(t, f)
  assert.deepEqual(await second.done, { code: 75, signal: null })
  assert.equal(readFileSync(f.marker, 'utf8').trim().split('\n').length, 1)
  try { process.kill(-first.child.pid, 'SIGTERM') } catch {}
  await first.done
})

test('an unauthorized supervisor times out, retires its lock and never starts DSH', async (t) => {
  const f = fixture(t)
  const stateDir = join(f.dir, 'state')
  const host = start(t, f, stateDir, { gate: true, gateTimeoutMs: 50 })
  const result = await Promise.race([host.done, sleep(1000).then(() => 'still waiting')])
  assert.notEqual(result, 'still waiting', 'the gate must not wait forever')
  assert.equal(result.code, 1)
  assert.equal(existsSync(join(stateDir, 'host/lock')), false)
  assert.equal(existsSync(f.marker), false)
  assert.match(readFileSync(join(stateDir, 'dsh.log'), 'utf8'), /start authorization.*50ms/)
})

test('a symlinked host-state directory is refused without launching DSH', async (t) => {
  const f = fixture(t)
  const stateDir = join(f.dir, 'state')
  const target = join(f.dir, 'elsewhere')
  mkdirSync(target)
  mkdirSync(stateDir)
  symlinkSync(target, join(stateDir, 'host'), 'dir')
  const host = start(t, f, stateDir)
  assert.equal((await host.done).code, 1)
  assert.equal(existsSync(f.marker), false)
})
