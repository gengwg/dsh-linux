import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentRequestForPrompt, mainAgentRequests } from '../support/mock-llm.mjs'

test('agent request selection ignores title calls, including title-first and last-match ordering', () => {
  const title = { messages: [{ role: 'user', content: 'Generate the session title: restart the kubelet' }] }
  const main = { messages: [{ role: 'user', content: 'restart the kubelet' }], tools: [] }
  assert.equal(agentRequestForPrompt([title, main], 'restart the kubelet'), main)
  assert.equal(agentRequestForPrompt([main, title], 'restart the kubelet', { last: true }), main)
  assert.deepEqual(mainAgentRequests([title, main]), [main])
})
