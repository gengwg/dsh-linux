import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { collectBlockingThreads, run } = await import('../../.github/scripts/check-review-severity.mjs')
const YAML = createRequire(new URL('../../runtime/package.json', import.meta.url))('yaml')

const badge = (severity) => `<!-- ocr-50433100996-1-3dc5ebd201840de7 -->\n![bug · ${severity}](https://img.shields.io/badge/bug-${severity}-${({ high: 'red', medium: 'orange', low: 'green' })[severity]})`
const thread = (id, body, isResolved = false) => ({ id, isResolved, comments: { nodes: [{ body }] } })
const response = (nodes, hasNextPage = false, endCursor = null) => ({
  ok: true,
  json: async () => ({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage, endCursor }, nodes } } } } }),
})
const args = (fetchImpl) => ({ owner: 'gengwg', repo: 'dsh-linux', pullNumber: 132, token: 'secret', fetchImpl })

function mockRun(t, nodes) {
  const keys = ['GITHUB_TOKEN', 'GITHUB_REPOSITORY', 'PR_NUMBER']
  const previous = keys.map((key) => process.env[key])
  process.env.GITHUB_TOKEN = 'secret'
  process.env.GITHUB_REPOSITORY = 'gengwg/dsh-linux'
  process.env.PR_NUMBER = '132'
  t.after(() => {
    for (const [index, key] of keys.entries()) {
      if (previous[index] === undefined) delete process.env[key]
      else process.env[key] = previous[index]
    }
  })
  t.mock.method(globalThis, 'fetch', async () => response(nodes))
}

test('only unresolved High and Medium badges block', async () => {
  const fetchImpl = async () => response([
    thread('high', badge('high')),
    thread('medium', badge('medium')),
    thread('low', badge('low')),
    thread('resolved', badge('high'), true),
    thread('prose', 'This discusses high and medium severity without a badge'),
  ])
  assert.deepEqual(await collectBlockingThreads(args(fetchImpl)), [
    { id: 'high', severity: 'high' },
    { id: 'medium', severity: 'medium' },
  ])
})

test('pagination reads every thread once and forwards auth and cursor', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    if (calls.length === 1) return response([thread('first', badge('low'))], true, 'next-page')
    return response([thread('second', badge('high')), thread('second', badge('high'))])
  }
  assert.deepEqual(await collectBlockingThreads(args(fetchImpl)), [{ id: 'second', severity: 'high' }])
  assert.equal(calls.length, 2)
  const variables = calls.map((call) => JSON.parse(call.options.body).variables)
  assert.deepEqual(variables[0], { owner: 'gengwg', repo: 'dsh-linux', pullNumber: 132, cursor: null })
  assert.deepEqual(variables[1], { owner: 'gengwg', repo: 'dsh-linux', pullNumber: 132, cursor: 'next-page' })
  for (const call of calls) assert.equal(call.options.headers.authorization, 'Bearer secret')
})

test('a repeated pagination cursor fails instead of hanging', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls++
    if (calls > 2) throw new Error('fetch called after repeated cursor')
    return response([thread('low', badge('low'))], true, 'same-cursor')
  }
  await assert.rejects(collectBlockingThreads(args(fetchImpl)), /pagination cursor repeated/)
  assert.equal(calls, 2)
})

test('a multi-page cursor cycle fails instead of hanging', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls++
    if (calls > 3) throw new Error('fetch called after cursor cycle')
    return response([thread('low', badge('low'))], true, calls === 1 ? 'cursor-a' : calls === 2 ? 'cursor-b' : 'cursor-a')
  }
  await assert.rejects(collectBlockingThreads(args(fetchImpl)), /pagination cursor cycle detected/)
  assert.equal(calls, 3)
})

test('HTTP, GraphQL and missing-PR errors fail closed', async () => {
  await assert.rejects(collectBlockingThreads(args(async () => ({ ok: false, status: 503, json: async () => ({}) }))), /503/)
  await assert.rejects(collectBlockingThreads(args(async () => ({
    ok: true,
    json: async () => ({ errors: [{ message: 'review unavailable' }] }),
  }))), /review unavailable/)
  await assert.rejects(collectBlockingThreads(args(async () => ({
    ok: true,
    json: async () => ({ data: { repository: { pullRequest: null } } }),
  }))), /pull request/i)
})

test('run reports blocking IDs and returns one', async (t) => {
  mockRun(t, [thread('high', badge('high'))])
  const errors = t.mock.method(console, 'error', () => {})
  assert.equal(await run(), 1)
  assert.ok(errors.mock.calls.some((call) => String(call.arguments[0]).includes('high')))
})

test('run returns zero for unresolved Low findings', async (t) => {
  mockRun(t, [thread('low', badge('low'))])
  assert.equal(await run(), 0)
})

const gateSteps = (file) => {
  const workflow = YAML.parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'))
  const gate = workflow.jobs['severity-gate']
  assert.ok(gate, `${file}: the job keeps the required check name`)
  assert.equal(gate['timeout-minutes'], 10)
  assert.deepEqual(workflow.permissions, { contents: 'read', 'pull-requests': 'read' })
  const checkout = gate.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
  const runStep = gate.steps.find((step) => step.run)
  assert.ok(gate.steps.indexOf(checkout) < gate.steps.indexOf(runStep))
  assert.equal(checkout.with['persist-credentials'], false)
  assert.equal(runStep.run, 'node .github/scripts/check-review-severity.mjs')
  assert.equal(runStep.env.GITHUB_TOKEN, '${{ secrets.GITHUB_TOKEN }}')
  assert.equal(runStep.env.GITHUB_REPOSITORY, '${{ github.repository }}')
  return { workflow, checkout, runStep }
}

test('the pull request gate uses trusted base code with read-only credentials', () => {
  const { workflow, checkout, runStep } = gateSteps('review-severity.yml')
  assert.deepEqual(workflow.on, { pull_request_target: { types: ['opened', 'synchronize', 'reopened', 'ready_for_review'] } })
  assert.equal(checkout.with.ref, '${{ github.event.pull_request.base.sha }}')
  assert.equal(runStep.env.PR_NUMBER, '${{ github.event.pull_request.number }}')
})

test('the dispatched gate runs the default branch script for a named PR', () => {
  const { workflow, checkout, runStep } = gateSteps('review-severity-dispatch.yml')
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
  assert.equal(workflow.on.workflow_dispatch.inputs.pr_number.required, true)
  // Never the dispatched ref: a release branch must not supply its own gate script.
  assert.equal(checkout.with.ref, '${{ github.event.repository.default_branch }}')
  assert.equal(runStep.env.PR_NUMBER, '${{ inputs.pr_number }}')
})
