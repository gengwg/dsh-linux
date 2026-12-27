// Extend only network failures after DSH's provider retry policy has finished.
// The downstream policy keeps its own codes and budget; this listener never widens them.
import { randomUUID } from 'node:crypto'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'

export const name = 'dsh-linux-network-retry'
export const inject = ['agents', 'sessionProjections']

export const Config = z.object({
  maxRetries: z.number().step(1).min(0).max(10000).default(720),
  maxElapsedMs: z.number().min(0).max(Number.MAX_SAFE_INTEGER).default(21_600_000),
  backoff: z.object({
    initialDelayMs: z.number().min(Number.MIN_VALUE).max(2_147_483_647).default(5000),
    maxDelayMs: z.number().min(Number.MIN_VALUE).max(2_147_483_647).default(30_000),
    jitterRatio: z.number().min(0).max(1).default(0.2),
  }).default({}),
  excludedProviders: z.array(z.string()).default(['ollama']),
})

const NETWORK_CODES = new Set(['TIMEOUT', 'TRANSPORT'])
const retryStateSchema = zod.record(zod.string(), zod.object({
  retry: zod.number().int().nonnegative(),
  retryId: zod.string(),
  startedAt: zod.number().nonnegative(),
}))

function localDelay(backoff, retry, random) {
  const exponential = Math.min(backoff.initialDelayMs * 2 ** Math.min(retry - 1, 1024), backoff.maxDelayMs)
  return Math.min(exponential * (1 - backoff.jitterRatio + 2 * backoff.jitterRatio * random()), backoff.maxDelayMs)
}

function cancellableDelay(delayMs, signal) {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, delayMs)
    function onAbort() {
      clearTimeout(timer)
      resolve(false)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function apply(ctx, config, internals = {}) {
  const policyKey = JSON.stringify([
    name, config.maxRetries, config.maxElapsedMs,
    config.backoff.initialDelayMs, config.backoff.maxDelayMs, config.backoff.jitterRatio,
  ])
  const projectionReady = ctx.sessionProjections.register({
    key: 'dshLinuxNetworkRetry',
    stateVersion: 1,
    stateSchema: retryStateSchema,
    init: () => ({}),
    apply: (state, event) => {
      if (event.type === 'step/start' || event.type === 'turn/end') return {}
      if (event.type !== 'llm/retry' || event.data.policyKey !== policyKey) return state
      const previous = state[event.data.provider]
      if (previous?.retry === event.data.retry && previous.retryId === event.data.retryId) return state
      return {
        ...state,
        [event.data.provider]: {
          retry: event.data.retry,
          retryId: event.data.retryId,
          startedAt: previous?.startedAt ?? event.time,
        },
      }
    },
  })
  const random = internals.random ?? Math.random
  const now = internals.now ?? Date.now
  const lifetime = new AbortController()
  const active = new Set()

  function track(operation) {
    const tracked = operation.finally(() => active.delete(tracked))
    active.add(tracked)
    return tracked
  }

  async function recover(payload, next) {
    const decision = await next()
    if (decision?.kind === 'retry') return decision

    const { agent, turn, step, config: { provider }, reason, retryPolicy, signal } = payload
    // The hook also runs after successful requests; retrying those would loop.
    if (reason.kind !== 'error' && reason.kind !== 'aborted') return decision
    const { failure } = reason
    if (signal.aborted || lifetime.signal.aborted || ctx.fiber.uid === null) return
    if (config.maxRetries === 0 || config.maxElapsedMs === 0) return
    if (config.excludedProviders.includes(provider) || !NETWORK_CODES.has(failure.code)) return
    if (retryPolicy?.mode !== 'normal' || retryPolicy.maxRetries === 0) return
    if (!retryPolicy.retryableCodes.includes(failure.code)) return

    const projection = await projectionReady
    if (signal.aborted || lifetime.signal.aborted) return
    const previous = projection.stateOf(agent.session)[provider]
    if ((previous?.retry ?? 0) >= config.maxRetries) return
    if (previous && now() - previous.startedAt >= config.maxElapsedMs) return

    const retry = (previous?.retry ?? 0) + 1
    const retryId = previous?.retryId ?? randomUUID()
    const delayMs = localDelay(config.backoff, retry, random)
    const fusedSignal = AbortSignal.any([signal, lifetime.signal])
    agent.session.append('llm/retry', {
      retryId, turn, step, provider, mode: 'normal', policyKey,
      retry, maxRetries: config.maxRetries, delayMs, failure,
    })
    if (!await cancellableDelay(delayMs, fusedSignal)) return
    agent.session.append('llm/retry-started', { retryId, turn, step, retry })
    return { kind: 'retry' }
  }

  const disposeListener = ctx.on('agent/request-finish', (payload, next) => track(recover(payload, next)))
  ctx.effect(() => async () => {
    disposeListener()
    lifetime.abort(new Error('network retry plugin disposed'))
    await Promise.allSettled([...active])
  }, 'network-retry: abort and drain active recovery')
  await projectionReady
}
