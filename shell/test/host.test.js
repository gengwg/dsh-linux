import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostEnv, parseLaunchUrl, processIdentity, redact, remoteAccess, selectEngram, startHost, stopHost, userPath } from '../src/host.js'
import { assertProcessStopped } from '../../test/support/process.mjs'

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg'

test('launch line parsing and redaction', () => {
  assert.equal(parseLaunchUrl(`noise\ndsh web: http://127.0.0.1:4567/?token=${TOKEN}\n`), `http://127.0.0.1:4567/?token=${TOKEN}`)
  assert.equal(parseLaunchUrl('dsh web: http://0.0.0.0:4567/?token=x\n'), undefined, 'only loopback')
  assert.equal(parseLaunchUrl(`dsh web: http://127.0.0.1:4567/?token=${TOKEN.slice(0, 9)}`), undefined, 'not before the line is complete')
  assert.equal(redact(`GET /?token=${TOKEN} 200`), 'GET /?token=[redacted] 200')
})

test('remote access is off unless configured, and only a fixed port behind an HTTPS origin is accepted', () => {
  assert.equal(remoteAccess(undefined), undefined)
  assert.deepEqual(remoteAccess({ port: 47123, publicUrl: 'https://box.tail.ts.net' }), {
    port: 47123, host: 'box.tail.ts.net',
    args: ['--port', '47123', '--public-url', 'https://box.tail.ts.net/', '--trusted-host', 'box.tail.ts.net'],
  })
  for (const [setting, reason] of [
    [{ port: 80, publicUrl: 'https://box.tail.ts.net/' }, /port/],
    [{ port: '47123', publicUrl: 'https://box.tail.ts.net/' }, /port/],
    [{ port: 47123 }, /publicUrl/],
    [{ port: 47123, publicUrl: 'http://box.tail.ts.net/' }, /https/],
    [{ port: 47123, publicUrl: 'https://box.tail.ts.net/dsh/' }, /no path/],
    [{ port: 47123, publicUrl: 'https://me:pw@box.tail.ts.net/' }, /no path/],
    [{ port: 47123, publicUrl: 'https://box.tail.ts.net/?' }, /no path/],
    [{ port: 47123, publicUrl: 'https://box.tail.ts.net/#' }, /no path/],
  ]) assert.throws(() => remoteAccess(setting), reason, JSON.stringify(setting))
})

test('with remote access the public launch line opens the window on loopback', () => {
  const remote = remoteAccess({ port: 47123, publicUrl: 'https://box.tail.ts.net/' })
  assert.equal(parseLaunchUrl(`dsh web: https://box.tail.ts.net/?token=${TOKEN}\n`, remote), `http://127.0.0.1:47123/?token=${TOKEN}`)
  assert.equal(parseLaunchUrl(`dsh web: https://box.tail.ts.net/?token=${TOKEN}\n`), undefined, 'not without remote access')
  assert.equal(parseLaunchUrl(`dsh web: https://other.example/?token=${TOKEN}\n`, remote), undefined, 'only the configured host')
  assert.equal(parseLaunchUrl(`dsh web: http://127.0.0.1:47123/?token=${TOKEN}\n`, remote), `http://127.0.0.1:47123/?token=${TOKEN}`)
})

