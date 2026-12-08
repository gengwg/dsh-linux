import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../..')
const runtime = join(root, 'runtime')
const require = createRequire(join(runtime, 'package.json'))
const acp = await import(pathToFileURL(require.resolve('@agentclientprotocol/sdk')).href)
const cursor = join(root, 'test/support/fake-cursor-agent.cjs')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('mutating permission requests are cancelled inside the adapter', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cursor-permission-test-'))
  const log = join(home, 'cursor.jsonl')
  const adapter = process.env.CURSOR_ADAPTER_UNDER_TEST ?? require.resolve('dsh-linux-plugins/cursor-ask-acp')
  const child = spawn(process.execPath, [adapter, cursor], {
    env: { ...process.env, FAKE_CURSOR_LOG: log, FAKE_CURSOR_SCENARIO: 'PERMISSION' }, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
  })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  let forwarded = 0
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
  try {
    const connection = new acp.ClientSideConnection(() => ({
      requestPermission: async () => {
        forwarded++
        return { outcome: { outcome: 'selected', optionId: 'allow_once' } }
      },
      sessionUpdate: async () => {},
    }), acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)))
    await connection.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'dsh-linux-test', version: '1' } })
    const session = await connection.newSession({ cwd: home, mcpServers: [] })
    const response = await connection.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'PERMISSION' }] })
    assert.equal(response.stopReason, 'end_turn')
    assert.equal(forwarded, 0, 'a mutating permission request reached the parent client')
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
    assert.equal(calls.find((entry) => entry.type === 'permissionDenied')?.denied, true)
    const modeCalls = calls.filter((entry) => entry.type === 'receive' && entry.value.method === 'session/set_mode')
    assert.equal(modeCalls.length, 2, 'Ask must be reasserted immediately before the prompt')
    assert.equal(modeCalls[1].value.params.modeId, 'ask')
  } catch (error) {
    throw new Error(`${error.message}\nadapter: ${stderr}\nlog: ${existsSync(log) ? readFileSync(log, 'utf8').slice(-2000) : 'none'}`)
  } finally {
    try { child.stdin.end() } catch {}
    if (child.exitCode === null && child.signalCode === null) {
      if (!await Promise.race([exited, wait(500).then(() => false)])) {
        try { process.kill(-child.pid, 'SIGKILL') } catch {}
      }
    }
    await exited
    rmSync(home, { recursive: true, force: true })
  }
})

test('custom Cursor extensions never reach the parent client', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cursor-extension-test-'))
  const log = join(home, 'cursor.jsonl')
  const adapter = process.env.CURSOR_ADAPTER_UNDER_TEST ?? require.resolve('dsh-linux-plugins/cursor-ask-acp')
  const child = spawn(process.execPath, [adapter, cursor], {
    env: { ...process.env, FAKE_CURSOR_LOG: log, FAKE_CURSOR_SCENARIO: 'EXTENSION' }, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
  })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  let reached = 0
  try {
    const connection = new acp.ClientSideConnection(() => ({
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      sessionUpdate: async () => {},
      extMethod: async () => { reached++; return { forwarded: true } },
      extNotification: async () => { reached++ },
    }), acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)))
    await connection.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'dsh-linux-test', version: '1' } })
    const session = await connection.newSession({ cwd: home, mcpServers: [] })
    const response = await connection.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'EXTENSION' }] })
    assert.equal(response.stopReason, 'end_turn')
    assert.equal(reached, 0, 'a custom extension reached the parent client')
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
    const result = calls.find((entry) => entry.type === 'extensionResult')
    assert.ok(result.value.error, 'the fake Cursor did not receive an extension refusal')
  } catch (error) {
    const detail = existsSync(log) ? readFileSync(log, 'utf8').slice(-2000) : 'no fake Cursor log'
    throw new Error(`${error.message}\nreached=${reached}\n${detail}`)
  } finally {
    try { child.stdin.end() } catch {}
    if (child.exitCode === null && child.signalCode === null) {
      if (!await Promise.race([exited, wait(500).then(() => false)])) {
        try { process.kill(-child.pid, 'SIGKILL') } catch {}
      }
    }
    await exited
    rmSync(home, { recursive: true, force: true })
  }
})
