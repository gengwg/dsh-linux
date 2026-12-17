import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/slack-thread-fallback.js'

const CHANNEL = 'C0123456789'
const PARENT = String(179608451 * 10) + '.652169'
const TARGET = String(179736978 * 10 + 9) + '.149569'
const failure = { isError: true, error: { message: 'execution_failed: thread_not_found' }, content: [{ type: 'text', text: 'Error: execution_failed: thread_not_found' }] }
const success = { isError: false, value: { ok: true }, content: [{ type: 'text', text: 'ok' }] }

function block(ts, root, index, replyCount) {
  return `### Result ${index} of 20\nMessage_ts: ${ts}\n${replyCount === undefined ? '' : `Reply count: ${replyCount}\n`}Permalink: [link](https://example.slack.com/archives/${CHANNEL}/p${ts.replace('.', '')}?thread_ts=${root}&cid=${CHANNEL})\nText: > message ${index}`
}

const baseSeconds = Math.floor(Number(PARENT))
const firstPage = [
  block(PARENT, PARENT, 2, 16),
  ...Array.from({ length: 15 }, (_, i) => block(`${baseSeconds + i + 1}.000001`, PARENT, i + 3)),
].join('\n---\n\n')
const otherPage = block(`${baseSeconds + 20}.000001`, `${baseSeconds}.999999`, 1)
const targetPage = block(TARGET, PARENT, 1)

async function harness({ pages = [], privateChannels = [CHANNEL], maxSearchPages = 4, searchFailure } = {}) {
  const listeners = []
  const searches = []
  const ctx = {
    on(event, listener) {
      assert.equal(event, 'tools/execute')
      listeners.push(listener)
      return () => {}
    },
    tools: {
      async execute(input) {
        const call = input.calls[0]
        const args = JSON.parse(call.arguments)
        searches.push({ name: call.name, args })
        if (searchFailure) {
          if (searchFailure instanceof Error) throw searchFailure
          return { results: [{ callId: call.id, result: searchFailure }], additionalContexts: [], concluded: false }
        }
        const index = searches.length - 1
        assert.ok(index < pages.length, `unexpected search page ${index + 1}`)
        const page = pages[index]
        return {
          results: [{
            callId: call.id,
            result: {
              isError: false,
              value: {
                content: [{ type: 'text', text: page.text }],
                structuredContent: { pagination_info: page.next ? `For the next page of results use cursor \`${page.next}\`` : 'End of results - No more pages available.' },
              },
              content: [{ type: 'text', text: page.text }],
            },
          }],
          additionalContexts: [],
          concluded: false,
        }
      },
    },
  }
  await apply(ctx, {
    retryAttempts: 3,
    retryDelayMs: 0,
    maxSearchPages,
    privateSearchChannels: privateChannels,
  }, { delay: async () => {} })
  return { wrapper: listeners[0], searches }
}

function exec(overrides = {}) {
  return {
    name: 'mcp__slack__slack_read_thread',
    arguments: { channel_id: CHANNEL, message_ts: PARENT },
    agent: { id: 'agent' },
    signal: new AbortController().signal,
    ...overrides,
  }
}

test('passes through unrelated tools and non-thread failures', async () => {
  const { wrapper, searches } = await harness()
  assert.equal(await wrapper(exec({ name: 'mcp__slack__slack_read_channel' }), async () => success), success)
  assert.equal(await wrapper(exec(), async () => ({ isError: true, error: { message: 'invalid_auth' }, content: [] })).then((result) => result.isError), true)
  assert.equal(searches.length, 0)
})

test('retries a transient thread failure without searching', async () => {
  const { wrapper, searches } = await harness()
  let attempts = 0
  const result = await wrapper(exec(), async () => {
    attempts += 1
    return attempts === 2 ? success : failure
  })
  assert.equal(result, success)
  assert.equal(attempts, 2)
  assert.equal(searches.length, 0)
})

