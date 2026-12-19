import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sendMessage } from '../support/app-ui.mjs'

test('sendMessage waits for the typed text and enabled Send button before clicking', async () => {
  const calls = []
  const page = {
    waitFor: async (expression) => { calls.push(['wait', expression]) },
    typeInto: async () => { calls.push(['type']) },
    evaluate: async () => { calls.push(['click']); return true },
  }
  await sendMessage(page, 'hello')
  assert.deepEqual(calls.map((call) => call[0]), ['wait', 'type', 'wait', 'click'])
  const readiness = calls[2][1]
  assert.match(readiness, /!button\.disabled/)
  assert.match(readiness, /textContent/)
})
