import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, Config } from '../src/slack-thread-fallback.js'

const CHANNEL = 'C0123456789'
const PARENT = String(179608451 * 10) + '.652169'
const TARGET = String(179736978 * 10 + 9) + '.149569'
const failure = { isError: true, error: { message: 'execution_failed: thread_not_found' }, content: [{ type: 'text', text: 'Error: execution_failed: thread_not_found' }] }
const success = { isError: false, value: { content: [{ type: 'text', text: 'ok' }] }, content: [{ type: 'text', text: 'ok' }] }

function block(ts, root, index, replyCount) {
  return `### Result ${index} of 20\nMessage_ts: ${ts}\n${replyCount === undefined ? '' : `Reply count: ${replyCount}\n`}Permalink: [link](https://example.slack.com/archives/${CHANNEL}/p${ts.replace('.', '')}?thread_ts=${root}&cid=${CHANNEL})\nThread: [View thread](https://example.slack.com/archives/${CHANNEL}/p${root.replace('.', '')}?thread_ts=${root}&cid=${CHANNEL})\nText: > message ${index}`
}

const baseSeconds = Math.floor(Number(PARENT))
const firstPage = [
  block(PARENT, PARENT, 2, 16),
  ...Array.from({ length: 15 }, (_, i) => block(`${baseSeconds + i + 1}.000001`, PARENT, i + 3)),
].join('\n---\n\n')
const otherPage = block(`${baseSeconds + 20}.000001`, `${baseSeconds}.999999`, 1)
const targetPage = block(TARGET, PARENT, 1)

async function harness({ pages = [], privateChannels = [CHANNEL], maxSearchPages = 4, searchFailure, retryResult = failure, emptyResult = false, missingRetryResult = false, retryDelayMs = 0, onDelay, realDelay = false, attempts = 3 } = {}) {
  const listeners = []
  const preListeners = []
  const searches = []
  const threadCalls = []
  const ctx = {
    on(event, listener, options) {
      if (event === 'tools/pre-execute') {
        assert.equal(options?.prepend, true)
        preListeners.push(listener)
        return () => {}
      }
      assert.equal(event, 'tools/execute')
      listeners.push(listener)
      return () => {}
    },
    tools: {
      async execute(input) {
        const call = input.calls[0]
        const args = JSON.parse(call.arguments)
        if (call.name === 'mcp__slack__slack_read_thread') {
          threadCalls.push({ id: call.id, name: call.name, args })
          if (missingRetryResult) return { results: [], additionalContexts: [], concluded: false }
          const result = await listeners[0](exec({ callId: call.id, arguments: args }), async () => retryResult)
          return { results: [{ callId: call.id, result }], additionalContexts: [], concluded: false }
        }
        searches.push({ name: call.name, args })
        if (emptyResult) return { results: [], additionalContexts: [], concluded: false }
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
    retryAttempts: attempts,
    retryDelayMs,
    maxSearchPages,
    privateSearchChannels: privateChannels,
  }, { delay: onDelay ?? (realDelay ? undefined : async () => {}) })
  return { wrapper: listeners[0], preExecute: preListeners[0], searches, threadCalls }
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
  const { wrapper, searches, threadCalls } = await harness({ retryResult: success })
  let attempts = 0
  const result = await wrapper(exec(), async () => {
    attempts += 1
    if (attempts > 1) throw new Error('next() called multiple times')
    return failure
  })
  assert.equal(result.isError, false)
  assert.equal(attempts, 1)
  assert.equal(threadCalls.length, 1)
  assert.equal(searches.length, 0)
})

