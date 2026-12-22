import z from '@deepseek-ai/schemastery'
import { randomUUID } from 'node:crypto'

const CHANNEL_ID_PATTERN = /^[CGD][A-Z0-9]+$/

export const name = 'dsh-linux-slack-thread-fallback'
export const inject = ['tools']

export const Config = z.object({
  retryAttempts: z.number().step(1).min(1).max(5).default(3),
  retryDelayMs: z.number().min(0).max(10_000).default(250),
  maxSearchPages: z.number().step(1).min(1).max(100).default(20),
  privateSearchChannels: z.array(z.string().pattern(CHANNEL_ID_PATTERN)).default([]),
})

const THREAD_TOOL = 'mcp__slack__slack_read_thread'
const PUBLIC_SEARCH = 'mcp__slack__slack_search_public'
const PRIVATE_SEARCH = 'mcp__slack__slack_search_public_and_private'
// A provider-side filter can show the model `[PHONE].123456` in place of a message ID.
const MASKED_ID = /^\[[A-Z][A-Z0-9_ -]*\](?:\.\d+)?$/
const ID_FIELDS = {
  message_ts: ['read_thread', 'get_reactions', 'add_reaction'],
  thread_ts: ['send_message', 'send_message_draft', 'schedule_message', 'complete_file_upload'],
}
const ONE_DAY_MS = 86_400_000

function resultText(result) {
  return [
    result?.error?.message,
    ...(result?.content ?? []).map((block) => block?.text ?? ''),
  ].filter(Boolean).join('\n')
}

function hasTruncationMarker(block) {
  return /(?:^|\s)(?:See full message|…|\.\.\.)(?=\s|$)/m.test(block)
    || /\b(?:truncated|truncation|truncating)\b/i.test(block)
}

function isThreadNotFound(result) {
  return result?.isError === true && resultText(result).includes('thread_not_found')
}

function targetFrom(args) {
  if (!args || typeof args !== 'object') return
  const channel = args.channel_id
  const messageTs = args.message_ts
  if (typeof channel !== 'string' || typeof messageTs !== 'string') return
  if (!CHANNEL_ID_PATTERN.test(channel)) return
  if (!/^\d{10}\.\d{6}$/.test(messageTs)) return
  return { channel, messageTs }
}

function searchPageValue(result) {
  const value = result?.value
  const structured = value?.structuredContent
  const text = structured?.results ?? value?.results
  return {
    text: text ?? (result?.content ?? []).map((block) => block?.text ?? '').filter(Boolean).join('\n'),
    pagination: structured?.pagination_info ?? value?.pagination_info,
  }
}

function maskedIdReason(name, args) {
  const field = Object.keys(ID_FIELDS).find((key) => (
    ID_FIELDS[key].some((tool) => name === `mcp__slack__slack_${tool}`) && MASKED_ID.test(args?.[key])
  ))
  if (!field) return
  return `${field} is the placeholder ${args[field]}, not a Slack message ID, so the call was not sent. `
    + 'A content filter hid the ID from you; this is not a rate limit, and reading the message again returns the same placeholder. '
    + 'Do not retry. Tell the user which thread you need and ask them to do this step.'
}

