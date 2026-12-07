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

async function main() {
  // Resolve the SDK through the ACP backend that declares it, not npm hoisting.
  const backend = require.resolve('@deepseek-ai/dsh-subagent-acp/package.json')
  const sdk = createRequire(backend).resolve('@agentclientprotocol/sdk')
  const acp = await import(pathToFileURL(sdk).href)
  // Credentials stay in Cursor's own store. Only permission configuration is
  // isolated, so saved/project allowlists cannot grant work to a delegation.
  configDir = mkdtempSync(join(tmpdir(), 'dsh-cursor-config-'))
  writeFileSync(join(configDir, 'cli-config.json'), JSON.stringify({ permissions: { allow: [], deny: ['Shell(*)', 'Write(**)'] } }))
  child = spawn(cursor, ['--mode', 'ask', '--disable-project-configs', 'acp'], {
    stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CURSOR_CONFIG_DIR: configDir },
  })
  child.stderr.on('data', (chunk) => process.stderr.write(chunk))
  let upstream
  const downstream = new acp.ClientSideConnection(() => ({
    sessionUpdate: (params) => upstream.sessionUpdate(params),
    requestPermission: (params) => upstream.requestPermission(params),
    extMethod: (method, params) => upstream.extMethod(method, params),
    extNotification: (method, params) => upstream.extNotification(method, params),
  }), acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)))

  upstream = new acp.AgentSideConnection(() => ({
    initialize: (params) => downstream.initialize(params),
    authenticate: (params) => downstream.authenticate(params),
    newSession: async (params) => {
      const session = await downstream.newSession(params)
      try {
        if (!session.modes?.availableModes.some((mode) => mode.id === 'ask')) throw new Error('Ask mode unavailable')
        await downstream.setSessionMode({ sessionId: session.sessionId, modeId: 'ask' })
      } catch {
        throw new acp.RequestError(-32000, 'Cursor could not enter Ask mode')
      }
      return { ...session, modes: { ...session.modes, currentModeId: 'ask' } }
    },
    setSessionMode: (params) => {
      if (params.modeId !== 'ask') throw new acp.RequestError(-32000, 'Cursor adapter allows only Ask mode')
      return downstream.setSessionMode(params)
    },
    prompt: (params) => downstream.prompt(params),
    cancel: (params) => downstream.cancel(params),
    closeSession: (params) => downstream.closeSession(params),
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

main().catch((error) => {
  try { child?.kill('SIGTERM') } catch {}
  removeConfig()
  process.stderr.write(`cursor-ask-acp: ${String(error.message ?? error).slice(0, 200)}\n`)
  process.exit(1)
})
