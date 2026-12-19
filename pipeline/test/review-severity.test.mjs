import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectBlockingThreads } from '../../.github/scripts/check-review-severity.mjs'

test('severity gate follows pages and ignores resolved or low-severity threads', async () => {
  const pages = [
    {
      nodes: [
        { id: 'resolved', isResolved: true, comments: { nodes: [{ body: '![bug · high](https://img.shields.io)' }] } },
        { id: 'medium', isResolved: false, comments: { nodes: [{ body: '![bug · medium](https://img.shields.io)' }] } },
        { id: 'low', isResolved: false, comments: { nodes: [{ body: '![test · low](https://img.shields.io)' }] } },
      ],
      pageInfo: { hasNextPage: true, endCursor: 'next' },
    },
    {
      nodes: [{ id: 'high', isResolved: false, comments: { nodes: [{ body: '![bug · high](https://img.shields.io)' }] } }],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
  ]
  const fetchImpl = async () => new Response(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: pages.shift() } } } }), { status: 200 })
  assert.deepEqual(await collectBlockingThreads({ owner: 'o', repo: 'r', pullNumber: 128, token: 'token', fetchImpl }), [
    { id: 'medium', severity: 'medium' },
    { id: 'high', severity: 'high' },
  ])
})

test('severity gate ignores a blocking badge quoted in a later reply', async () => {
  const threads = [{
    id: 'quoted',
    isResolved: false,
    comments: { nodes: [
      { body: '![bug · low](https://img.shields.io)' },
      { body: '> ![bug · high](https://img.shields.io)' },
    ] },
  }]
  const fetchImpl = async () => new Response(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
    nodes: threads,
    pageInfo: { hasNextPage: false, endCursor: null },
  } } } } }), { status: 200 })
  assert.deepEqual(await collectBlockingThreads({ owner: 'o', repo: 'r', pullNumber: 128, token: 'token', fetchImpl }), [])
})

test('severity gate translates timeout errors and preserves other fetch failures', async () => {
  const options = { owner: 'o', repo: 'r', pullNumber: 128, token: 'token' }
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
  await assert.rejects(
    collectBlockingThreads({ ...options, fetchImpl: async () => { throw timeout } }),
    /severity-gate: GitHub API request timed out/,
  )
  const failure = new Error('network failed')
  await assert.rejects(
    collectBlockingThreads({ ...options, fetchImpl: async () => { throw failure } }),
    (error) => error === failure,
  )
})

test('severity gate ignores 100 replies to an originating Low finding', async () => {
  const threads = [{
    id: 'full',
    isResolved: false,
    comments: { nodes: [
      { body: '![bug · low](https://img.shields.io)' },
      ...Array.from({ length: 100 }, () => ({ body: 'reply' })),
    ] },
  }]
  let query
  const fetchImpl = async (_url, options) => {
    query = JSON.parse(options.body).query
    return new Response(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
      nodes: threads,
      pageInfo: { hasNextPage: false, endCursor: null },
    } } } } }), { status: 200 })
  }
  assert.deepEqual(await collectBlockingThreads({ owner: 'o', repo: 'r', pullNumber: 128, token: 'token', fetchImpl }), [])
  assert.match(query, /comments\(first: 1\)/)
})
