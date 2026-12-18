import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const YAML = createRequire(new URL('../../runtime/package.json', import.meta.url))('yaml')
const jsTag = { tag: 'tag:yaml.org,2002:js', identify: () => true, resolve: (source) => source }
const document = YAML.parse(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), { customTags: [jsTag] })
const rows = document.flatMap((patch) => patch.insert ?? [])

test('the composition registers Auto review before selecting it for fresh sessions', () => {
  const review = rows.findIndex((row) => row.id === 'auto-review')
  const select = rows.findIndex((row) => row.id === 'dsh-linux-default-auto')
  assert.ok(review >= 0, 'missing auto-review row')
  assert.ok(select >= 0, 'missing dsh-linux-default-auto row')
  assert.ok(review < select, 'Auto review must be live before fresh agents are created')
  assert.equal(rows[review].name, '@deepseek-ai/dsh-experimental-auto-review')
  assert.equal(rows[select].name, 'dsh-linux-plugins/default-auto')
})
