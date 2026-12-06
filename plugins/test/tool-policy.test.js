import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/tool-policy.js'

test('denied tools are refused with the reason, others pass', () => {
  let guard
  apply({ tools: { guard: (fn) => { guard = fn } } }, { deny: ['write', 'edit'], reason: 'Review mode is read-only.' })
  assert.match(guard({ name: 'edit' }), /Review mode is read-only\. \(edit\)/)
  assert.equal(guard({ name: 'read' }), undefined)
  assert.equal(guard({ name: 'bash' }), undefined)
})
