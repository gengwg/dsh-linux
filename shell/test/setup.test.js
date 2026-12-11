import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { applySetup, checkConnectorToken } from '../src/setup.js'

const runtimeDir = resolve(import.meta.dirname, '../../runtime')
const TOKEN = 'glpat-test0123456789abcdef'

// Stands in for a forge's MCP endpoint; `reply` gets the Authorization header.
async function mcpServer(reply) {
  const seen = []
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization)
    req.resume()
    req.on('end', () => {
      const { status, headers = {}, body = '' } = reply(req.headers.authorization)
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(body)
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}/api/v4/mcp`, seen, close: () => new Promise((r) => server.close(r)) }
}

// GitLab's answer to a classic personal access token, as gitlab.com sends it.
const insufficientScope = () => ({
  status: 403,
  headers: { 'www-authenticate': 'Bearer realm="GitLab", error="insufficient_scope", error_description="The request requires higher privileges than provided by the access token.", scope="mcp"' },
  body: '{"error":"insufficient_scope","error_description":"The request requires higher privileges than provided by the access token.","scope":"mcp"}',
})

async function saveGitlab(url) {
  const home = mkdtempSync(join(tmpdir(), 'setup-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  const dshHome = join(home, '.dsh')
  const run = () => applySetup({ kind: 'skip', gitlabToken: TOKEN }, {
    runtimeDir, env, useKeyring: false, dshHome,
    checkToken: (probe) => checkConnectorToken({ ...probe, url }),
  })
  const stored = () => existsSync(join(dshHome, '.credentials.yaml')) && readFileSync(join(dshHome, '.credentials.yaml'), 'utf8').includes(TOKEN)
  const settings = () => { try { return JSON.parse(readFileSync(join(home, '.config/dsh-linux/settings.json'), 'utf8')) } catch { return {} } }
  return { run, stored, settings, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

test('a GitLab token its MCP server refuses for scope is not saved, and the error says which token works', async () => {
  const mcp = await mcpServer(insufficientScope)
  const s = await saveGitlab(mcp.url)
  try {
    await assert.rejects(s.run(), /fine-grained/)
    assert.deepEqual(mcp.seen, [`Bearer ${TOKEN}`])
    assert.equal(s.stored(), false, 'a refused token must not be stored')
    assert.ok(!(s.settings().connectors ?? []).includes('gitlab'), 'a refused connector must not be turned on')
  } finally { s.cleanup(); await mcp.close() }
})

test('a token the server does not accept at all is refused with a plain message', async () => {
  const mcp = await mcpServer(() => ({ status: 401, body: '{"message":"401 Unauthorized"}' }))
  const s = await saveGitlab(mcp.url)
  try {
    await assert.rejects(s.run(), /GitLab rejected this token/)
    assert.equal(s.stored(), false)
  } finally { s.cleanup(); await mcp.close() }
})

test('a token the MCP server accepts is saved and turns the connector on', async () => {
  const mcp = await mcpServer(() => ({ status: 200, body: '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"t","version":"0"}}}' }))
  const s = await saveGitlab(mcp.url)
  try {
    await s.run()
    assert.equal(s.stored(), true)
    assert.deepEqual(s.settings().connectors, ['gitlab'])
  } finally { s.cleanup(); await mcp.close() }
})

test('offline, the token is saved anyway: only a definite refusal blocks it', async () => {
  const mcp = await mcpServer(() => ({ status: 200 }))
  await mcp.close()
  const s = await saveGitlab(mcp.url)
  try {
    await s.run()
    assert.equal(s.stored(), true)
  } finally { s.cleanup() }
})

// Saves provider keys in a throwaway home; returns the settings each save leaves.
function keyHome() {
  const home = mkdtempSync(join(tmpdir(), 'setup-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  const save = async (choice) => {
    await applySetup(choice, { runtimeDir, env, useKeyring: false, dshHome: join(home, '.dsh') })
    return JSON.parse(readFileSync(join(home, '.config/dsh-linux/settings.json'), 'utf8'))
  }
  return { save, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

test('the first key sets the default model; a second provider\'s key keeps it', async () => {
  const h = keyHome()
  try {
    const first = await h.save({ kind: 'key', key: 'sk-or-v1-first0123456789' })
    assert.deepEqual(first.defaultModel, { provider: 'openrouter', model: '~deepseek/deepseek-flash-latest' })
    // A DeepSeek key added for web search must not move every new session to DeepSeek.
    const second = await h.save({ kind: 'key', key: 'sk-deepseek0123456789' })
    assert.deepEqual(second.defaultModel, first.defaultModel)
    const local = await h.save({ kind: 'ollama', model: 'llama3.2' })
    assert.deepEqual(local.defaultModel, first.defaultModel)
    assert.deepEqual(local.providers.sort(), ['ollama', 'openrouter'])
  } finally { h.cleanup() }
})

test('picking another local model moves an Ollama default to it', async () => {
  const h = keyHome()
  try {
    assert.deepEqual((await h.save({ kind: 'ollama', model: 'llama3.2' })).defaultModel, { provider: 'ollama', model: 'llama3.2' })
    // The Ollama route only serves the chosen model, so the old default would stop working.
    assert.deepEqual((await h.save({ kind: 'ollama', model: 'qwen3' })).defaultModel, { provider: 'ollama', model: 'qwen3' })
  } finally { h.cleanup() }
})
