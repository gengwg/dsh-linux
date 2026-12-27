import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const runtimeRequire = createRequire(new URL('../../runtime/package.json', import.meta.url))
const { apply: applyDefaultRetry } = await import(pathToFileURL(runtimeRequire.resolve('@deepseek-ai/dsh-llm-retry')).href)
const DEFAULT_CODES = ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT']
const basePolicy = {
  mode: 'normal', maxRetries: 2, retryableCodes: DEFAULT_CODES,
  initialDelayMs: 1, maxDelayMs: 2, jitterRatio: 0,
}
const baseConfig = {
  maxRetries: 2,
  maxElapsedMs: 1000,
  backoff: { initialDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 },
  excludedProviders: ['ollama'],
}

async function createHarness({ config = baseConfig, policy = basePolicy, provider = 'openrouter', now = () => Date.now() } = {}) {
  const plugin = await import('../src/network-retry.js').catch(() => ({}))
  assert.equal(typeof plugin.apply, 'function', 'network-retry.js must export apply')
  const listeners = []
  const projections = new Map()
  const effects = []
  const events = []
  const abort = new AbortController()
  const session = {
    append(type, data) {
      const event = { type, data, time: now(), seq: events.length + 1 }
      events.push(event)
      for (const definition of projections.values()) {
        definition.state = definition.apply(definition.state, event)
      }
      return event
    },
  }
  const ctx = {
    sessionProjections: {
      async register(definition) {
        definition.state = definition.init()
        projections.set(definition.key, definition)
        return { stateOf: () => definition.state }
      },
    },
    on(event, listener) {
      assert.equal(event, 'agent/request-finish')
      listeners.push(listener)
      return () => listeners.splice(listeners.indexOf(listener), 1)
    },
    effect(effect) { effects.push(effect) },
    fiber: { uid: 1 },
    logger: { warn() {} },
  }
  await applyDefaultRetry(ctx, {}, { random: () => 0.5 })
  await plugin.apply(ctx, config, { random: () => 0.5, now })
  const dispatch = async (code) => {
    const payload = {
      agent: { session }, turn: 1, step: 1, config: { provider },
      reason: code === undefined ? { kind: 'end-turn' } : { kind: 'error', failure: { code, message: code } }, retryPolicy: policy, signal: abort.signal,
    }
    const run = (index) => index === listeners.length
      ? Promise.resolve(undefined)
      : listeners[index](payload, () => run(index + 1))
    return run(0)
  }
  return {
    dispatch, events, abort,
    retries: () => events.filter((event) => event.type === 'llm/retry'),
    extensionRetries: () => events.filter((event) => event.type === 'llm/retry' && event.data.policyKey.includes('dsh-linux-network-retry')),
    close: async () => { for (const effect of effects.reverse()) await effect() },
  }
}

test('rate-limit failures retain the downstream retry budget without extension', async () => {
  const h = await createHarness()
  try {
    assert.deepEqual(await h.dispatch('RATE_LIMIT'), { kind: 'retry' })
    assert.deepEqual(await h.dispatch('RATE_LIMIT'), { kind: 'retry' })
    assert.equal(await h.dispatch('RATE_LIMIT'), undefined)
    assert.equal(h.retries().length, 2)
    assert.equal(h.extensionRetries().length, 0)
  } finally { await h.close() }
})

test('network failures continue into a separately bounded extension', async () => {
  const h = await createHarness()
  try {
    for (let attempt = 0; attempt < 4; attempt++) assert.deepEqual(await h.dispatch('TIMEOUT'), { kind: 'retry' })
    assert.equal(await h.dispatch('TIMEOUT'), undefined)
    assert.equal(h.retries().length, 4)
    assert.equal(h.extensionRetries().length, 2)
    assert.equal(h.events.filter((event) => event.type === 'llm/retry-started').length, 4)
  } finally { await h.close() }
})

test('a successful request is never sent again', async () => {
  const h = await createHarness()
  try {
    assert.equal(await h.dispatch(undefined), undefined)
    assert.equal(h.retries().length, 0)
  } finally { await h.close() }
})

test('permanent failures remain terminal', async () => {
  const h = await createHarness()
  try {
    assert.equal(await h.dispatch('INVALID_CREDENTIAL'), undefined)
    assert.equal(h.retries().length, 0)
  } finally { await h.close() }
})

test('a provider code exclusion is not overridden', async () => {
  const h = await createHarness({ policy: { ...basePolicy, retryableCodes: ['RATE_LIMIT'] } })
  try {
    assert.equal(await h.dispatch('TIMEOUT'), undefined)
    assert.equal(h.retries().length, 0)
  } finally { await h.close() }
})

test('a zero provider retry budget disables the extension', async () => {
  const h = await createHarness({ policy: { ...basePolicy, maxRetries: 0 } })
  try {
    assert.equal(await h.dispatch('TIMEOUT'), undefined)
    assert.equal(h.retries().length, 0)
  } finally { await h.close() }
})

test('Ollama exhausts only its downstream budget', async () => {
  const h = await createHarness({ provider: 'ollama' })
  try {
    assert.deepEqual(await h.dispatch('TIMEOUT'), { kind: 'retry' })
    assert.deepEqual(await h.dispatch('TIMEOUT'), { kind: 'retry' })
    assert.equal(await h.dispatch('TIMEOUT'), undefined)
    assert.equal(h.retries().length, 2)
    assert.equal(h.extensionRetries().length, 0)
  } finally { await h.close() }
})

test('the extension stops at its elapsed-time budget', async () => {
  let now = 1000
  const h = await createHarness({ now: () => now })
  try {
    assert.deepEqual(await h.dispatch('TIMEOUT'), { kind: 'retry' })
    assert.deepEqual(await h.dispatch('TIMEOUT'), { kind: 'retry' })
    assert.deepEqual(await h.dispatch('TIMEOUT'), { kind: 'retry' })
    now += 1000
    assert.equal(await h.dispatch('TIMEOUT'), undefined)
    assert.equal(h.extensionRetries().length, 1)
  } finally { await h.close() }
})

test('cancellation stops an extension wait without starting the request', async () => {
  const h = await createHarness({
    config: { ...baseConfig, backoff: { initialDelayMs: 50, maxDelayMs: 50, jitterRatio: 0 } },
  })
  try {
    assert.deepEqual(await h.dispatch('TIMEOUT'), { kind: 'retry' })
    assert.deepEqual(await h.dispatch('TIMEOUT'), { kind: 'retry' })
    const pending = h.dispatch('TIMEOUT')
    for (let turn = 0; turn < 20 && h.extensionRetries().length === 0; turn++) await new Promise(setImmediate)
    const [extension] = h.extensionRetries()
    assert.ok(extension)
    h.abort.abort()
    assert.equal(await pending, undefined)
    assert.equal(h.events.filter((event) => event.type === 'llm/retry-started' && event.data.retryId === extension.data.retryId).length, 0)
  } finally { await h.close() }
})
