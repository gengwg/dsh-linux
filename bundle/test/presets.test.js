import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome, runDsh } from '../../test/support/dsh-env.mjs'
import { writeCompactionSettings } from '../../plugins/src/settings.js'

const presets = readFileSync(new URL('../generated/presets.patch.yml', import.meta.url), 'utf8')
const runtimeRequire = createRequire(new URL('../../runtime/package.json', import.meta.url))
const YAML = runtimeRequire('yaml')
const jsTag = { tag: 'tag:yaml.org,2002:js', identify: () => true, resolve: (src) => src }
const yamlOptions = { customTags: [jsTag] }
const rows = YAML.parse(presets, yamlOptions).flatMap((patch) => [patch, ...(patch.insert ?? [])])
const byId = (id) => rows.find((row) => row.id === `preset-${id}`)
const bundleUrl = new URL('./cordis.patch.yml', pathToFileURL(runtimeRequire.resolve('dsh-linux-bundle/package.json')))
const fields = ['auto', 'thresholdRatio', 'headroomTokens', 'retainRatio']

function compactionRows(config) {
  const group = config.plugins.find((plugin) => plugin.id === 'compaction')
  return {
    basic: group.config.find((plugin) => plugin.id === 'compaction-basic'),
    command: group.config.find((plugin) => plugin.id === 'command-compact'),
    pruner: group.config.find((plugin) => plugin.id === 'tool-result-pruner'),
  }
}

function evaluateValue(value) {
  return typeof value === 'string' ? new Function('baseUrl', `return (${value})`)(bundleUrl) : value
}

function evaluatePolicy(config) {
  const evaluated = evaluateValue(config)
  return Object.fromEntries(fields.map((field) => [field, evaluated[field]]))
}

test('asked to change files, the Review agent points the user to Build', () => {
  const review = presets.slice(presets.indexOf('id: review'))
  assert.match(review.slice(0, review.indexOf('id: debug')), /asks? you to change.{0,120}switch to Build/s)
})

test('Teamwork is Build, ordered directly after Build without changing its plugin list', () => {
  const build = byId('standard').config
  const teamwork = byId('teamwork').config
  assert.equal(build.id, 'standard')
  assert.equal(build.order, 1)
  assert.ok(!build.plugins.some((plugin) => plugin.id === 'mode-teamwork'))
  assert.equal(teamwork.id, 'teamwork')
  assert.equal(teamwork.name, 'Teamwork')
  assert.equal(teamwork.order, 2)
  const simple = (plugins) => plugins.map(({ id, name }) => ({ id, name }))
  assert.deepEqual(simple(teamwork.plugins), simple(build.plugins))
  assert.ok(!teamwork.plugins.some((plugin) => plugin.id === 'mode-teamwork'))
})

test('Teamwork does not renumber or otherwise change existing mode identities', () => {
  assert.equal(byId('review').config.order, 3)
  assert.equal(byId('debug').config.order, 4)
  assert.equal(byId('research').config.order, 5)
  assert.equal(byId('oncall').config.order, 6)
})

test('every generated preset reads the shared compaction policy and preserves companions', () => {
  for (const id of ['standard', 'teamwork', 'review', 'debug', 'research', 'oncall']) {
    const { basic, command, pruner } = compactionRows(byId(id).config)
    assert.equal(typeof basic.config, 'string', id)
    assert.equal((basic.config.match(/\.compactionSettings\(\)/g) ?? []).length, 1, `${id} evaluates settings once`)
    assert.ok(!basic.config.includes('{  }'), `${id} has no empty config spread`)
    for (const field of fields) assert.match(basic.config, new RegExp(`${field}: policy\\.${field}`), `${id}.${field}`)
    assert.equal(command.name, '@deepseek-ai/dsh-command-compact', id)
    assert.deepEqual(pruner.config, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 }, id)
  }
})

test('saved compaction settings keep their meaning on dsh 0.4.0', () => {
  const h = makeHome()
  const previousEnv = process.env
  try {
    for (const headroomTokens of [65536, 21845, 8192, 100]) {
      writeCompactionSettings({ auto: true, thresholdRatio: 0.9, headroomTokens, retainRatio: 0.1 }, h.env())
      process.env = h.env()
      const config = evaluateValue(compactionRows(byId('standard').config).basic.config)
      process.env = previousEnv
      assert.equal(config.retainTail, true, 'recent messages stay verbatim, as the setting says')
      // Upstream caps a summary at the free room less a quarter of it (at most 32768) and
      // skips automatic compaction when that leaves less than minSummaryTokens.
      const cap = Math.min(headroomTokens, Math.floor(headroomTokens - Math.min(32768, headroomTokens / 4)))
      assert.ok(config.minSummaryTokens <= cap, `headroom ${headroomTokens} must not switch compaction off`)
    }
  } finally {
    process.env = previousEnv
    h.cleanup()
  }
})

