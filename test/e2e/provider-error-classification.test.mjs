// Guardrail and budget/quota failures through real headless dsh and a local OpenAI-compatible endpoint.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mainAgentRequests, startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch, runDsh, vendorEngram, vendorGrafana } from '../support/dsh-env.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-linux-bundle']

async function runGuardrail(message, metadata) {
  const h = makeHome({ bundles: BUNDLES })
  const log = join(h.home, 'requests.jsonl')
  let llm
  try {
    llm = await startMockLlm({ rules: [{ when: () => true, reply: { error: { status: 403, message, code: 403, metadata } } }], log })
    writeFileSync(join(h.dir, 'cordis.patch.yml'), mockProviderPatch(llm.url))
    const result = await runDsh(h, ['--json', 'trigger guardrail'], {
      env: {
        DSH_LINUX_ENGRAM: vendorEngram,
        DSH_LINUX_ENGRAM_BIN: vendorEngram,
        DSH_LINUX_MCP_GRAFANA: vendorGrafana,
        DSH_LINUX_MCP_GRAFANA_BIN: vendorGrafana,
      },
    })
    assert.equal(result.code, 1, result.stderr)
    const events = result.stdout.trim().split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line) } catch { throw new Error(`non-JSON stdout line: ${line}\nfull stdout:\n${result.stdout}`) }
    })
    const final = events.find((event) => event.type === 'final')
    assert.ok(final, `no final event in stdout:\n${result.stdout}`)
    const requests = mainAgentRequests(readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse))
    return { final, requestCount: requests.length }
  } finally {
    await llm?.close()
    h.cleanup()
  }
}

test('content-filter 403 preserves its message as a non-retryable invalid request', async () => {
  const message = 'Request blocked by content filter: Content filter redaction would produce invalid tool call arguments'
  const { final, requestCount } = await runGuardrail(message)
  assert.equal(final.reason.error.code, 'INVALID_REQUEST')
  assert.match(final.reason.error.message, /Content filter redaction would produce invalid tool call arguments/)
  assert.equal(requestCount, 1, 'the rejected request must not be retried')
})

test('OpenRouter budget 403 is a non-retryable quota failure', async () => {
  const message = 'Org member budget limit exceeded (daily limit). Contact your org admin. $1.01 of $1.00 used; resets 2030-01-01T00:00:00.000Z.'
  const { final, requestCount } = await runGuardrail(message)
  assert.equal(final.reason.error.code, 'QUOTA')
  assert.match(final.reason.error.message, /Org member budget limit exceeded/)
  assert.equal(requestCount, 1, 'the exhausted budget must not be retried')
})

test('OpenRouter workspace budget 403 is a non-retryable quota failure', async () => {
  const message = 'Workspace monthly budget of $100.00 exceeded. Contact your org admin. $100.01 of $100.00 used; resets 2030-01-01T00:00:00.000Z.'
  const { final, requestCount } = await runGuardrail(message, { limit_source: 'openrouter_workspace_budget', scope: 'workspace' })
  assert.equal(final.reason.error.code, 'QUOTA')
  assert.match(final.reason.error.message, /Workspace monthly budget/)
  assert.equal(requestCount, 1, 'the exhausted budget must not be retried')
})
