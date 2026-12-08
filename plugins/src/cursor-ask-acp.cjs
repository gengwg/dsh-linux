#!/usr/bin/env node
// Cursor's ACP server starts new sessions in Agent mode even when the CLI gets
// --mode ask. This narrow adapter sets Ask explicitly before returning a new
// session to DSH, then forwards prompts, updates and permission decisions.
const { spawn } = require('node:child_process')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { Readable, Writable } = require('node:stream')
const { pathToFileURL } = require('node:url')

const cursor = process.argv[2]
if (!cursor) {
  process.stderr.write('cursor-ask-acp: missing cursor-agent path\n')
  process.exit(2)
}

let configDir
let child
const verifiedAsk = new Set()
const DENY = ['Shell(*)', 'Write(**)']

async function main() {
  // Resolve the SDK through the ACP backend that declares it, not npm hoisting.
  const backend = require.resolve('@deepseek-ai/dsh-subagent-acp/package.json')
  const sdk = createRequire(backend).resolve('@agentclientprotocol/sdk')
  const acp = await import(pathToFileURL(sdk).href)
  // Credentials stay in Cursor's own store. Only permission configuration is
  // isolated, so saved/project allowlists cannot grant work to a delegation.
  // Cursor owns this config schema; Ask mode and unconditional ACP cancellation
  // below remain the enforcement boundaries if a CLI version ignores it.
  configDir = mkdtempSync(join(tmpdir(), 'dsh-cursor-config-'))
  writeFileSync(join(configDir, 'cli-config.json'), JSON.stringify({ permissions: { allow: [], deny: DENY } }))
  child = spawn(cursor, ['--mode', 'ask', '--disable-project-configs', 'acp'], {
    stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CURSOR_CONFIG_DIR: configDir },
  })
  child.stderr.on('data', (chunk) => process.stderr.write(chunk))
  let upstream
  const downstream = new acp.ClientSideConnection(() => ({
    sessionUpdate: (params) => {
      if (params.update.sessionUpdate === 'current_mode_update' && params.update.currentModeId !== 'ask') verifiedAsk.delete(params.sessionId)
      return upstream.sessionUpdate(params)
    },
    // This adapter is read-only even if the parent client would approve a
    // request or Cursor's Ask-mode enforcement regresses.
    requestPermission: (params) => {
      process.stderr.write(`cursor-ask-acp: denied permission request for ${String(params.toolCall?.kind ?? 'unknown').slice(0, 40)}\n`)
      return { outcome: { outcome: 'cancelled' } }
    },
    extMethod: (method) => { throw new acp.RequestError(-32601, `Cursor extension method not allowed: ${method}`) },
    // Notifications have no response; never forward a custom side channel.
    extNotification: (method) => {
      process.stderr.write(`cursor-ask-acp: dropped extension notification ${String(method).slice(0, 100)}\n`)
    },
  }), acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)))

  upstream = new acp.AgentSideConnection(() => ({
    initialize: (params) => downstream.initialize(params),
    authenticate: (params) => downstream.authenticate(params),
    newSession: async (params) => {
      const session = await downstream.newSession(params)
      try {
        if (!session.modes?.availableModes.some((mode) => mode.id === 'ask')) throw new Error('Ask mode unavailable')
        await downstream.setSessionMode({ sessionId: session.sessionId, modeId: 'ask' })
      } catch (error) {
        try { await downstream.closeSession({ sessionId: session.sessionId }) } catch (closeError) {
          process.stderr.write(`cursor-ask-acp: session cleanup failed: ${String(closeError.message ?? closeError).slice(0, 100)}\n`)
        }
        process.stderr.write(`cursor-ask-acp: Ask setup failed: ${String(error.message ?? error).slice(0, 100)}\n`)
        throw new acp.RequestError(-32000, 'Cursor could not enter Ask mode')
      }
      verifiedAsk.add(session.sessionId)
      return { ...session, modes: { ...session.modes, currentModeId: 'ask' } }
    },
    setSessionMode: async (params) => {
      if (params.modeId !== 'ask') throw new acp.RequestError(-32000, 'Cursor adapter allows only Ask mode')
      const result = await downstream.setSessionMode(params)
      verifiedAsk.add(params.sessionId)
      return result
    },
    prompt: async (params) => {
      if (!verifiedAsk.has(params.sessionId)) throw new acp.RequestError(-32000, 'Cursor session is not verified Ask')
      // Reassert Ask for every prompt; a missed mode notification must not
      // leave a previously verified session free to request write access.
      await downstream.setSessionMode({ sessionId: params.sessionId, modeId: 'ask' })
      return downstream.prompt(params)
    },
    cancel: (params) => downstream.cancel(params),
    closeSession: (params) => {
      verifiedAsk.delete(params.sessionId)
      return downstream.closeSession(params)
    },
  }), acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))

  let closing = false
  const close = () => {
    if (closing) return
    closing = true
    try { child.stdin.end() } catch {}
    setTimeout(() => child.kill('SIGTERM'), 1000)
  }
  process.stdin.on('end', close)
  process.on('SIGTERM', close)
  process.on('SIGINT', close)
  child.on('error', (error) => { process.stderr.write(`${error.message}\n`); process.exit(1) })
  child.on('exit', (code) => { removeConfig(); process.exit(code ?? 1) })
}

function removeConfig() {
  if (!configDir) return
  rmSync(configDir, { recursive: true, force: true })
  configDir = undefined
}
process.on('exit', removeConfig)

main().catch((error) => {
  try { child?.kill('SIGTERM') } catch {}
  removeConfig()
  process.stderr.write(`cursor-ask-acp: ${String(error.message ?? error).slice(0, 200)}\n`)
  process.exit(1)
})
