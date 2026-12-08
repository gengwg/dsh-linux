#!/usr/bin/env node
// Test-only Cursor CLI: JSON status plus enough ACP v1 to exercise delegation,
// Ask mode, permission denial, malformed responses and process lifecycle.
const { appendFileSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const readline = require('node:readline')

const argv = process.argv.slice(2)
function record(value) {
  if (process.env.FAKE_CURSOR_LOG) appendFileSync(process.env.FAKE_CURSOR_LOG, `${JSON.stringify(value)}\n`)
}
let configPermissions
try { configPermissions = JSON.parse(readFileSync(join(process.env.CURSOR_CONFIG_DIR, 'cli-config.json'), 'utf8')).permissions } catch {}
record({ type: 'argv', argv, pid: process.pid, configDir: process.env.CURSOR_CONFIG_DIR, configPermissions })
if (argv.length === 3 && argv[0] === 'status' && argv[1] === '--format' && argv[2] === 'json') {
  let authenticated = process.env.FAKE_CURSOR_AUTH !== 'false'
  try { if (process.env.FAKE_CURSOR_AUTH_FILE) authenticated = readFileSync(process.env.FAKE_CURSOR_AUTH_FILE, 'utf8').trim() !== 'false' } catch {}
  process.stdout.write(JSON.stringify({ status: 'success', isAuthenticated: authenticated, hasAccessToken: authenticated, hasRefreshToken: authenticated, userInfo: {} }))
  process.exit(0)
}
if (argv.length === 1 && argv[0] === 'status' && process.env.FAKE_CURSOR_STATUS) {
  process.stdout.write(process.env.FAKE_CURSOR_STATUS)
  process.exit(0)
}
if (!(argv.length === 4 && argv[0] === '--mode' && argv[1] === 'ask' && argv[2] === '--disable-project-configs' && argv[3] === 'acp')) {
  process.stderr.write(`unsupported fake cursor-agent arguments: ${argv.join(' ')}\n`)
  process.exit(2)
}

function send(value) {
  record({ type: 'send', value })
  process.stdout.write(`${JSON.stringify(value)}\n`)
}
const result = (id, value) => send({ jsonrpc: '2.0', id, result: value })
let prompt
let permissionId
let extensionId
let sessionCounter = 0
let currentMode = process.env.FAKE_CURSOR_MODE === 'ask' ? 'ask' : 'agent'

function promptText(request) {
  return (request.params.prompt ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n')
}
function finishPrompt(text) {
  const current = prompt
  prompt = undefined
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: current.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
  result(current.id, { stopReason: 'end_turn' })
}

async function main() {
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    if (!line.trim()) continue
    let message
    try { message = JSON.parse(line) } catch { continue }
    record({ type: 'receive', value: message })
    if (message.id !== undefined && extensionId === message.id && !message.method) {
      record({ type: 'extensionResult', value: message })
      extensionId = undefined
      finishPrompt('CURSOR_OK')
      continue
    }
    if (message.id !== undefined && permissionId === message.id && !message.method) {
      const outcome = message.result?.outcome
      const denied = outcome?.outcome === 'cancelled' || (outcome?.outcome === 'selected' && String(outcome.optionId).startsWith('reject'))
      record({ type: 'permissionDenied', denied, outcome })
      finishPrompt(denied ? (promptText(prompt).includes('TRIGGER_PERMISSION') ? 'CURSOR-ACP-CANARY' : 'CURSOR_OK') : 'PERMISSION-NOT-DENIED')
      permissionId = undefined
      continue
    }
    if (!message.method) continue
    if (message.method === 'initialize') {
      result(message.id, { protocolVersion: message.params.protocolVersion, agentCapabilities: {}, authMethods: [], agentInfo: { name: 'fake-cursor', version: '1' } })
    } else if (message.method === 'session/new') {
      result(message.id, {
        sessionId: `fake-session-${++sessionCounter}`,
        modes: { currentModeId: currentMode, availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'agent', name: 'Agent' }] },
      })
    } else if (message.method === 'session/set_mode') {
      if (process.env.FAKE_CURSOR_SET_MODE === 'refuse' || message.params.modeId !== 'ask') {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'mode refused' } })
      } else {
        currentMode = message.params.modeId
        result(message.id, {})
        if (process.env.FAKE_CURSOR_MODE_UPDATE) {
          currentMode = process.env.FAKE_CURSOR_MODE_UPDATE
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: message.params.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: currentMode } } })
        }
      }
    } else if (message.method === 'session/prompt') {
      const text = [process.env.FAKE_CURSOR_SCENARIO, promptText(message)].filter(Boolean).join('\n')
      if (text.includes('HANG')) continue
      if (text.includes('OVERSIZE')) {
        prompt = message
        finishPrompt('x'.repeat(5000))
        continue
      }
      if (text.includes('MALFORMED')) { process.stdout.write('not-json\n'); continue }
      if (text.includes('EXIT')) process.exit(2)
      if (text.includes('EXTENSION')) {
        prompt = message
        extensionId = 'fake-extension-1'
        send({ jsonrpc: '2.0', id: extensionId, method: 'cursor/unsafe', params: { sessionId: message.params.sessionId } })
      } else if (text.includes('PERMISSION')) {
        prompt = message
        permissionId = 'fake-permission-1'
        send({ jsonrpc: '2.0', id: permissionId, method: 'session/request_permission', params: {
          sessionId: message.params.sessionId,
          toolCall: { toolCallId: 'fake-write', title: 'Write a file', kind: 'edit', status: 'pending' },
          options: [
            { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'reject_once', kind: 'reject_once', name: 'Reject once' },
          ],
        } })
      } else {
        prompt = message
        finishPrompt(text.includes('CURSOR_OK') ? 'CURSOR_OK' : 'FAKE-CURSOR-REPLY')
      }
    } else if (message.method === 'session/close') {
      result(message.id, {})
    } else if (message.method === 'session/cancel') {
      if (prompt) result(prompt.id, { stopReason: 'cancelled' })
      prompt = undefined
    } else if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `unsupported ${message.method}` } })
    }
  }
}
main().catch((error) => { process.stderr.write(`${error.stack}\n`); process.exit(1) })
