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