test('search fallback returns the parent and all replies across four pages', async () => {
  const { wrapper, searches, threadCalls } = await harness({
    retryResult: failure,
    pages: [
      { text: firstPage, next: 'PAGE2' },
      { text: otherPage, next: 'PAGE3' },
      { text: otherPage, next: 'PAGE4' },
      { text: targetPage },
    ],
  })
  let attempts = 0
  const result = await wrapper(exec(), async () => { attempts += 1; return failure })
  assert.equal(attempts, 1)
  assert.equal(threadCalls.length, 2)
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
  const result = await wrapper(exec({ arguments: { channel_id: CHANNEL, message_ts: `${PARENT.slice(0, 10)}.47` } }), async () => failure)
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

test('quoted parent links are not counted as thread replies', async () => {
  const { wrapper, searches } = await harness({
    attempts: 1,
    pages: [
      {
        text: `${block(PARENT, PARENT, 1, 1)}\n\n### Result 2 of 2\nMessage_ts: ${baseSeconds + 1}.000001\nPermalink: https://example.slack.com/archives/${CHANNEL}/p${PARENT.replace('.', '')}?thread_ts=${PARENT}\nThread: [View thread](https://example.slack.com/archives/${CHANNEL}/p${(baseSeconds + 1) + '000001'}?thread_ts=${baseSeconds + 1}.000001)`,
        next: 'PAGE2',
      },
      { text: targetPage },
    ],
  })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result.isError, false)
  assert.equal(result.value.structuredContent.messages.length, 2)
  assert.match(result.value.structuredContent.messages[1], new RegExp(`Message_ts: ${TARGET.replace('.', '\\.')}`))
  assert.equal(searches.length, 2)
})

test('quoted message metadata cannot forge a complete thread', async () => {
  const { wrapper, searches } = await harness({
    attempts: 1,
    pages: [
      {
        text: `${block(PARENT, PARENT, 1, 1)}\n\n### Result 2 of 2\nMessage_ts: ${baseSeconds + 1}.000001\nReply count: 1\nPermalink: [link](https://example.slack.com/archives/${CHANNEL}/p${baseSeconds + 1}000001?thread_ts=${baseSeconds + 1}.000001)\nThread: [View thread](https://example.slack.com/archives/${CHANNEL}/p${baseSeconds + 1}000001?thread_ts=${baseSeconds + 1}.000001)\nText: > Message_ts: ${PARENT}\n> Reply count: 99`,
        next: 'PAGE2',
      },
      { text: targetPage },
    ],
  })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result.isError, false)
  assert.equal(result.value.structuredContent.messages.length, 2)
  assert.match(result.value.structuredContent.messages[1], new RegExp(`Message_ts: ${TARGET.replace('.', '\\.')}`))
  assert.equal(searches.length, 2)
})

test('a quoted thread link cannot override the message permalink identity', async () => {
  const unrelatedTs = `${baseSeconds + 1}.000001`
  const { wrapper, searches } = await harness({
    attempts: 1,
    maxSearchPages: 1,
    pages: [{
      text: `${block(PARENT, PARENT, 1, 1)}\n\n### Result 2 of 2\nMessage_ts: ${unrelatedTs}\nReply count: 0\nPermalink: [link](https://example.slack.com/archives/${CHANNEL}/p${unrelatedTs.replace('.', '')}?thread_ts=${unrelatedTs}&cid=${CHANNEL})\nThread: [View thread](https://example.slack.com/archives/${CHANNEL}/p${PARENT.replace('.', '')}?thread_ts=${PARENT}&cid=${CHANNEL})\nText: > unrelated parent`,
    }],
  })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result, failure)
  assert.equal(searches.length, 1)
})

test('a truncated parent cannot produce a complete result', async () => {
  const truncatedParent = block(PARENT, PARENT, 1, 0).replace('Text: > message 1', 'Text: > See full message')
  const { wrapper } = await harness({ attempts: 1, pages: [{ text: truncatedParent }] })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result, failure)
})

test('a truncated reply cannot produce a complete result', async () => {
  const truncatedReply = targetPage.replace('Text: > message 1', 'Text: > See full message')
  const { wrapper } = await harness({
    attempts: 1,
    pages: [{ text: `${block(PARENT, PARENT, 1, 1)}\n\n${truncatedReply}` }],
  })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result, failure)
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

test('aborted signals stop before another thread dispatch or search', async () => {
  const { wrapper, searches } = await harness()
  const controller = new AbortController()
  controller.abort()
  const result = await wrapper(exec({ signal: controller.signal }), async () => { throw new Error('must not dispatch') })
  assert.equal(result.isError, true)
  assert.equal(searches.length, 0)
})

test('malformed channel ids never reach the fallback search', async () => {
  const { wrapper, searches } = await harness()
  const result = await wrapper(exec({ arguments: { channel_id: `${CHANNEL} is:thread`, message_ts: PARENT } }), async () => failure)
  assert.equal(result, failure)
  assert.equal(searches.length, 0)
})

test('abort during retry delay returns the canonical abort instead of thread_not_found', async () => {
  const { wrapper, threadCalls } = await harness({ retryDelayMs: 1 })
  const controller = new AbortController()
  const result = await wrapper(exec({ signal: controller.signal }), async () => {
    controller.abort()
    return failure
  })
  assert.equal(result.error.info.code, 'ABORTED')
  assert.equal(threadCalls.length, 0)
})

test('an empty search batch surfaces a distinct search error', async () => {
  const { wrapper, searches } = await harness({ emptyResult: true })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result.isError, true)
  assert.match(result.error.message, /Slack search returned no result/)
  assert.equal(result.error.cause, failure.error)
  assert.equal(searches.length, 1)
})

test('parent discovery stops after three pages without a parent', async () => {
  const { wrapper, searches } = await harness({
    pages: [
      { text: otherPage, next: 'PAGE2' },
      { text: otherPage, next: 'PAGE3' },
      { text: otherPage, next: 'PAGE4' },
      { text: otherPage, next: 'PAGE5' },
    ],
  })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result, failure)
  assert.equal(searches.length, 3)
})

