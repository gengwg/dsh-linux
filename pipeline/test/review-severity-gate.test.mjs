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
const pull = (more = {}) => ({
  draft: false, user: { login: 'gengwg' }, created_at: '2026-12-21T18:00:00Z',
  head: { sha: 'abc123', repo: { full_name: 'gengwg/dsh-linux' } }, ...more,
})
const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const failing = (status) => ({ ok: false, status })
// The REST side of the gate: the PR, then its head's check runs. Each poll takes the next listing; the last one repeats.
function restApi(listings, pr = pull()) {
  let poll = 0
  const fetchImpl = async (url, options) => {
    assert.equal(options.headers.authorization, 'Bearer secret')
    if (url.endsWith('/pulls/132')) return ok(pr)
    assert.equal(url, 'https://api.github.com/repos/gengwg/dsh-linux/commits/abc123/check-runs?check_name=review%20%2F%20review&per_page=100')
    const listing = listings[Math.min(poll++, listings.length - 1)]
    if (listing instanceof Error) throw listing
    return Array.isArray(listing) ? ok({ check_runs: listing }) : listing
  }
  return { fetchImpl }
}
function clock() {
  let time = 0
  const slept = []
  return { slept, now: () => time, sleep: async (ms) => { slept.push(ms); time += ms } }
}

function mockRun(t, nodes, checkRuns = [review(1, '2026-12-21T18:49:30Z', 'completed', 'success')]) {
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
  const rest = restApi([checkRuns])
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

const done = (id, conclusion = 'success', startedAt = '2026-12-21T18:49:30Z') => review(id, startedAt, 'completed', conclusion)
async function wait(listings, pr) {
  const { slept, ...time } = clock()
  await waitForReview({ ...args(restApi(listings, pr).fetchImpl), ...time })
  return slept.length
}

test('the gate waits for the review of the current head to finish', async () => {
  assert.equal(await wait([
    [], [review(1, null, 'queued')], [review(1, '2026-12-21T18:49:30Z', 'in_progress')], [done(1)],
  ]), 3)
  assert.equal(await wait([[done(1)]]), 0, 'a rerun or a later event accepts the finished review of the same head')
})

test('a superseded, outdated or foreign check run does not count as the finished review', async () => {
  const cancelled = done(2, 'cancelled')
  assert.equal(await wait([[cancelled], [done(3), cancelled]]), 1)
  // Another PR from the same branch, closed before this one was opened, was reviewed there and not here.
  const earlier = done(1, 'success', '2026-12-21T17:00:00Z')
  assert.equal(await wait([[earlier], [done(2), earlier]]), 1)
  await assert.rejects(wait([[{ ...done(1), app: { slug: 'other' } }]]), /no finished review/)
})

test('a skipped review is final only where the reviewer never runs', async () => {
  const skipped = done(1, 'skipped')
  assert.equal(await wait([[skipped]], pull({ user: { login: 'dependabot[bot]' } })), 0)
  assert.equal(await wait([[skipped]], pull({ head: { sha: 'abc123', repo: { full_name: 'someone/dsh-linux' } } })), 0)
  assert.equal(await wait([[skipped]], pull({ head: { sha: 'abc123', repo: null } })), 0, 'a deleted fork')
  // Skipped while the PR was a draft; marking it ready starts the real review.
  assert.equal(await wait([[skipped], [done(2), skipped]]), 1)
})

test('a draft fails at once, so its head is not green when it is marked ready', async () => {
  const { slept, ...time } = clock()
  for (const listing of [[done(1, 'skipped')], [done(1)], []]) {
    await assert.rejects(waitForReview({ ...args(restApi([listing], pull({ draft: true })).fetchImpl), ...time }), /draft/)
  }
  assert.equal(slept.length, 0)
})

test('a failed, missing or undated review fails closed', async () => {
  await assert.rejects(wait([[done(1, 'failure')]]), /review ended with failure/)
  await assert.rejects(wait([[done(1, 'success', null)]]), /no start time/)
  const time = clock()
  await assert.rejects(waitForReview({ ...args(restApi([[]]).fetchImpl), ...time }), /no finished review/)
  assert.ok(time.now() >= 20 * 60_000, 'the wait outlasts the review job\'s own 20 minute cap')
})

test('failed API calls count as "not finished yet" until the deadline', async () => {
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
  const broken = ok({ message: 'no check_runs here' })
  assert.equal(await wait([...Array(20).fill(failing(502)), failing(429), timeout, broken, [done(1)]]), 23)
  // The last error is part of the failure, so a lasting one can be told from a review that never ran.
  await assert.rejects(wait([failing(403)]), /no finished review.*HTTP 403/)
  await assert.rejects(wait([timeout]), /no finished review.*timed out/)

  const { fetchImpl } = restApi([[done(1)]])
  const { slept, ...time } = clock()
  let calls = 0
  await waitForReview({ ...args(async (...request) => ++calls === 1 ? failing(503) : fetchImpl(...request)), ...time })
  assert.equal(slept.length, 1, 'reading the pull request itself is retried too')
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
  assert.deepEqual(workflow.concurrency, { group: 'severity-gate-${{ github.event.pull_request.number }}', 'cancel-in-progress': true }, 'a new push ends the wait for the old head')
  assert.equal(checkout.with.ref, '${{ github.event.pull_request.base.sha }}')
  assert.equal(runStep.env.PR_NUMBER, '${{ github.event.pull_request.number }}')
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
