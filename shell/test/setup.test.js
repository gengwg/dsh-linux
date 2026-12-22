import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as setup from '../src/setup.js'

const { applySetup, checkConnectorToken, glabMcpAvailable, setupState } = setup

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
    assert.equal(s.settings().gitlabTransport, 'remote')
  } finally { s.cleanup(); await mcp.close() }
})

test('glab transport uses the host login without validating or saving a second token', async () => {
  const home = mkdtempSync(join(tmpdir(), 'setup-glab-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  const dshHome = join(home, '.dsh')
  let tokenChecks = 0
  try {
    const saved = await applySetup({ kind: 'skip', gitlabTransport: 'glab', gitlabToken: TOKEN }, {
      runtimeDir, env, useKeyring: false, dshHome, checkGlab: () => true,
      checkToken: () => { tokenChecks++; throw new Error('the remote token path must not run') },
    })
    assert.equal(saved.gitlabTransport, 'glab')
    assert.deepEqual(saved.connectors, ['gitlab'])
    assert.equal(tokenChecks, 0)
    assert.equal(existsSync(join(dshHome, '.credentials.yaml')), false)
    assert.equal((await setupState({ runtimeDir, env, useKeyring: false, dshHome })).gitlabTransport, 'glab')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('saved glab transport is revalidated and enabled without a new choice', async () => {
  const home = mkdtempSync(join(tmpdir(), 'setup-glab-inherited-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  const dshHome = join(home, '.dsh')
  mkdirSync(join(home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, gitlabTransport: 'glab', connectors: [] }))
  let probes = 0
  let tokenChecks = 0
  try {
    const saved = await applySetup({ kind: 'skip' }, {
      runtimeDir, env, useKeyring: false, dshHome,
      checkGlab: () => { probes++; return true },
      checkToken: () => { tokenChecks++ },
    })
    assert.equal(probes, 1)
    assert.equal(tokenChecks, 0)
    assert.equal(saved.gitlabTransport, 'glab')
    assert.deepEqual(saved.connectors, ['gitlab'])
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('switching back to remote disables GitLab when no remote credential exists', async () => {
  const home = mkdtempSync(join(tmpdir(), 'setup-glab-to-remote-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  const dshHome = join(home, '.dsh')
  mkdirSync(join(home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, gitlabTransport: 'glab', connectors: ['gitlab'] }))
  try {
    const saved = await applySetup({ kind: 'skip', gitlabTransport: 'remote' }, { runtimeDir, env, useKeyring: false, dshHome })
    assert.equal(saved.gitlabTransport, 'remote')
    assert.deepEqual(saved.connectors, [])
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('switching back to remote retains GitLab when its credential exists', async () => {
  const home = mkdtempSync(join(tmpdir(), 'setup-remote-credential-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  const dshHome = join(home, '.dsh')
  mkdirSync(join(home, '.config/dsh-linux'), { recursive: true })
  mkdirSync(dshHome, { recursive: true })
  writeFileSync(join(home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, gitlabTransport: 'glab', connectors: ['gitlab'] }))
  writeFileSync(join(dshHome, '.credentials.yaml'), `version: 1\nrefs:\n  GITLAB_MCP_TOKEN: ${TOKEN}\n`)
  try {
    const saved = await applySetup({ kind: 'skip', gitlabTransport: 'remote' }, { runtimeDir, env, useKeyring: false, dshHome })
    assert.deepEqual(saved.connectors, ['gitlab'])
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('a file credential still counts when the keyring is selected', async () => {
  const home = mkdtempSync(join(tmpdir(), 'setup-remote-file-keyring-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  const dshHome = join(home, '.dsh')
  mkdirSync(join(home, '.config/dsh-linux'), { recursive: true })
  mkdirSync(dshHome, { recursive: true })
  writeFileSync(join(home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, gitlabTransport: 'glab', connectors: ['gitlab'] }))
  writeFileSync(join(dshHome, '.credentials.yaml'), `version: 1\nrefs:\n  GITLAB_MCP_TOKEN: ${TOKEN}\n`)
  try {
    const saved = await applySetup({ kind: 'skip', gitlabTransport: 'remote' }, { runtimeDir, env, useKeyring: true, dshHome })
    assert.deepEqual(saved.connectors, ['gitlab'])
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('a keyring helper closing stdin early rejects without crashing', async () => {
  const home = mkdtempSync(join(tmpdir(), 'setup-keyring-early-exit-'))
  const bin = join(home, 'bin')
  const path = process.env.PATH
  mkdirSync(bin)
  writeFileSync(join(bin, 'secret-tool'), '#!/bin/sh\nhead -c 1 >/dev/null\nexit 1\n', { mode: 0o755 })
  process.env.PATH = `${bin}:${path}`
  try {
    await assert.rejects(setup.keyringStore('ref', 'DSH_LINUX_TEST_EARLY_EXIT', 'x'.repeat(1024 * 1024)), /could not save to the keyring/)
  } finally {
    process.env.PATH = path
    rmSync(home, { recursive: true, force: true })
  }
})

test('an unusable glab rejects setup before settings or other credentials are written', async () => {
  const home = mkdtempSync(join(tmpdir(), 'setup-glab-missing-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  const dshHome = join(home, '.dsh')
  let tokenChecks = 0
  try {
    await assert.rejects(applySetup({ kind: 'key', key: 'sk-or-v1-first0123456789', gitlabTransport: 'glab', gitlabToken: TOKEN }, {
      runtimeDir, env, useKeyring: false, dshHome, checkGlab: () => false,
      checkToken: () => { tokenChecks++ },
    }), /glab mcp serve/)
    assert.equal(tokenChecks, 0)
    assert.equal(existsSync(join(home, '.config/dsh-linux/settings.json')), false)
    assert.equal(existsSync(join(dshHome, '.credentials.yaml')), false)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('glab availability probes the MCP capability without authenticating', async () => {
  const home = mkdtempSync(join(tmpdir(), 'setup-glab-probe-'))
  const glab = join(home, 'glab')
  try {
    writeFileSync(glab, '#!/bin/sh\n[ "$1 $2 $3" = "mcp serve --help" ]\n', { mode: 0o755 })
    const pending = glabMcpAvailable({ DSH_LINUX_GLAB: glab })
    assert.equal(typeof pending.then, 'function')
    assert.equal(await pending, true)
    assert.equal(await glabMcpAvailable({ DSH_LINUX_GLAB: join(home, 'missing') }), false)
  } finally { rmSync(home, { recursive: true, force: true }) }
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
  return { home, save, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

test('an OpenAI project key routes openai and sets its default model', async () => {
  const h = keyHome()
  try {
    const saved = await h.save({ kind: 'key', key: 'sk-proj-openai0123456789' })
    assert.deepEqual(saved.defaultModel, { provider: 'openai', model: 'gpt-6.3-astra' })
    assert.deepEqual(saved.providers, ['openai'])
    const credentials = readFileSync(join(h.home, '.dsh/.credentials.yaml'), 'utf8')
    assert.match(credentials, /OPENAI_API_KEY:/)
    assert.match(credentials, /sk-proj-openai0123456789/)
    // A later key from another provider keeps the OpenAI default.
    const second = await h.save({ kind: 'key', key: 'sk-ant-api03-second0123' })
    assert.deepEqual(second.defaultModel, saved.defaultModel)
    assert.deepEqual(second.providers.sort(), ['anthropic', 'openai'])
  } finally { h.cleanup() }
})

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
