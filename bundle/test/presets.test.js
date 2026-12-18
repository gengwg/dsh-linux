import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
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

function evaluatePolicy(config) {
  const evaluate = (value) => typeof value === 'string'
    ? new Function('baseUrl', `return (${value})`)(bundleUrl)
    : value
  return Object.fromEntries(fields.map((field) => [field, evaluate(config[field])]))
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
    assert.ok(basic.config, id)
    for (const field of fields) assert.match(basic.config[field], new RegExp(`\\.compactionSettings\\(\\)\\.${field}$`), `${id}.${field}`)
    assert.equal(command.name, '@deepseek-ai/dsh-command-compact', id)
    assert.deepEqual(pruner.config, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 }, id)
  }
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
