import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const YAML = createRequire(new URL('../../runtime/package.json', import.meta.url))('yaml')
const jsTag = { tag: 'tag:yaml.org,2002:js', identify: () => true, resolve: (source) => source }
const document = YAML.parse(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), { customTags: [jsTag] })
const rows = document.flatMap((patch) => patch.insert ?? [])

test('the composition registers the session recap host plugin', () => {
  const row = rows.find((entry) => entry.id === 'dsh-linux-recap')
  assert.ok(row, 'missing dsh-linux-recap row')
  assert.equal(row.name, 'dsh-linux-plugins/recap')
  assert.equal(row.disabled, undefined)
})
