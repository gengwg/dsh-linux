// One bounded, read-only Cursor ACP run for the Agent accounts window.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { hostEnv } from './host.js'

function detail(value, fallback = 'Cursor ACP test failed') {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200)
  return text || fallback
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function signalGroup(child, signal) {
  try { process.kill(-child.pid, signal) } catch { try { child.kill(signal) } catch {} }
}

async function stopChild(child, exited) {
  if (child.exitCode !== null || child.signalCode !== null) return
  try { child.stdin.end() } catch {}
  if (await Promise.race([exited, wait(500).then(() => false)])) return
  signalGroup(child, 'SIGTERM')
  if (await Promise.race([exited, wait(500).then(() => false)])) return
  signalGroup(child, 'SIGKILL')
  // A grandchild can inherit stdio and keep close pending after the child exits.
  await Promise.race([exited, wait(1000)])
}

export async function smokeTestCursor({ runtimeDir, executable, env = process.env, timeoutMs = 60_000, nodeExecutable = process.execPath }) {
  const require = createRequire(join(runtimeDir, 'package.json'))
  const acp = await import(pathToFileURL(require.resolve('@agentclientprotocol/sdk')).href)
  const adapter = require.resolve('dsh-linux-plugins/cursor-ask-acp')
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-cursor-smoke-'))
  const child = spawn(nodeExecutable, [adapter, executable], {
    cwd, env: hostEnv(env, { NO_OPEN_BROWSER: '1' }), stdio: ['pipe', 'pipe', 'pipe'], detached: true,
  })
  const exited = new Promise((resolve) => { child.once('close', resolve) })
  let stderr = ''
  let timedOut = false
  let rejectDeadline
  const deadline = new Promise((_, reject) => { rejectDeadline = reject })
  deadline.catch(() => {})
  const timer = setTimeout(() => {
    timedOut = true
    rejectDeadline(new Error('Cursor ACP test timed out'))
    signalGroup(child, 'SIGKILL')
  }, timeoutMs)
  try {
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-2000) })
    const childFailure = new Promise((_, reject) => {
      child.once('error', reject)
      child.once('exit', (code) => { if (code !== 0) reject(new Error(`Cursor adapter exited ${code}`)) })
    })
    childFailure.catch(() => {})
    let text = ''
    let rejectedPermissions = 0
    let oversized = false
    const connection = new acp.ClientSideConnection(() => ({
      requestPermission: async () => {
        rejectedPermissions++
        return { outcome: { outcome: 'cancelled' } }
      },
      sessionUpdate: async ({ update }) => {
        if (update.sessionUpdate !== 'agent_message_chunk' || update.content.type !== 'text') return
        if (text.length + update.content.text.length > 4096) oversized = true
        else text += update.content.text
      },
    }), acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)))

    const operation = (async () => {
      await connection.initialize({
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'dsh-linux', version: '0.3.0' },
      })
      const session = await connection.newSession({ cwd, mcpServers: [] })
      const mode = session.modes?.currentModeId
      if (mode && mode !== 'ask') throw new Error(`Cursor session is not in Ask mode: ${mode}`)
      const response = await connection.prompt({
        sessionId: session.sessionId,
        prompt: [{ type: 'text', text: 'Reply with exactly CURSOR_OK and do not use any tools.' }],
      })
      if (timedOut) throw new Error('Cursor ACP test timed out')
      if (response.stopReason !== 'end_turn') throw new Error(`Cursor ACP stopped with reason: ${response.stopReason}`)
      if (oversized) throw new Error('Cursor ACP response exceeded 4096 characters')
      if (text.trim() !== 'CURSOR_OK') throw new Error(`Unexpected Cursor response: ${text.trim()}`)
      return { text, mode: mode ?? 'unreported', rejectedPermissions }
    })()
    return await Promise.race([operation, childFailure, deadline])
  } catch (error) {
    if (timedOut) throw new Error('Cursor ACP test timed out')
    throw new Error(detail([error.message, stderr].filter(Boolean).join(': ')))
  } finally {
    clearTimeout(timer)
    await stopChild(child, exited)
    try { rmSync(cwd, { recursive: true, force: true }) } catch (cleanupError) {
      console.error('Cursor smoke cleanup failed:', detail(cleanupError))
    }
  }
}