function delay(ms, signal) {
  if (ms === 0 || signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    let timer
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function abortedResult() {
  return {
    isError: true,
    error: { message: 'The operation was aborted.', info: { name: 'AbortError', code: 'ABORTED' } },
    content: [{ type: 'text', text: 'The operation was aborted.' }],
  }
}

export async function apply(ctx, config, internals = {}) {
  // Execute through DSH so downstream authorization, approval, and timeout wrappers still gate search.
  const execute = internals.execute ?? ((input) => ctx.tools.execute(input))
  const wait = internals.delay ?? delay
  // Fresh dispatches skip only this wrapper; downstream timeout and policy wrappers still run.
  const retryCallIds = new Set()

  async function searchThread(exec, target, originalFailure) {
    // Public-and-private search is restricted to explicitly allowlisted channels.
    const searchName = config.privateSearchChannels.includes(target.channel) ? PRIVATE_SEARCH : PUBLIC_SEARCH
    const afterMs = Number(target.messageTs) * 1000 - ONE_DAY_MS
    if (!Number.isFinite(afterMs)) return { messages: [], complete: false }
    // Include the parent's day and every later reply; there is deliberately no end bound.
    const after = new Date(afterMs).toISOString().slice(0, 10)
    const messages = new Map()
    let expected = 0
    let cursor
    for (let pageNumber = 0; pageNumber < config.maxSearchPages; pageNumber += 1) {
      await wait(config.retryDelayMs, exec.signal)
      if (exec.signal.aborted) return { error: abortedResult() }
      const args = {
        keywords: [],
        filters: `in:<#${target.channel}> is:thread after:${after}`,
        natural_language_query: '',
        limit: 20,
        sort: 'timestamp',
        sort_dir: 'asc',
        response_format: 'detailed',
        include_context: false,
        ...(cursor ? { cursor } : {}),
      }
      const batch = await execute({
        calls: [{
          type: 'tool-call',
          id: `slack-thread-fallback-${exec.callId ?? 'call'}-${pageNumber + 1}`,
          name: searchName,
          arguments: JSON.stringify(args),
        }],
        agent: exec.agent,
        signal: exec.signal,
      })
      const result = batch.results[0]?.result
      if (!result) {
        return {
          error: {
            isError: true,
            error: { message: 'Slack search returned no result', cause: originalFailure?.error },
            content: [{ type: 'text', text: 'Slack search returned no result' }],
          },
        }
      }
      if (result.isError) return { error: result }
      const page = searchPageValue(result)
      for (const block of page.text.split(/(?=^### Result \d+ of \d+$)/m)) {
        const timestamp = block.match(/^Message_ts: (\d{10}\.\d{6})$/m)?.[1]
        const permalink = block.match(/^Permalink:.*\/archives\/([^/]+)\/p(\d{16})(?:[?)\s]|$)/m)
        const permalinkThreadTs = block.match(/^Permalink:.*[?&]thread_ts=(\d{10}\.\d{6})(?:[)&\s]|$)/m)?.[1]
        const selfIdentity = permalink?.[1] === target.channel && permalink[2] === timestamp?.replace('.', '')
        const isParent = selfIdentity && timestamp === target.messageTs
          && (permalinkThreadTs === undefined || permalinkThreadTs === target.messageTs)
        if (selfIdentity && (isParent || permalinkThreadTs === target.messageTs) && timestamp && !messages.has(timestamp)) {
          if (hasTruncationMarker(block)) return { messages: [], complete: false }
          messages.set(timestamp, block)
          if (isParent) {
            const replyCount = block.match(/^Reply count: (\d+)$/m)?.[1]
            if (replyCount !== undefined) expected = Number(replyCount) + 1
          }
        }
      }
      if (expected > 0 && messages.size >= expected) return { messages: [...messages.values()], complete: true }
      if (expected === 0 && pageNumber >= 2) {
        ctx.logger?.warn?.('slack-thread-fallback: parent was not found within the first three search pages')
        break
      }
      const next = String(page.pagination ?? '').match(/cursor `([^`]+)`/)?.[1]
      if (!next || next === cursor) {
        ctx.logger?.warn?.('slack-thread-fallback: search pagination ended before the thread was complete')
        break
      }
      cursor = next
    }
    return { messages: [...messages.values()], complete: expected > 0 && messages.size >= expected }
  }

  // First in pre-execute, so the user is never asked to approve a call that cannot work.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const reason = maskedIdReason(exec.name, exec.arguments)
    return reason ? { kind: 'deny', reason } : next()
  }, { prepend: true })

  ctx.on('tools/execute', async (exec, next) => {
    if (retryCallIds.has(exec.callId)) return next()
    if (exec.name !== THREAD_TOOL) return next()
    let lastFailure
    for (let attempt = 0; attempt < config.retryAttempts; attempt += 1) {
      if (exec.signal?.aborted) return abortedResult()
      let result
      if (attempt === 0) {
        result = await next()
      } else {
        const callId = `slack-thread-retry-${exec.callId ?? randomUUID()}-${attempt}`
        retryCallIds.add(callId)
        try {
          result = (await execute({
            calls: [{
              type: 'tool-call',
              id: callId,
              name: THREAD_TOOL,
              arguments: JSON.stringify(exec.arguments),
            }],
            agent: exec.agent,
            signal: exec.signal,
          })).results[0]?.result
        } finally {
          retryCallIds.delete(callId)
        }
      }
      if (!result) {
        return {
          isError: true,
          error: { message: 'Slack thread retry returned no result' },
          content: [{ type: 'text', text: 'Slack thread retry returned no result' }],
        }
      }
      if (!result.isError) return result
      if (!isThreadNotFound(result)) return result
      lastFailure ??= result
      if (attempt + 1 < config.retryAttempts) await wait(config.retryDelayMs, exec.signal)
      if (exec.signal?.aborted) return abortedResult()
    }
    const target = targetFrom(exec.arguments)
    if (!target) return lastFailure
    const fallback = await searchThread(exec, target, lastFailure)
    if (fallback.error) return fallback.error
    if (!fallback.complete) {
      ctx.logger?.warn?.('slack-thread-fallback: search returned an incomplete thread')
      return lastFailure
    }
    return {
      isError: false,
      value: {
        content: [{ type: 'text', text: fallback.messages.join('\n\n---\n\n') }],
        structuredContent: { messages: fallback.messages, complete: true },
      },
    }
  })
}
