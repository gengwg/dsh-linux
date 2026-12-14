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

test('Claude in Chrome MCP startup shares the connector approval lifecycle', () => {
  assert.equal(inserted.find((row) => row.id === 'mcp-claude-in-chrome'), undefined)
  const source = readFileSync(join(root, 'plugins/src/connector-approvals.js'), 'utf8')
  assert.match(source, /const command = process\.env\.DSH_LINUX_CLAUDE_CHROME/)
  assert.match(source, /ctx\.plugin\(McpClient/)
  assert.match(source, /serverName: 'claude-chrome'/)
  assert.match(source, /args: \['--claude-in-chrome-mcp'\]/)
  assert.match(source, /startupTimeoutMs: 15000/)
  assert.match(source, /toolCallTimeoutMs: 120000/)
  assert.match(source, /failOnStartupError: true/)
  assert.match(source, /toolLoading: 'eager'/)
  assert.match(source, /reconnect: \{ enabled: false \}/)
})