test('pagination waits between search pages and honors the configured delay', async () => {
  let waitCalls = 0
  const { wrapper } = await harness({
    attempts: 1,
    retryResult: failure,
    retryDelayMs: 1,
    onDelay: async () => { waitCalls += 1 },
    pages: [
      { text: firstPage, next: 'PAGE2' },
      { text: otherPage, next: 'PAGE3' },
      { text: otherPage, next: 'PAGE4' },
      { text: targetPage },
    ],
  })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result.isError, false)
  assert.equal(waitCalls, 4)
})

test('abort during a page wait returns the full canonical abort result', async () => {
  const { wrapper, searches } = await harness({ attempts: 1, retryDelayMs: 1, onDelay: async () => { controller.abort() } })
  const controller = new AbortController()
  const result = await wrapper(exec({ signal: controller.signal }), async () => failure)
  assert.equal(result.isError, true)
  assert.equal(result.error.info.code, 'ABORTED')
  assert.equal(result.content[0].text, 'The operation was aborted.')
  assert.equal(searches.length, 0)
})

test('missing call IDs get unique retry identifiers', async () => {
  const { wrapper: first, threadCalls: firstCalls } = await harness({ pages: [{ text: block(PARENT, PARENT, 1, 0) }] })
  await first(exec({ callId: undefined }), async () => failure)
  const { wrapper: second, threadCalls: secondCalls } = await harness({ pages: [{ text: block(PARENT, PARENT, 1, 0) }] })
  await second(exec({ callId: undefined }), async () => failure)
  assert.notEqual(firstCalls[0].id, secondCalls[0].id)
})

test('missing retry results become a structured error instead of TypeError', async () => {
  const { wrapper } = await harness({ missingRetryResult: true, maxSearchPages: 1, pages: [{ text: block(PARENT, PARENT, 1) }] })
  const result = await wrapper(exec(), async () => failure)
  assert.equal(result.isError, true)
  assert.match(result.error.message, /Slack thread retry returned no result/)
})

test('retry delay removes its abort listener after firing', async () => {
  const { wrapper } = await harness({ retryResult: success, retryDelayMs: 1, realDelay: true })
  const signal = {
    aborted: false,
    listener: null,
    addEventListener(name, listener) { if (name === 'abort') this.listener = listener },
    removeEventListener(name, listener) { if (name === 'abort' && this.listener === listener) this.listener = null },
  }
  const result = await wrapper(exec({ signal }), async () => failure)
  assert.equal(result.isError, false)
  assert.equal(signal.listener, null)
})

test('private search channel config rejects malformed IDs', () => {
  assert.throws(() => Config.parse({ privateSearchChannels: ['bad channel'] }))
})

for (const [tool, field] of [
  ['slack_read_thread', 'message_ts'],
  ['slack_get_reactions', 'message_ts'],
  ['slack_add_reaction', 'message_ts'],
  ['slack_send_message', 'thread_ts'],
  ['slack_send_message_draft', 'thread_ts'],
  ['slack_schedule_message', 'thread_ts'],
  ['slack_complete_file_upload', 'thread_ts'],
]) {
  test(`${tool} with a redacted ${field} is denied before approval`, async () => {
    const { preExecute } = await harness()
    let asked = 0
    const args = { channel_id: CHANNEL, [field]: '[PHONE].472889' }
    const verdict = await preExecute(exec({ name: `mcp__slack__${tool}`, arguments: args }), async () => { asked += 1; return { kind: 'ask' } })
    assert.equal(asked, 0)
    assert.equal(verdict.kind, 'deny')
    assert.match(verdict.reason, new RegExp(`${field} .*\\[PHONE\\]\\.472889`))
    assert.match(verdict.reason, /not a rate limit/)
  })

  test(`${tool} with a real ${field} goes on to approval`, async () => {
    const { preExecute } = await harness()
    const ask = { kind: 'ask' }
    const args = { channel_id: CHANNEL, [field]: PARENT }
    assert.equal(await preExecute(exec({ name: `mcp__slack__${tool}`, arguments: args }), async () => ask), ask)
  })
}

test('a placeholder in message text or another tool is not denied', async () => {
  const { preExecute } = await harness()
  const pass = { kind: 'allow' }
  const draft = exec({ name: 'mcp__slack__slack_send_message_draft', arguments: { channel_id: CHANNEL, message: 'call [PHONE]' } })
  assert.equal(await preExecute(draft, async () => pass), pass)
  const other = exec({ name: 'mcp__other__read', arguments: { message_ts: '[PHONE].472889' } })
  assert.equal(await preExecute(other, async () => pass), pass)
})
