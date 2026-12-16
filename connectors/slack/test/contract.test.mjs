import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const root = new URL('../', import.meta.url)
const read = (path) => readFileSync(new URL(path, root), 'utf8')
const runtimeRequire = createRequire(new URL('../../../runtime/package.json', import.meta.url))
const { parse } = runtimeRequire('yaml')

const manifest = () => JSON.parse(read('package.json'))
const patch = () => parse(read('cordis.patch.yml'))

test('manifest declares a configuration-only Slack bundle', () => {
  const pkg = manifest()
  assert.equal(pkg.name, 'dsh-slack-connector')
  assert.equal(pkg.version, '0.1.0')
  assert.equal(pkg.private, true)
  assert.equal(pkg.main, undefined)
  assert.equal(pkg.dependencies, undefined)
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.engines.dsh, '>=0.3.0-rc.1 <0.4.0-0')
})

test('server uses Slack official OAuth without a bundled app or secret', () => {
  const rows = patch()[0].insert
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.equal(row.id, 'mcp-server-slack')
  assert.equal(row.name, '@deepseek-ai/dsh-mcp-manager/server')
  const config = row.config
  assert.equal(config.serverName, 'slack')
  assert.equal(config.transport, 'streamable-http')
  assert.equal(config.url, 'https://mcp.slack.com/mcp')
  assert.equal(config.toolLoading, 'on-demand')
  assert.equal(config.oauth.credentialKey, 'mcp-client/slack')
  assert.equal(config.oauth.clientId, undefined)
  const scopes = config.oauth.scope.split(/\s+/)
  for (const scope of [
    'channels:history', 'groups:history', 'mpim:history', 'im:history',
    'channels:read', 'groups:read', 'mpim:read', 'im:read',
    'search:read.public', 'search:read.private', 'search:read.mpim', 'search:read.im',
    'search:read.users', 'users:read', 'files:read', 'chat:write',
  ]) assert.ok(scopes.includes(scope), `missing ${scope}`)
  for (const scope of [
    'channels:write', 'groups:write', 'mpim:write', 'im:write', 'files:write',
    'pins:write', 'reactions:write', 'lists:write', 'todos:write', 'canvases:write',
  ]) assert.ok(!scopes.includes(scope), `unexpected ${scope}`)
  assert.doesNotMatch(read('cordis.patch.yml'), /xoxc|xoxd|client_secret|clientSecret|Authorization/i)
})

test('setup documents Slack app registration and loopback OAuth', () => {
  const text = read('README.md')
  for (const required of [
    'https://mcp.slack.com/mcp', 'User Token Scopes', 'PKCE',
    'http://127.0.0.1', 'http://localhost', 'Client ID', 'Save URLs',
    'Slack Model Context Protocol (MCP) Server', 'internal apps', 'Marketplace apps',
  ]) assert.ok(text.includes(required), `missing ${required}`)
  assert.match(text, /Dynamic Client Registration|does not support dynamic client registration/i)
  assert.match(text, /send and schedule tools|sends and scheduled messages/i)
  assert.match(text, /explicitly reviewed and authorized/i)
})

test('declared resources and local admission fixture exist', () => {
  for (const file of ['cordis.patch.yml', 'locale/en.json', 'icon.svg', 'README.md']) {
    assert.ok(existsSync(new URL(file, root)), `missing ${file}`)
  }
  const curated = JSON.parse(readFileSync(new URL('../../../packaging/curated.json', import.meta.url), 'utf8'))
  const entry = curated.plugins.find((plugin) => plugin.package === 'dsh-slack-connector')
  assert.equal(entry.path, undefined)
  assert.equal(entry.source.url, 'https://github.com/gengwg/dsh-linux')
  assert.equal(entry.source.path, 'connectors/slack')
  assert.match(entry.source.commit, /^[0-9a-f]{40}$/)
  assert.ok(Number.isInteger(entry.publishTimestamp) && entry.publishTimestamp > 0)
  assert.equal(entry.required, false)
})
