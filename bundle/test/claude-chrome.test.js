import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const require = createRequire(join(root, 'runtime', 'package.json'))
const YAML = require('yaml')

class Js { constructor(src) { this.src = src } }
const yamlOptions = { customTags: [{ tag: 'tag:yaml.org,2002:js', identify: (v) => v instanceof Js, resolve: (src) => new Js(src) }] }
const hostDoc = YAML.parse(readFileSync(join(root, 'bundle/cordis.patch.yml'), 'utf8'), yamlOptions)
const inserted = hostDoc.flatMap((patch) => patch.insert ?? [])

test('Claude in Chrome MCP server is gated by the shell-supplied CLI path', () => {
  const row = inserted.find((row) => row.id === 'mcp-claude-in-chrome')
  assert.ok(row, 'missing mcp-claude-in-chrome Host row')
  assert.equal(row.id, 'mcp-claude-in-chrome')
  assert.equal(row.name, '@deepseek-ai/dsh-mcp-client')
  assert.equal(row.disabled.src, '!process.env.DSH_LINUX_CLAUDE_CHROME')
  assert.equal(row.config.serverName, 'claude-in-chrome')
  assert.equal(row.config.transport, 'stdio')
  assert.equal(row.config.command.src, 'process.env.DSH_LINUX_CLAUDE_CHROME')
  assert.deepEqual(row.config.args, ['--claude-in-chrome-mcp'])
  assert.equal(row.config.startupTimeoutMs, 15000)
  assert.equal(row.config.toolCallTimeoutMs, 120000)
  assert.equal(row.config.failOnStartupError, true)
  assert.equal(row.config.toolLoading, 'eager')
  assert.deepEqual(row.config.reconnect, { enabled: false })
})
