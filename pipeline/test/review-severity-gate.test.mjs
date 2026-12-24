import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { collectBlockingThreads, run, waitForReview } = await import('../../.github/scripts/check-review-severity.mjs')
const YAML = createRequire(new URL('../../runtime/package.json', import.meta.url))('yaml')

const badge = (severity) => `<!-- ocr-50433100996-1-3dc5ebd201840de7 -->\n![bug · ${severity}](https://img.shields.io/badge/bug-${severity}-${({ high: 'red', medium: 'orange', low: 'green' })[severity]})`
const thread = (id, body, isResolved = false) => ({ id, isResolved, comments: { nodes: [{ body }] } })
const response = (nodes, hasNextPage = false, endCursor = null) => ({
  ok: true,
  json: async () => ({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage, endCursor }, nodes } } } } }),
})
const args = (fetchImpl) => ({ owner: 'gengwg', repo: 'dsh-linux', pullNumber: 132, token: 'secret', fetchImpl })

const review = (id, startedAt, status, conclusion = null) =>
  ({ id, name: 'review / review', app: { slug: 'github-actions' }, status, conclusion, started_at: startedAt })
// The REST side of the gate: the PR's head, then the head's check runs, one listing per poll.
function restApi(...listings) {
  const urls = []
  const fetchImpl = async (url, options) => {
    urls.push(url)
    assert.equal(options.headers.authorization, 'Bearer secret')
    if (url.endsWith('/pulls/132')) return { ok: true, json: async () => ({ head: { sha: 'abc123' } }) }
    assert.equal(url, 'https://api.github.com/repos/gengwg/dsh-linux/commits/abc123/check-runs?check_name=review%20%2F%20review&per_page=100')
    return { ok: true, json: async () => ({ check_runs: listings.length > 1 ? listings.shift() : listings[0] }) }
  }
  return { urls, fetchImpl }
}
function clock() {
  let time = 0
  const slept = []
  return { slept, now: () => time, sleep: async (ms) => { slept.push(ms); time += ms } }
}

function mockRun(t, nodes, checkRuns = [review(1, '2026-12-21T18:49:30Z', 'completed', 'success')]) {
  const keys = ['GITHUB_TOKEN', 'GITHUB_REPOSITORY', 'PR_NUMBER', 'REVIEW_SINCE']
  const previous = keys.map((key) => process.env[key])
  process.env.GITHUB_TOKEN = 'secret'
  process.env.GITHUB_REPOSITORY = 'gengwg/dsh-linux'
  process.env.PR_NUMBER = '132'
  process.env.REVIEW_SINCE = '2026-12-21T18:49:20Z'
  t.after(() => {
    for (const [index, key] of keys.entries()) {
      if (previous[index] === undefined) delete process.env[key]
      else process.env[key] = previous[index]
    }
  })
  const rest = restApi(checkRuns)
  t.mock.method(globalThis, 'fetch', async (url, options) => url.endsWith('/graphql') ? response(nodes) : rest.fetchImpl(url, options))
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

test('the gate waits for the review of the current head to finish', async () => {
  const { slept, ...time } = clock()
  const { fetchImpl } = restApi(
    [],
    [review(1, '2026-12-21T18:49:30Z', 'queued')],
    [review(1, '2026-12-21T18:49:30Z', 'in_progress')],
    [review(1, '2026-12-21T18:49:30Z', 'completed', 'success')],
  )
  await waitForReview({ ...args(fetchImpl), ...time, since: '2026-12-21T18:49:20Z' })
  assert.equal(slept.length, 3)
})

test('an earlier or superseded review of the same head does not count as finished', async () => {
  const skipped = review(1, '2026-12-21T18:00:00Z', 'completed', 'skipped') // the PR was a draft then
  const cancelled = review(2, '2026-12-21T18:49:25Z', 'completed', 'cancelled')
  const { slept, ...time } = clock()
  const { fetchImpl } = restApi([skipped], [cancelled, skipped], [review(3, '2026-12-21T18:49:30Z', 'completed', 'success'), cancelled, skipped])
  await waitForReview({ ...args(fetchImpl), ...time, since: '2026-12-21T18:49:20Z' })
  assert.equal(slept.length, 2)
})

test('a skipped review counts as finished and a manual run accepts an earlier one', async () => {
  const { slept, ...time } = clock()
  const { fetchImpl } = restApi([review(1, '2026-12-21T18:49:30Z', 'completed', 'skipped')])
  await waitForReview({ ...args(fetchImpl), ...time, since: '2026-12-21T18:49:20Z' })
  await waitForReview({ ...args(fetchImpl), ...time })
  assert.equal(slept.length, 0)
})

test('a failed review, a missing one and an API error fail closed', async () => {
  const time = clock()
  await assert.rejects(waitForReview({ ...args(restApi([review(1, '2026-12-21T18:49:30Z', 'completed', 'failure')]).fetchImpl), ...time }), /review ended with failure/)
  await assert.rejects(waitForReview({ ...args(restApi([]).fetchImpl), ...time }), /no finished review/)
  await assert.rejects(waitForReview({ ...args(restApi([{ ...review(1, '2026-12-21T18:49:30Z', 'completed', 'success'), app: { slug: 'other' } }]).fetchImpl), ...time }), /no finished review/)
  assert.ok(time.now() >= 2 * 20 * 60_000, 'the wait outlasts the review job\'s own 20 minute cap')
  await assert.rejects(waitForReview({ ...args(async () => ({ ok: false, status: 503 })), ...time }), /503/)
})

test('run does not pass while the review is still missing', async (t) => {
  mockRun(t, [], [review(1, '2026-12-21T18:49:30Z', 'completed', 'failure')])
  t.mock.method(console, 'error', () => {})
  assert.equal(await run(), 1)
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
  assert.equal(gate['timeout-minutes'], 35)
  assert.deepEqual(workflow.permissions, { checks: 'read', contents: 'read', 'pull-requests': 'read' })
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
  assert.equal(runStep.env.REVIEW_SINCE, '${{ github.event.pull_request.updated_at }}')
})

test('the gate waits for the check that ocr-review.yml reports', () => {
  const { jobs } = YAML.parse(readFileSync(new URL('../../.github/workflows/ocr-review.yml', import.meta.url), 'utf8'))
  // GitHub names a called job "<caller job> / <called job>"; the called one is `review` at the pinned revision.
  assert.deepEqual(Object.keys(jobs), ['review'])
  assert.match(jobs.review.uses, /\/ocr-review\.yml@/)
})

test('the dispatched gate runs the default branch script for a named PR', () => {
  const { workflow, checkout, runStep } = gateSteps('review-severity-dispatch.yml')
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
  assert.equal(workflow.on.workflow_dispatch.inputs.pr_number.required, true)
  // Never the dispatched ref: a release branch must not supply its own gate script.
  assert.equal(checkout.with.ref, '${{ github.event.repository.default_branch }}')
  assert.equal(runStep.env.PR_NUMBER, '${{ inputs.pr_number }}')
})
