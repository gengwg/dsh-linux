import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const presets = readFileSync(new URL('../generated/presets.patch.yml', import.meta.url), 'utf8')

test('asked to change files, the Review agent points the user to Build', () => {
  const review = presets.slice(presets.indexOf('id: review'))
  assert.match(review.slice(0, review.indexOf('id: debug')), /asks? you to change.{0,120}switch to Build/s)
})
