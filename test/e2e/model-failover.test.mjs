// Provider/model failover through real headless dsh and two local OpenAI-compatible endpoints.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mainAgentRequests, startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, runDsh, vendorEngram, vendorGrafana } from '../support/dsh-env.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-linux-bundle']
const DEFAULT_CODES = ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT']

function provider(name, baseURL, { maxRetries = 0, codes = DEFAULT_CODES } = {}) {
  return `      ${name}:
        apiKeyEnv: MOCK_API_KEY
        api: openai-completions
        baseURL: ${baseURL}
        models:
          - id: mock-model
        retryPolicy:
          mode: normal
          maxRetries: ${maxRetries}
          retryableCodes: [${codes.join(', ')}]
          backoff:
            initialDelayMs: 1
            maxDelayMs: 2
            jitterRatio: 0
`
}

function patch(primaryURL, secondaryURL, { primaryRetries = 0, primaryCodes, secondaryRetries = 0, secondaryCodes, cycle = false } = {}) {
  return `- id: agent-default-model
  config:
    provider: primary
    model: mock-model
- id: agent-loop
  config:
    modelFallbacks:
      primary:
        - provider: secondary
          model: mock-model
${cycle ? `      secondary:
        - provider: primary
          model: mock-model
` : ''}- id: llm-pi-ai
  config:
    providers:
${provider('primary', primaryURL, { maxRetries: primaryRetries, codes: primaryCodes })}${provider('secondary', secondaryURL, { maxRetries: secondaryRetries, codes: secondaryCodes })}`
}

async function scenario(options, body) {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/.git/HEAD': 'ref: refs/heads/main\n' } })
  const primaryLog = join(h.home, 'primary.jsonl')
  const secondaryLog = join(h.home, 'secondary.jsonl')
  const primary = await startMockLlm({ rules: options.primaryRules, log: primaryLog })
  const secondary = await startMockLlm({ rules: options.secondaryRules, log: secondaryLog })
  const requests = (path) => mainAgentRequests((existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean) : []).map(JSON.parse))
  try {
    writeFileSync(join(h.dir, 'cordis.patch.yml'), patch(primary.url, secondary.url, options))
    const run = (args) => runDsh(h, args, {
      cwd: join(h.home, 'proj'),
      env: { DSH_LINUX_ENGRAM: vendorEngram, DSH_LINUX_MCP_GRAFANA: vendorGrafana },
    })
    await body({
      h, primary, secondary, run,
      primaryRequests: () => requests(primaryLog),
      secondaryRequests: () => requests(secondaryLog),
    })
  } finally {
    await Promise.all([primary.close(), secondary.close()])
    h.cleanup()
  }
}

const serverError = [{ when: () => true, reply: { error: { status: 500, message: 'primary unavailable' } } }]

test('transient provider failure retries the primary then falls back', async () => {
  await scenario({
    primaryRetries: 1,
    primaryRules: serverError,
    secondaryRules: [{ when: 'fail over', reply: { text: 'SECONDARY-ONLINE' } }],
  }, async ({ primaryRequests, secondaryRequests, run }) => {
    const result = await run(['fail over'])
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /SECONDARY-ONLINE/)
    assert.equal(primaryRequests().length, 2, 'primary must exhaust its one same-provider retry')
    assert.equal(secondaryRequests().length, 1, 'secondary must serve the successful fallback')
  })
})

test('fallback selection governs the next tool-driven step', async () => {
  await scenario({
    primaryRules: serverError,
    secondaryRules: [
      { when: (_text, _request, calls) => calls === 1, reply: { tool: 'mcp__memory__mem_search', args: { query: 'no-such-memory', all_projects: true } } },
      { when: () => true, reply: { text: 'SECONDARY-NEXT-STEP' } },
    ],
  }, async ({ primaryRequests, secondaryRequests, run }) => {
    const result = await run(['use a tool'])
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /SECONDARY-NEXT-STEP/)
    assert.equal(primaryRequests().length, 1)
    assert.equal(secondaryRequests().length, 2, 'the next step must not return to the failed primary')
  })
})

test('fallback recovers again when resume reapplies the configured default', async () => {
  await scenario({
    primaryRules: serverError,
    secondaryRules: [
      { when: 'fail over', reply: { text: 'SECONDARY-ONLINE' } },
      { when: 'resume now', reply: { text: 'SECONDARY-RESUMED' } },
    ],
  }, async ({ primaryRequests, secondaryRequests, run }) => {
    const first = await run(['--json', 'fail over'])
    assert.equal(first.code, 0, first.stderr)
    const events = first.stdout.trim().split('\n').filter(Boolean).map(JSON.parse)
    const sessionId = events.find((event) => event.type === 'session')?.sessionId
    assert.ok(sessionId, `no session id in ${first.stdout}`)
    const resumed = await run(['--session-id', sessionId, 'resume now'])
    assert.equal(resumed.code, 0, resumed.stderr)
    assert.match(resumed.stdout, /SECONDARY-RESUMED/)
    assert.equal(primaryRequests().length, 2, 'headless resume must retain its existing configured-default precedence')
    assert.equal(secondaryRequests().length, 2, 'resume must retain the fallback selection')
  })
})

test('fallback cycles terminate after each route was tried', async () => {
  await scenario({
    cycle: true,
    primaryRules: serverError,
    secondaryRules: [{ when: () => true, reply: { error: { status: 500, message: 'secondary unavailable' } } }],
  }, async ({ primaryRequests, secondaryRequests, run }) => {
    const result = await run(['fail over'])
    assert.equal(result.code, 1, result.stdout)
    assert.equal(primaryRequests().length, 1, 'primary must not be selected a second time')
    assert.equal(secondaryRequests().length, 1, 'secondary must be tried once')
  })
})

test('partial assistant output is not replayed against the fallback', async () => {
  await scenario({
    primaryCodes: ['STREAM_CLOSED'],
    primaryRules: [{ when: () => true, reply: { streamClose: true, text: 'PARTIAL-OUTPUT' } }],
    secondaryRules: [{ when: () => true, reply: { text: 'MUST-NOT-ANSWER' } }],
  }, async ({ primaryRequests, secondaryRequests, run }) => {
    const result = await run(['partial output'])
    assert.equal(result.code, 1, result.stdout)
    assert.equal(primaryRequests().length, 1)
    assert.equal(secondaryRequests().length, 0, 'a partial attempt must remain failed instead of being replayed')
  })
})

test('non-retryable provider failure does not fall back', async () => {
  await scenario({
    primaryRules: [{ when: () => true, reply: { error: { status: 401, message: 'bad credential', type: 'authentication_error', code: 'invalid_api_key' } } }],
    secondaryRules: [{ when: () => true, reply: { text: 'MUST-NOT-ANSWER' } }],
  }, async ({ primaryRequests, secondaryRequests, run }) => {
    const result = await run(['bad credential'])
    assert.equal(result.code, 1, result.stdout)
    assert.equal(primaryRequests().length, 1)
    assert.equal(secondaryRequests().length, 0, 'authentication failures must surface without changing route')
  })
})
