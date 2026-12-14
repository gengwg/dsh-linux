import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const presets = readFileSync(new URL('../generated/presets.patch.yml', import.meta.url), 'utf8')
const YAML = createRequire(new URL('../../runtime/package.json', import.meta.url))('yaml')
const jsTag = { tag: 'tag:yaml.org,2002:js', identify: () => true, resolve: (src) => src }
const rows = YAML.parse(presets, { customTags: [jsTag] }).flatMap((patch) => [patch, ...(patch.insert ?? [])])
const byId = (id) => rows.find((row) => row.id === `preset-${id}`)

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
