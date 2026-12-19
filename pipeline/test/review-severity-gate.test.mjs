import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { collectBlockingThreads, run } = await import('../../.github/scripts/check-review-severity.mjs')
const YAML = createRequire(new URL('../../runtime/package.json', import.meta.url))('yaml')

const badge = (severity) => `<!-- fixture -->\n![bug · ${severity}](https://example.invalid/badge)`
const thread = (id, body, isResolved = false) => ({ id, isResolved, comments: { nodes: [{ body }] } })
const response = (nodes, hasNextPage = false, endCursor = null) => ({
  ok: true,
  json: async () => ({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage, endCursor }, nodes } } } } }),
})
const args = (fetchImpl) => ({ owner: 'gengwg', repo: 'dsh-linux', pullNumber: 132, token: 'secret', fetchImpl })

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

test('run reports blocking IDs and returns one', async () => {
  const previous = { token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY, pr: process.env.PR_NUMBER, fetch: globalThis.fetch }
  const errors = []
  const originalError = console.error
  process.env.GITHUB_TOKEN = 'secret'
  process.env.GITHUB_REPOSITORY = 'gengwg/dsh-linux'
  process.env.PR_NUMBER = '132'
  globalThis.fetch = async () => response([thread('high', badge('high'))])
  console.error = (line) => { errors.push(line) }
  try {
    assert.equal(await run(), 1)
    assert.ok(errors.some((line) => String(line).includes('high')))
  } finally {
    console.error = originalError
    globalThis.fetch = previous.fetch
    if (previous.token === undefined) delete process.env.GITHUB_TOKEN
    else process.env.GITHUB_TOKEN = previous.token
    if (previous.repository === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = previous.repository
    if (previous.pr === undefined) delete process.env.PR_NUMBER
    else process.env.PR_NUMBER = previous.pr
  }
})

test('run returns zero for unresolved Low findings', async () => {
  const previous = { token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY, pr: process.env.PR_NUMBER, fetch: globalThis.fetch }
  process.env.GITHUB_TOKEN = 'secret'
  process.env.GITHUB_REPOSITORY = 'gengwg/dsh-linux'
  process.env.PR_NUMBER = '132'
  globalThis.fetch = async () => response([thread('low', badge('low'))])
  try { assert.equal(await run(), 0) } finally {
    globalThis.fetch = previous.fetch
    if (previous.token === undefined) delete process.env.GITHUB_TOKEN
    else process.env.GITHUB_TOKEN = previous.token
    if (previous.repository === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = previous.repository
    if (previous.pr === undefined) delete process.env.PR_NUMBER
    else process.env.PR_NUMBER = previous.pr
  }
})

test('the workflow gates after OCR review with the event token and PR number', () => {
  const workflow = YAML.parse(readFileSync(new URL('../../.github/workflows/ocr-review.yml', import.meta.url), 'utf8'))
  const gate = workflow.jobs['severity-gate']
  assert.ok(gate)
  assert.ok(gate.steps.some((step) => step.uses?.startsWith('actions/checkout@')))
  assert.equal(gate.needs, 'review')
  const runStep = gate.steps.find((step) => step.run)
  assert.equal(runStep.run, 'node .github/scripts/check-review-severity.mjs')
  assert.equal(runStep.env.GITHUB_TOKEN, '${{ secrets.GITHUB_TOKEN }}')
  assert.equal(runStep.env.GITHUB_REPOSITORY, '${{ github.repository }}')
  assert.equal(runStep.env.PR_NUMBER, '${{ github.event.pull_request.number }}')
})
