import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentRequestForPrompt, mainAgentRequests, startMockLlm } from '../support/mock-llm.mjs'

test('agent request selection ignores title calls, including title-first and last-match ordering', () => {
  const title = { messages: [{ role: 'user', content: 'Generate the session title: restart the kubelet' }] }
  const main = { messages: [{ role: 'user', content: 'restart the kubelet' }], tools: [] }
  assert.equal(agentRequestForPrompt([title, main], 'restart the kubelet'), main)
  assert.equal(agentRequestForPrompt([main, title], 'restart the kubelet', { last: true }), main)
  assert.deepEqual(mainAgentRequests([title, main]), [main])
})

test('delayed and immediate responses keep unique request and tool-call IDs', async () => {
  const llm = await startMockLlm({ rules: [
    { when: 'slow', reply: { tool: 'slow_tool', delayMs: 50 } },
    { when: 'fast', reply: { tool: 'fast_tool' } },
  ] })
  try {
    const respond = (text) => fetch(llm.url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: text }] }),
    }).then((response) => response.text())
    const [slow, fast] = await Promise.all([respond('slow'), respond('fast')])
    const requestIds = new Set([...slow.matchAll(/chatcmpl-\d+/g), ...fast.matchAll(/chatcmpl-\d+/g)].map((match) => match[0]))
    const toolIds = new Set([...slow.matchAll(/call_\d+/g), ...fast.matchAll(/call_\d+/g)].map((match) => match[0]))
    assert.equal(requestIds.size, 2)
    assert.equal(toolIds.size, 2)
  } finally { await llm.close() }
})
