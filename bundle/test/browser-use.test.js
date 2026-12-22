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

test('browser-use providers are pinned with the dsh runtime', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'bundle/package.json'), 'utf8'))
  const runtimeManifest = JSON.parse(readFileSync(join(root, 'runtime/package.json'), 'utf8'))
  const pin = runtimeManifest.dependencies['@deepseek-ai/dsh']
  for (const pkg of ['@deepseek-ai/dsh-browser-use', '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp']) {
    assert.equal(manifest.dependencies[pkg], pin, pkg)
    assert.ok(require.resolve(`${pkg}/package.json`), `${pkg} is not installed in runtime`)
  }
})

test('browser-use rows are opt-in through settings.json and default off', () => {
  const service = inserted.find((row) => row.id === 'dsh-linux-browser-use')
  const provider = inserted.find((row) => row.id === 'dsh-linux-browser-use-playwright')
  assert.ok(service, 'missing dsh-linux-browser-use row')
  assert.ok(provider, 'missing dsh-linux-browser-use-playwright row')
  assert.equal(service.name, '@deepseek-ai/dsh-browser-use')
  assert.equal(provider.name, '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp')
  const enabled = "!process.getBuiltinModule('node:module').createRequire(baseUrl)('dsh-linux-plugins/settings.cjs').browserUseEnabled()"
  assert.equal(service.disabled.src, enabled)
  assert.equal(provider.disabled.src, enabled)
  assert.equal(provider.config.src, "process.getBuiltinModule('node:module').createRequire(baseUrl)('dsh-linux-plugins/settings.cjs').browserUseConfig()")
  // The browser tools are registered per Session by the provider, not listed in
  // generated presets or as top-level MCP rows.
  assert.equal(inserted.find((row) => row.id === 'mcp-playwright-mcp'), undefined)
  assert.ok(!readFileSync(join(root, 'bundle/generated/presets.patch.yml'), 'utf8').includes('playwright'), 'browser tools must stay unlisted in presets')
})