test('search fallback returns the parent and all replies across four pages', async () => {
  const { wrapper, searches } = await harness({
    pages: [
      { text: firstPage, next: 'PAGE2' },
      { text: otherPage, next: 'PAGE3' },
      { text: otherPage, next: 'PAGE4' },
      { text: targetPage },
    ],
  })
  let attempts = 0
  const result = await wrapper(exec(), async () => { attempts += 1; return failure })
  assert.equal(attempts, 3)
  assert.equal(result.isError, false)
  assert.equal(result.value.structuredContent.complete, true)
  assert.equal(result.value.structuredContent.messages.length, 17)
  assert.equal(searches.length, 4)
  assert.ok(searches.every((search) => search.name === 'mcp__slack__slack_search_public_and_private'))
  assert.match(searches[0].args.filters, /after:2026-11-30/)
  assert.deepEqual(searches.map((search) => search.args.cursor), [undefined, 'PAGE2', 'PAGE3', 'PAGE4'])
})

test('a no-reply parent is complete after one search page', async () => {
  const { wrapper, searches } = await harness({ pages: [{ text: block(PARENT, PARENT, 1, 0) }] })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result.isError, false)
  assert.equal(result.value.structuredContent.complete, true)
  assert.equal(result.value.structuredContent.messages.length, 1)
  assert.equal(searches.length, 1)
})

test('incomplete fallback results preserve the original thread error', async () => {
  const { wrapper, searches } = await harness({ pages: [{ text: firstPage }], maxSearchPages: 1 })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result, failure)
  assert.equal(searches.length, 1)
})

test('private search is used only for allowlisted channels', async () => {
  const { wrapper, searches } = await harness({ privateChannels: [], pages: [{ text: block(PARENT, PARENT, 1, 0) }] })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result.isError, false)
  assert.equal(searches[0].name, 'mcp__slack__slack_search_public')
})

test('malformed parent timestamps never reach the fallback search', async () => {
  const { wrapper, searches } = await harness()
  const result = await wrapper(exec({ arguments: { channel_id: CHANNEL, message_ts: '[PHONE].472889' } }), async () => failure)
  assert.equal(result, failure)
  assert.equal(searches.length, 0)
})

test('missing reply counts cannot produce a complete result', async () => {
  const { wrapper, searches } = await harness({ pages: [{ text: block(PARENT, PARENT, 1) }], maxSearchPages: 1 })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result, failure)
  assert.equal(searches.length, 1)
})

test('overlapping pages count each message timestamp once', async () => {
  const duplicate = block(`${baseSeconds + 1}.000001`, PARENT, 3)
  const { wrapper, searches } = await harness({
    pages: [
      { text: firstPage, next: 'PAGE2' },
      { text: duplicate, next: 'PAGE3' },
      { text: otherPage, next: 'PAGE4' },
      { text: targetPage },
    ],
  })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result.isError, false)
  assert.equal(result.value.structuredContent.messages.length, 17)
  assert.equal(searches.length, 4)
})

test('search cancellation and approval failures replace the original thread error', async () => {
  const searchFailure = { isError: true, error: { message: 'The operation was aborted.', info: { name: 'ABORTED', code: 'ABORTED' } }, content: [] }
  const { wrapper, searches } = await harness({ searchFailure })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result, searchFailure)
  assert.equal(searches.length, 1)
})

test('nested execution rejections propagate instead of returning thread_not_found', async () => {
  const { wrapper, searches } = await harness({ searchFailure: new Error('registry unavailable') })
  await assert.rejects(wrapper(exec(), async () => failure), /registry unavailable/)
  assert.equal(searches.length, 1)
})

test('thread dispatch exceptions propagate without invoking fallback search', async () => {
  const { wrapper, searches } = await harness()
  await assert.rejects(wrapper(exec(), async () => { throw new Error('dispatch failed') }), /dispatch failed/)
  assert.equal(searches.length, 0)
})
