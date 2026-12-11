import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostEnv, parseLaunchUrl, redact, remoteAccess, selectEngram, startHost, stopHost, userPath } from '../src/host.js'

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
    assert.throws(() => process.kill(grandchild, 0), /ESRCH/, 'the host\'s children must stop with it')
    const log = readFileSync(logFile, 'utf8')
    assert.ok(!log.includes(TOKEN.slice(20)) && !log.includes(TOKEN.slice(0, 20)), log)
    assert.match(log, /token=\[redacted\]/)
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
      assert.throws(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0), /ESRCH/)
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