test('side requests stay on the model the session uses', async () => {
  const h = makeHome({ bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle'] })
  try {
    const result = await runDsh(h, ['--dump-config'])
    assert.equal(result.code, 0, result.stderr.slice(-1000))
    const composed = YAML.parse(result.stdout, yamlOptions)
    // A task upstream adds later must be decided here, not inherit DeepSeek Flash unnoticed.
    const tasks = composed.filter((row) => row.id?.startsWith('auxiliary-model-') && row.id !== 'auxiliary-model-auto-review')
    assert.deepEqual(tasks.map((row) => row.id).sort(), ['auxiliary-model-session-title', 'auxiliary-model-timeline-report', 'auxiliary-model-translation'])
    for (const row of tasks) assert.equal(row.config?.model, 'primary', row.id)
  } finally { h.cleanup() }
})

test('the composed profile evaluates the saved compaction policy', async () => {
  const h = makeHome({ bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle'] })
  const previousEnv = process.env
  try {
    const custom = { auto: false, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 }
    writeCompactionSettings(custom, h.env())
    const result = await runDsh(h, ['--dump-config'])
    assert.equal(result.code, 0, result.stderr.slice(-1000))
    const composed = YAML.parse(result.stdout, yamlOptions)
    const standard = composed.find((row) => row.id === 'preset-standard')
    process.env = h.env()
    const { basic } = compactionRows(standard.config)
    assert.deepEqual(evaluatePolicy(basic.config), custom)
    assert.doesNotMatch(result.stderr, /dsh-linux-compaction-settings.*(?:not found|name mismatch)/)
  } finally {
    process.env = previousEnv
    h.cleanup()
  }
})

class FixtureJs { constructor(src) { this.src = src } }
const fixtureYamlOptions = { customTags: [{ tag: 'tag:yaml.org,2002:js', identify: (value) => value instanceof FixtureJs, resolve: (src) => new FixtureJs(src), stringify: (item) => JSON.stringify(item.value.src) }], lineWidth: 0, aliasDuplicateObjects: false }
const root = new URL('../..', import.meta.url).pathname
const generator = new URL('../scripts/gen-presets.mjs', import.meta.url).pathname

function runtimeWithCompactionConfig(config) {
  const scratch = mkdtempSync(join(tmpdir(), 'compaction-preset-runtime-'))
  mkdirSync(join(scratch, 'node_modules/@deepseek-ai'), { recursive: true })
  writeFileSync(join(scratch, 'package.json'), '{}\n')
  const modules = join(root, 'runtime/node_modules')
  symlinkSync(join(modules, 'yaml'), join(scratch, 'node_modules/yaml'), 'dir')
  cpSync(join(modules, '@deepseek-ai/dsh'), join(scratch, 'node_modules/@deepseek-ai/dsh'), { recursive: true })
  cpSync(join(modules, '@deepseek-ai/dsh-web-app'), join(scratch, 'node_modules/@deepseek-ai/dsh-web-app'), { recursive: true })
  const standardFile = join(scratch, 'node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml')
  const doc = YAML.parse(readFileSync(standardFile, 'utf8'), fixtureYamlOptions)
  const standard = doc.flatMap((patch) => patch.insert ?? []).find((row) => row.id === 'preset-standard')
  const { basic } = compactionRows(standard.config)
  basic.config = { ...basic.config, ...config }
  writeFileSync(standardFile, YAML.stringify(doc, fixtureYamlOptions))
  return scratch
}

test('generation preserves a compatible upstream compaction config addition', () => {
  const scratch = runtimeWithCompactionConfig({ maxOverflowRetries: 3 })
  const output = join(scratch, 'presets.yml')
  try {
    execFileSync(process.execPath, [generator, scratch, output], { cwd: root, stdio: 'pipe' })
    const generated = YAML.parse(readFileSync(output, 'utf8'), yamlOptions)
    const standard = generated.find((row) => row.id === 'preset-standard')
    const { basic } = compactionRows(standard.config)
    assert.equal(evaluateValue(basic.config).maxOverflowRetries, 3)
    for (const field of fields) assert.match(basic.config, new RegExp(`${field}: policy\\.${field}`))
  } finally { rmSync(scratch, { recursive: true, force: true }) }
})

test('generation rejects upstream retainTokens instead of emitting conflicting retention', () => {
  const scratch = runtimeWithCompactionConfig({ retainTokens: 1024 })
  const output = join(scratch, 'presets.yml')
  try {
    assert.throws(() => execFileSync(process.execPath, [generator, scratch, output], { cwd: root, stdio: 'pipe' }), /retainTokens/)
  } finally { rmSync(scratch, { recursive: true, force: true }) }
})

test('fixture serialization preserves expression source', () => {
  const value = YAML.parse(`disabled: !!js "process.platform === 'win32'"`, fixtureYamlOptions)
  assert.match(YAML.stringify(value, fixtureYamlOptions), /process\.platform === 'win32'/)
})
