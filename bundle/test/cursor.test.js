import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const runtime = join(root, 'runtime')
const require = createRequire(join(runtime, 'package.json'))
const YAML = require('yaml')

class Js { constructor(src) { this.src = src } }
const yamlOptions = { customTags: [{ tag: 'tag:yaml.org,2002:js', identify: (v) => v instanceof Js, resolve: (src) => new Js(src) }] }
const scratch = mkdtempSync(join(tmpdir(), 'cursor-presets-'))
const generated = join(scratch, 'presets.yml')
execFileSync(process.execPath, ['bundle/scripts/gen-presets.mjs', 'runtime', generated], { cwd: root })
const hostDoc = YAML.parse(readFileSync(join(root, 'bundle/cordis.patch.yml'), 'utf8'), yamlOptions)
const presetDoc = YAML.parse(readFileSync(generated, 'utf8'), yamlOptions)
const inserted = (doc) => doc.flatMap((patch) => patch.insert ?? [])
const presetRows = presetDoc.flatMap((patch) => patch.id ? [patch] : (patch.insert ?? []))
after(() => rmSync(scratch, { recursive: true, force: true }))

test('the selected bundle carries the ACP backend into DSH package resolution', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'bundle/package.json'), 'utf8'))
  const runtimeManifest = JSON.parse(readFileSync(join(root, 'runtime/package.json'), 'utf8'))
  assert.equal(manifest.dependencies['@deepseek-ai/dsh-subagent-acp'], runtimeManifest.dependencies['@deepseek-ai/dsh'])
})

test('Cursor provider uses Ask mode, rejects permissions and is gated by the shell path', () => {
  const row = inserted(hostDoc).find((row) => row.id === 'subagent-cursor')
  assert.ok(row, 'missing subagent-cursor Host row')
  assert.equal(row.name, '@deepseek-ai/dsh-subagent-acp')
  assert.equal(row.config.providerName, 'cursor')
  assert.equal(row.config.command.src, 'process.execPath')
  assert.equal(row.config.args.length, 2)
  assert.equal(row.config.args[0].src, "process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('dsh-linux-plugins/cursor-ask-acp')")
  assert.equal(row.config.args[1].src, "process.getBuiltinModule('node:module').createRequire(baseUrl)('dsh-linux-plugins/launcher-env.cjs').env.DSH_LINUX_CURSOR_AGENT")
  assert.equal(row.config.permission, 'reject')
  assert.deepEqual(row.config.env, {})
  assert.equal(row.disabled.src, "!process.getBuiltinModule('node:module').createRequire(baseUrl)('dsh-linux-plugins/launcher-env.cjs').env.DSH_LINUX_CURSOR_AGENT")
})

test('Build, Review and Debug expose Cursor delegation; On-call does not', () => {
  for (const id of ['standard', 'review', 'debug']) {
    const preset = presetRows.find((row) => row.config?.id === id)
    assert.ok(preset, `missing ${id} preset`)
    const rows = preset.config.plugins.filter((row) => row.id === 'tool-subagent-cursor')
    assert.equal(rows.length, 1, `${id} should have one Cursor delegation tool`)
    assert.equal(rows[0].name, '@deepseek-ai/dsh-tool-subagent')
    assert.equal(rows[0].config.provider, 'cursor')
    assert.equal(rows[0].config.toolName, 'subagent_cursor')
    assert.equal(rows[0].config.maxDepth, 'provider-managed')
    assert.ok(!('modelSelection' in rows[0].config))
    assert.ok(!('modelDiscovery' in rows[0].config))
  }
  const oncall = presetRows.find((row) => row.config?.id === 'oncall')
  assert.equal(oncall.config.plugins.filter((row) => row.id === 'tool-subagent-cursor').length, 0)
})