test('host env drops Electron variables and adds ours', () => {
  const env = hostEnv({ PATH: '/bin', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect', HOME: '/h' }, { DSH_LINUX_CREDENTIALS: 'keyring' })
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h', DSH_LINUX_CREDENTIALS: 'keyring' })
})

test('user bin folders that exist go first on PATH, once, like Ubuntu\'s login profile', () => {
  const exists = (p) => ['/h/bin', '/h/.local/bin'].includes(p)
  assert.equal(userPath('/usr/bin:/bin', '/h', exists), '/h/.local/bin:/h/bin:/usr/bin:/bin')
  assert.equal(userPath('/usr/bin', '/h', (p) => p === '/h/.local/bin'), '/h/.local/bin:/usr/bin', 'only folders that exist')
  assert.equal(userPath('/h/bin:/usr/bin:/h/.local/bin', '/h', exists), '/h/bin:/usr/bin:/h/.local/bin', 'a terminal launch already has them')
  assert.equal(userPath(undefined, '/h', exists), '/h/.local/bin:/h/bin')
})

test('Engram selection prefers the explicit override, then the user binary, then the bundle', () => {
  const exists = (p) => ['/shared', '/bundled'].includes(p)
  assert.equal(selectEngram('/explicit', '/shared', '/bundled', () => true), '/explicit')
  assert.equal(selectEngram(undefined, '/shared', '/bundled', exists), '/shared')
  assert.equal(selectEngram('/missing', undefined, '/bundled', exists), '/bundled')
  assert.equal(selectEngram(undefined, undefined, undefined, () => false), undefined)
})

test('a token split across output chunks never reaches the log; stop kills the whole group', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-'))
  let started
  try {
    // A stand-in dsh: prints the launch line in two writes, starts a grandchild, waits.
    const fake = join(dir, 'fake-dsh.mjs')
    const pidFile = join(dir, 'grandchild.pid')
    writeFileSync(fake, `
      import { spawn } from 'node:child_process'
      import { writeFileSync } from 'node:fs'
      const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      writeFileSync(${JSON.stringify(pidFile)}, String(g.pid))
      process.stdout.write('dsh web: http://127.0.0.1:4567/?token=${TOKEN.slice(0, 20)}')
      setTimeout(() => process.stdout.write('${TOKEN.slice(20)}\\n'), 200)
      setInterval(() => {}, 1000)
    `)
    const logFile = join(dir, 'state/dsh.log')
    const { url, child } = await startHost({ node: process.execPath, dshBin: fake, profile: 'x', env: process.env, cwd: dir, logFile, timeoutMs: 10_000 })
    started = child
    assert.equal(url, `http://127.0.0.1:4567/?token=${TOKEN}`)
    const grandchild = Number(readFileSync(pidFile, 'utf8'))
    await stopHost(child, 3000)
    await new Promise((r) => setTimeout(r, 300))
    await assertProcessStopped(grandchild)
    const log = readFileSync(logFile, 'utf8')
    assert.ok(!log.includes(TOKEN.slice(20)) && !log.includes(TOKEN.slice(0, 20)), log)
    assert.match(log, /token=\[redacted\]/)
  } finally {
    await stopHost(started, 1000)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the compile cache reaches dsh and is filled when the host stops', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-'))
  let started
  try {
    const fake = join(dir, 'cached.mjs')
    writeFileSync(fake, `
      process.on('SIGTERM', () => process.exit(0))
      process.stdout.write('dsh web: http://127.0.0.1:4567/?token=${TOKEN}\\n')
      setInterval(() => {}, 1000)
    `)
    const compileCache = join(dir, 'cache')
    const { child } = await startHost({ node: process.execPath, dshBin: fake, profile: 'x', env: process.env, cwd: dir, logFile: join(dir, 'state/dsh.log'), timeoutMs: 10_000, compileCache })
    started = child
    await stopHost(child, 3000)
    assert.ok(readdirSync(compileCache, { recursive: true, withFileTypes: true }).some((entry) => entry.isFile()), 'no compiled modules were saved')
  } finally {
    await stopHost(started, 1000)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('remote access passes its flags to dsh and falls back to this computer when invalid', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-'))
  const started = []
  try {
    const fake = join(dir, 'remote.mjs')
    const argvFile = join(dir, 'argv.json')
    // Announces the public address when given one, as dsh does.
    writeFileSync(fake, `
      import { writeFileSync } from 'node:fs'
      const args = process.argv.slice(2)
      writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(args))
      const i = args.indexOf('--public-url')
      process.stdout.write('dsh web: ' + (i < 0 ? 'http://127.0.0.1:4567/' : args[i + 1]) + '?token=${TOKEN}\\n')
      setInterval(() => {}, 1000)
    `)
    const logFile = join(dir, 'state/dsh.log')
    const start = (remoteAccessSetting) => startHost({ node: process.execPath, dshBin: fake, profile: 'x', env: process.env, cwd: dir, logFile, timeoutMs: 10_000, remoteAccessSetting })
    // A fixed port such as 47123 may already be held by the installed app.
    const probe = createServer()
    await new Promise((r) => probe.listen(0, '127.0.0.1', r))
    const port = probe.address().port
    await new Promise((r) => probe.close(r))
    const on = await start({ port, publicUrl: 'https://box.tail.ts.net/' })
    started.push(on.child)
    assert.equal(on.url, `http://127.0.0.1:${port}/?token=${TOKEN}`)
    assert.deepEqual(JSON.parse(readFileSync(argvFile, 'utf8')).slice(2), ['--no-open', '--port', String(port), '--public-url', 'https://box.tail.ts.net/', '--trusted-host', 'box.tail.ts.net'])
    await stopHost(on.child, 1000)
    const off = await start({ port: 47123, publicUrl: 'http://box.tail.ts.net/' })
    started.push(off.child)
    assert.equal(off.url, `http://127.0.0.1:4567/?token=${TOKEN}`)
    assert.deepEqual(JSON.parse(readFileSync(argvFile, 'utf8')).slice(2), ['--no-open', '--port', '0'])
    assert.match(readFileSync(logFile, 'utf8'), /remote access off: remoteAccess\.publicUrl must be https/)
    await stopHost(off.child, 1000)
    // A busy fixed port must not keep the app from starting.
    const holder = createServer()
    await new Promise((r) => holder.listen(0, '127.0.0.1', r))
    const busyPort = holder.address().port
    try {
      const busy = await start({ port: busyPort, publicUrl: 'https://box.tail.ts.net/' })
      started.push(busy.child)
      assert.equal(busy.url, `http://127.0.0.1:4567/?token=${TOKEN}`)
      assert.deepEqual(JSON.parse(readFileSync(argvFile, 'utf8')).slice(2), ['--no-open', '--port', '0'])
      assert.match(readFileSync(logFile, 'utf8'), new RegExp(`remote access off: port ${busyPort} is in use`))
    } finally {
      holder.close()
    }
  } finally {
    for (const child of started) await stopHost(child, 1000)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a host that exits before it is ready is reported, not awaited forever', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-'))
  try {
    const fake = join(dir, 'fail.mjs')
    writeFileSync(fake, 'console.error("boom"); process.exit(3)')
    await assert.rejects(startHost({ node: process.execPath, dshBin: fake, profile: 'x', env: process.env, cwd: dir, logFile: join(dir, 'l.log'), timeoutMs: 10_000 }), /exited before it was ready \(code 3\)/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a host that dies, before or after it is ready, takes what it started with it; the caller gets the child at once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-'))
  try {
    const grandchild = (pidFile, ready) => `
      import { spawn } from 'node:child_process'
      import { writeFileSync } from 'node:fs'
      const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      writeFileSync(${JSON.stringify(pidFile)}, String(g.pid))
      ${ready ? `process.stdout.write('dsh web: http://127.0.0.1:4567/?token=${TOKEN}\\n')` : ''}
      setTimeout(() => process.exit(3), 300)
    `
    const gone = async (pidFile) => {
      await new Promise((r) => setTimeout(r, 400))
      await assertProcessStopped(Number(readFileSync(pidFile, 'utf8')))
    }
    // Dies before the launch line: rejected, and its grandchild stopped.
    const early = join(dir, 'early.pid')
    writeFileSync(join(dir, 'early.mjs'), grandchild(early, false))
    let handed
    await assert.rejects(startHost({ node: process.execPath, dshBin: join(dir, 'early.mjs'), profile: 'x', env: process.env, cwd: dir, logFile: join(dir, 'l.log'), timeoutMs: 10_000, onChild: (c) => { handed = c } }), /exited before it was ready/)
    assert.ok(handed?.pid, 'onChild runs at spawn')
    await gone(early)
    // Dies after it was ready: stopHost on the dead child still stops the group.
    const late = join(dir, 'late.pid')
    writeFileSync(join(dir, 'late.mjs'), grandchild(late, true))
    const { child } = await startHost({ node: process.execPath, dshBin: join(dir, 'late.mjs'), profile: 'x', env: process.env, cwd: dir, logFile: join(dir, 'l.log'), timeoutMs: 10_000 })
    await new Promise((r) => child.once('exit', r))
    await stopHost(child)
    await gone(late)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const ownerPath = (stateDir) => join(stateDir, 'host/lock/owner.json')
const readOwner = (stateDir) => JSON.parse(readFileSync(ownerPath(stateDir), 'utf8'))

function lifecycleFixture(t, { stubborn = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'host-lifecycle-'))
  const fake = join(dir, 'fake-dsh.mjs')
  const marker = join(dir, 'starts.jsonl')
  const grandchildPid = join(dir, 'grandchild.pid')
  writeFileSync(fake, `
    import { appendFileSync, writeFileSync } from 'node:fs'
    import { spawn } from 'node:child_process'
    appendFileSync(${JSON.stringify(marker)}, JSON.stringify({ pid: process.pid, owner: process.env.DSH_LINUX_HOST_OWNER }) + '\\n')
    ${stubborn ? `
      const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      writeFileSync(${JSON.stringify(grandchildPid)}, String(child.pid))
    ` : ''}
    setTimeout(() => process.stdout.write('dsh web: http://127.0.0.1:4567/?token=${TOKEN}\\n'), 100)
    setInterval(() => {}, 1000)
  `)
  const stateDir = join(dir, 'state')
  const starts = []
  const options = (identity = 'same', extra = {}) => ({
    node: process.execPath, dshBin: fake, profile: 'x', env: process.env, cwd: dir,
    logFile: join(stateDir, 'dsh.log'), stateDir, identity, timeoutMs: 10_000,
    beforeStart: async () => { starts.push(identity) }, ...extra,
  })
  t.after(async () => {
    try { const record = readOwner(stateDir); await stopHost({ ...record, stateDir }, 100) } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, fake, marker, grandchildPid, stateDir, starts, options }
}

test('ensure attaches the same host, reports stale identity, and prepares only a new host', async (t) => {
  const f = lifecycleFixture(t)
  const first = await startHost(f.options())
  const second = await startHost(f.options())
  assert.equal(second.supervisor.pid, first.supervisor.pid)
  assert.equal(second.url, first.url)
  assert.equal(second.attached, true)
  assert.equal(second.stale, false)
  const stale = await startHost(f.options('changed'))
  assert.equal(stale.supervisor.pid, first.supervisor.pid)
  assert.equal(stale.stale, true)
  assert.deepEqual(f.starts, ['same'])
  await stopHost(first, 100)
})

test('a shell from another config directory cannot attach to, and so cannot stop, a running host', async (t) => {
  const f = lifecycleFixture(t)
  const first = await startHost(f.options('same', { userData: '/config/a' }))
  await assert.rejects(startHost(f.options('same', { userData: '/config/b' })), /belongs to .*\/config\/a/)
  await assert.rejects(startHost(f.options('changed', { userData: '/config/b' })), /belongs to .*\/config\/a/, 'nor replace it as stale')
  await assert.rejects(startHost(f.options('same', { userData: '/config/b', timeoutMs: 0 })), /belongs to .*\/config\/a/, 'nor at the deadline')
  assert.equal(processIdentity(first.dsh.pid).startTime, first.dsh.startTime, 'the host keeps running')
  assert.equal((await startHost(f.options('same', { userData: '/config/a' }))).attached, true, 'its own relaunch still attaches')
  await stopHost(first, 100)
})

test('a host recorded before config directories were tracked still attaches', async (t) => {
  const f = lifecycleFixture(t)
  const first = await startHost(f.options())
  assert.equal((await startHost(f.options('same', { userData: '/config/a' }))).attached, true)
  await stopHost(first, 100)
})

test('racing ensures elect one supervisor and run beforeStart only for its winner', async (t) => {
  const f = lifecycleFixture(t)
  const [first, second] = await Promise.all([startHost(f.options()), startHost(f.options())])
  assert.equal(first.supervisor.pid, second.supervisor.pid)
  assert.equal(first.url, second.url)
  assert.deepEqual(f.starts, ['same'])
  assert.equal(readFileSync(f.marker, 'utf8').trim().split('\n').length, 1)
  await stopHost(first, 100)
})

test('a live DSH whose supervisor died is returned for recovery, never duplicated', async (t) => {
  const f = lifecycleFixture(t)
  const first = await startHost(f.options())
  process.kill(first.supervisor.pid, 'SIGKILL')
  await sleep(100)
  const orphan = await startHost(f.options())
  assert.equal(orphan.orphaned, true)
  assert.equal(orphan.dsh.pid, first.dsh.pid)
  assert.equal(orphan.dsh.startTime, first.dsh.startTime)
  assert.equal(readFileSync(f.marker, 'utf8').trim().split('\n').length, 1)
  await stopHost(orphan, 100)
})

test('surviving owned grandchildren block reuse and receive bounded SIGKILL cleanup', async (t) => {
  const f = lifecycleFixture(t, { stubborn: true })
  const first = await startHost(f.options())
  const grandchild = Number(readFileSync(f.grandchildPid, 'utf8'))
  process.kill(first.supervisor.pid, 'SIGKILL')
  process.kill(first.dsh.pid, 'SIGKILL')
  await sleep(100)
  const orphan = await startHost(f.options())
  assert.equal(orphan.orphaned, true)
  assert.equal(readFileSync(f.marker, 'utf8').trim().split('\n').length, 1)
  assert.equal(await stopHost(orphan, 100), true)
  await assertProcessStopped(grandchild)
})

test('a reused PID with the wrong start time is not attached or signalled', async (t) => {
  const f = lifecycleFixture(t)
  mkdirSync(join(f.stateDir, 'host/lock'), { recursive: true, mode: 0o700 })
  writeFileSync(ownerPath(f.stateDir), JSON.stringify({
    version: 1, status: 'starting', nonce: 'old-owner', supervisor: { ...processIdentity(process.pid), startTime: '1' },
    dsh: null, url: null, identity: 'same',
  }))
  const started = await startHost(f.options())
  assert.notEqual(started.nonce, 'old-owner')
  assert.equal(started.supervisor.pid === process.pid && started.supervisor.startTime === '1', false)
  assert.deepEqual(f.starts, ['same'])
  await stopHost(started, 100)
})

test('malformed state under a lock fails closed without preparing another host', async (t) => {
  const f = lifecycleFixture(t)
  mkdirSync(join(f.stateDir, 'host/lock'), { recursive: true, mode: 0o700 })
  writeFileSync(ownerPath(f.stateDir), '{not json')
  await assert.rejects(startHost(f.options()), /host state|owner/)
  assert.deepEqual(f.starts, [])
  assert.equal(existsSync(f.marker), false)
})

test('supervisor argv carries no environment secrets but DSH receives them through the environment', async (t) => {
  const f = lifecycleFixture(t)
  const secret = 'argv-must-not-contain-this-secret'
  const started = await startHost(f.options('same', { env: { ...process.env, DSH_LINUX_TEST_SECRET: secret } }))
  const cmdline = readFileSync(`/proc/${started.supervisor.pid}/cmdline`, 'utf8')
  assert.ok(!cmdline.includes(secret) && !cmdline.includes('DSH_LINUX_TEST_SECRET'), cmdline)
  assert.ok(readFileSync(`/proc/${started.dsh.pid}/environ`, 'utf8').split('\0').includes(`DSH_LINUX_TEST_SECRET=${secret}`))
  await stopHost(started, 100)
})

test('the start authorization is never visible before its contents', async (t) => {
  const f = lifecycleFixture(t)
  const seenPath = join(f.dir, 'seen.json')
  // A stand-in supervisor that reads each authorization the moment it appears,
  // then removes it so the starting shell writes another.
  const supervisor = join(f.dir, 'eager-supervisor.mjs')
  writeFileSync(supervisor, `
    import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
    import { processIdentity } from ${JSON.stringify(new URL('../src/host-process.js', import.meta.url).href)}
    const lock = JSON.parse(process.argv[2]).stateDir + '/host/lock'
    mkdirSync(lock, { recursive: true, mode: 0o700 })
    writeFileSync(lock + '/owner.json.tmp', JSON.stringify({ version: 1, status: 'starting', nonce: 'eager', supervisor: processIdentity(process.pid), dsh: null, url: null, identity: 'same' }))
    renameSync(lock + '/owner.json.tmp', lock + '/owner.json')
    const seen = []
    for (const end = Date.now() + 1000; Date.now() < end;) {
      try { seen.push(readFileSync(lock + '/start', 'utf8')) } catch { continue }
      rmSync(lock + '/start')
    }
    writeFileSync(${JSON.stringify(seenPath)}, JSON.stringify(seen))
    process.exit(1)
  `)
  await assert.rejects(startHost(f.options('same', { supervisor })), /exited before it was ready/)
  const seen = JSON.parse(readFileSync(seenPath, 'utf8'))
  assert.ok(seen.length > 1, 'the shell never authorized the supervisor')
  assert.deepEqual([...new Set(seen)], ['eager'])
})

test('an authorization already in place is not overwritten', async (t) => {
  const f = lifecycleFixture(t)
  const beforeStart = () => writeFileSync(join(f.stateDir, 'host/lock/start'), 'another-host')
  await assert.rejects(startHost(f.options('same', { beforeStart })))
  assert.equal(existsSync(f.marker), false)
})
