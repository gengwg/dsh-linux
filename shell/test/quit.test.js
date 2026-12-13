import { test } from 'node:test'
import assert from 'node:assert/strict'

async function coordinator({ running = [], failure = false, answer = 'preserve' } = {}) {
  const { createQuitCoordinator } = await import('../src/quit.js')
  const events = []
  let release
  const asked = new Promise((resolve) => { release = resolve })
  const quit = createQuitCoordinator({
    checkRunning: async () => { if (failure) throw new Error('RPC unavailable'); return running },
    ask: async ({ titles, checked }) => { events.push({ titles, checked }); await asked; return answer },
    quit: async (mode) => { events.push(mode) },
  })
  return { quit, events, release }
}

test('idle Quit stops without prompting', async () => {
  const { quit, events } = await coordinator()
  assert.equal(await quit.request(), 'stop')
  assert.deepEqual(events, ['stop'])
})

for (const answer of ['preserve', 'stop', 'cancel']) {
  test(`busy Quit ${answer} follows the explicit choice`, async () => {
    const { quit, events, release } = await coordinator({ running: ['Busy'], answer })
    const result = quit.request()
    release()
    assert.equal(await result, answer === 'cancel' ? 'cancelled' : answer)
    assert.deepEqual(events[0], { titles: ['Busy'], checked: true })
    assert.deepEqual(events.slice(1), answer === 'cancel' ? [] : [answer])
  })
}

test('unknown activity prompts instead of becoming an idle Quit', async () => {
  const { quit, events, release } = await coordinator({ failure: true, answer: 'stop' })
  const result = quit.request()
  release()
  assert.equal(await result, 'stop')
  assert.deepEqual(events[0], { titles: [], checked: false })
})

test('concurrent Quit requests share one check and one prompt', async () => {
  const { quit, events, release } = await coordinator({ running: ['Busy'], answer: 'preserve' })
  const first = quit.request()
  const second = quit.request()
  release()
  assert.equal(await first, 'preserve')
  assert.equal(await second, 'preserve')
  assert.deepEqual(events, [{ titles: ['Busy'], checked: true }, 'preserve'])
})
