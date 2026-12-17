import z from '@deepseek-ai/schemastery'

export const name = 'dsh-linux-slack-thread-fallback'
export const inject = ['tools']

export const Config = z.object({
  retryAttempts: z.number().step(1).min(1).max(5).default(3),
  retryDelayMs: z.number().min(0).max(10_000).default(250),
  maxSearchPages: z.number().step(1).min(1).max(100).default(20),
  privateSearchChannels: z.array(z.string()).default([]),
})

const THREAD_TOOL = 'mcp__slack__slack_read_thread'
const PUBLIC_SEARCH = 'mcp__slack__slack_search_public'
const PRIVATE_SEARCH = 'mcp__slack__slack_search_public_and_private'
const ONE_DAY_MS = 86_400_000

function resultText(result) {
  return [
    result?.error?.message,
    ...(result?.content ?? []).map((block) => block?.text ?? ''),
  ].filter(Boolean).join('\n')
}

function isThreadNotFound(result) {
  return result?.isError === true && resultText(result).includes('thread_not_found')
}

function targetFrom(args) {
  if (!args || typeof args !== 'object') return
  const channel = args.channel_id
  const messageTs = args.message_ts
  if (typeof channel !== 'string' || typeof messageTs !== 'string') return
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

function delay(ms, signal) {
  if (ms === 0 || signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

export async function apply(ctx, config, internals = {}) {
  const execute = internals.execute ?? ((input) => ctx.tools.execute(input))
  const wait = internals.delay ?? delay

  async function searchThread(exec, target) {
    const searchName = config.privateSearchChannels.includes(target.channel) ? PRIVATE_SEARCH : PUBLIC_SEARCH
    const afterMs = Number(target.messageTs) * 1000 - ONE_DAY_MS
    if (!Number.isFinite(afterMs)) return { messages: [], complete: false }
    const after = new Date(afterMs).toISOString().slice(0, 10)
    const messages = new Map()
    let expected = 0
    let cursor
    for (let pageNumber = 0; pageNumber < config.maxSearchPages; pageNumber += 1) {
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
      if (!result) return { messages: [], complete: false }
      if (result.isError) return result
      const page = searchPageValue(result)
      for (const block of page.text.split(/(?=^### Result \d+ of \d+$)/m)) {
        const isParent = block.includes(`Message_ts: ${target.messageTs}`)
        const timestamp = block.match(/Message_ts: (\d{10}\.\d{6})/)?.[1]
        if ((isParent || block.includes(`thread_ts=${target.messageTs}`)) && timestamp && !messages.has(timestamp)) {
          messages.set(timestamp, block)
          if (isParent) {
            const replyCount = block.match(/Reply count: (\d+)/)?.[1]
            if (replyCount !== undefined) expected = Number(replyCount) + 1
          }
        }
      }
      if (expected > 0 && messages.size >= expected) return { messages: [...messages.values()], complete: true }
      const next = String(page.pagination ?? '').match(/cursor `([^`]+)`/)?.[1]
      if (!next || next === cursor) break
      cursor = next
    }
    return { messages: [...messages.values()], complete: expected > 0 && messages.size >= expected }
  }

  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== THREAD_TOOL) return next()
    let lastFailure
    for (let attempt = 0; attempt < config.retryAttempts; attempt += 1) {
      const result = await next()
      if (!result.isError) return result
      if (!isThreadNotFound(result)) return result
      lastFailure = result
      if (attempt + 1 < config.retryAttempts) await wait(config.retryDelayMs, exec.signal)
    }
    const target = targetFrom(exec.arguments)
    if (!target) return lastFailure
    const fallback = await searchThread(exec, target)
    if (fallback.isError) return fallback
    if (!fallback.complete) return lastFailure
    return {
      isError: false,
      value: {
        content: [{ type: 'text', text: fallback.messages.join('\n\n---\n\n') }],
        structuredContent: { messages: fallback.messages, complete: true },
      },
    }
  })
}
