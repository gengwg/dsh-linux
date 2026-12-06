import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GitLabProvider } from '../src/forge-gitlab.js'

const P = 'group%2Fsub%2Fapp'
const MR = {
  iid: 7, title: 'Fix login retry', state: 'opened', draft: false, web_url: 'https://gitlab.com/group/sub/app/-/merge_requests/7',
  author: { username: 'alice' }, source_branch: 'fix-login', target_branch: 'main', sha: 'abc123',
  diff_refs: { base_sha: 'base000' }, has_conflicts: false, detailed_merge_status: 'mergeable',
  head_pipeline: { id: 42 }, reviewers: [{ username: 'bob', avatar_url: null }, { username: 'carol', avatar_url: null }],
  updated_at: '2026-12-01T00:00:00Z', closed_at: null, merged_at: null,
}
const API = {
  [`projects/${P}/merge_requests/7`]: MR,
  [`projects/${P}/pipelines/42/jobs?per_page=100`]: [
    { name: 'lint', stage: 'test', status: 'success', web_url: 'u1', started_at: 's', finished_at: 'f' },
    { name: 'flaky', stage: 'test', status: 'failed', allow_failure: true, web_url: 'u2' },
    { name: 'deploy', stage: 'deploy', status: 'manual', web_url: 'u3' },
    { name: 'e2e', stage: 'test', status: 'running', web_url: 'u4' },
  ],
  [`projects/${P}/merge_requests/7/approvals`]: { approved: true, approvals_left: 0, approved_by: [{ user: { username: 'bob' } }, { user: { username: 'dave' } }] },
  [`projects/${P}/merge_requests/7/discussions?per_page=100`]: [
    { notes: [{ resolvable: true, resolved: false }] },
    { notes: [{ resolvable: true, resolved: true }] },
    { notes: [{ resolvable: false }] },
  ],
  [`projects/${P}/merge_requests/7/diffs?per_page=100`]: [{ diff: '@@ -1,2 +1,3 @@\n-old\n+new\n+more\n ctx\n' }],
  [`projects/${P}`]: { default_branch: 'main' },
  [`projects/${P}/merge_requests?state=opened&source_branch=fix-login&per_page=100`]: [
    { iid: 7, source_project_id: 1, target_project_id: 1 },
    { iid: 8, source_project_id: 99, target_project_id: 1 },
  ],
}

function fakeGlab(api = API, calls = []) {
  return async (args) => {
    calls.push(args)
    if (args[0] === 'auth') return { code: 0, stdout: '', stderr: '' }
    const path = args[3]
    if (path in api) return { code: 0, stdout: typeof api[path] === 'string' ? api[path] : JSON.stringify(api[path]), stderr: '' }
    return { code: 1, stdout: '', stderr: 'glab: 404 Not Found' }
  }
}

const provider = (run = fakeGlab()) => new GitLabProvider(run, ['gitlab.com'])
const repo = { forge: 'gitlab', host: 'gitlab.com', owner: 'group/sub', name: 'app' }
const ref = { repository: repo, number: 7 }

test('remotes and merge request URLs map to the repository, nested groups included', () => {
  const p = provider()
  for (const url of ['https://gitlab.com/group/sub/app.git', 'git@gitlab.com:group/sub/app.git', 'ssh://git@gitlab.com:22/group/sub/app', 'https://oauth2:tok@gitlab.com/group/sub/app/']) {
    assert.deepEqual(p.repositoryFromRemote(url), repo, url)
  }
  assert.equal(p.repositoryFromRemote('git@github.com:group/app.git'), undefined)
  assert.equal(p.repositoryFromRemote('https://gitlab.com/onlyone'), undefined)
  assert.deepEqual(p.changeRequestFromUrl('https://gitlab.com/group/sub/app/-/merge_requests/7/diffs'), ref)
  assert.equal(p.changeRequestFromUrl('https://gitlab.com/group/sub/app/-/issues/7'), undefined)
  assert.equal(p.changeRequestUrl(ref), 'https://gitlab.com/group/sub/app/-/merge_requests/7')
  assert.equal(p.fileUrl(ref, 'abc', 'dir/a b.js'), 'https://gitlab.com/group/sub/app/-/blob/abc/dir/a%20b.js')
})

test('a merge request becomes a snapshot: state, pipeline jobs, approvals, threads, line counts', async () => {
  const snap = await provider().fetchChecks(ref, AbortSignal.timeout(5000))
  assert.equal(snap.state, 'open')
  assert.equal(snap.headSha, 'abc123')
  assert.equal(snap.baseSha, 'base000')
  assert.deepEqual(snap.checks.map((c) => [c.name, c.state]), [['lint', 'success'], ['flaky', 'neutral'], ['deploy', 'neutral'], ['e2e', 'pending']])
  assert.equal(snap.checksRollup, 'pending')
  assert.equal(snap.reviewDecision, 'approved')
  assert.deepEqual(snap.reviewers.map((r) => [r.login, r.requested, r.verdict]), [['bob', false, 'approved'], ['carol', true, null], ['dave', false, 'approved']])
  assert.equal(snap.unresolvedThreads, 1)
  assert.deepEqual([snap.additions, snap.deletions], [2, 1])
  assert.equal(snap.mergeability, 'mergeable')
  // Read-only: the panel must not offer to merge or update the branch.
  assert.deepEqual([snap.mergeReady, snap.mergeMethods, snap.branchUpdates, snap.canRerunChecks, snap.canRequestReviews], [false, [], [], false, false])
})

test('merged and closed states, and a failed job fails the rollup', async () => {
  const api = { ...API, [`projects/${P}/merge_requests/7`]: { ...MR, state: 'merged', merged_at: 'm' } }
  api[`projects/${P}/pipelines/42/jobs?per_page=100`] = [{ name: 'test', status: 'failed' }]
  const snap = await provider(fakeGlab(api)).fetchChecks(ref, AbortSignal.timeout(5000))
  assert.equal(snap.state, 'merged')
  assert.equal(snap.closedAt, 'm')
  assert.equal(snap.checksRollup, 'failure')
})

test("a fork's pipeline is read from the fork, and an unreadable pipeline only drops the checks", async () => {
  const api = { ...API, [`projects/${P}/merge_requests/7`]: { ...MR, head_pipeline: { id: 42, project_id: 555 } } }
  api['projects/555/pipelines/42/jobs?per_page=100'] = [{ name: 'fork-job', status: 'success' }]
  assert.deepEqual((await provider(fakeGlab(api)).fetchChecks(ref, AbortSignal.timeout(5000))).checks.map((c) => c.name), ['fork-job'])
  delete api['projects/555/pipelines/42/jobs?per_page=100']
  const snap = await provider(fakeGlab(api)).fetchChecks(ref, AbortSignal.timeout(5000))
  assert.equal(snap.title, 'Fix login retry')
  assert.deepEqual(snap.checks, [])
})

test('fetch reports a missing merge request as not-found and still returns the others', async () => {
  const missing = { repository: repo, number: 99 }
  const result = await provider().fetch([ref, missing], AbortSignal.timeout(5000))
  assert.equal(result.size, 2)
  const values = [...result.values()]
  assert.equal(values[0].title, 'Fix login retry')
  assert.equal(values[1].code, 'not-found')
})

test('findByHead skips forks and the default branch', async () => {
  const p = provider()
  assert.deepEqual(await p.findByHead(repo, 'fix-login', AbortSignal.timeout(5000)), [ref])
  assert.deepEqual(await p.findByHead(repo, 'main', AbortSignal.timeout(5000)), [])
})

test('it never changes a merge request, and a stale diff is refused', async () => {
  const calls = []
  const p = provider(fakeGlab(API, calls))
  assert.equal((await p.markReady(ref)).code, 'failed')
  assert.equal((await p.merge(ref, { method: 'merge', headSha: 'abc123' })).code, 'failed')
  assert.equal((await p.diff(ref, 'older', AbortSignal.timeout(5000))).code, 'stale')
  assert.ok(calls.every((args) => args[0] === 'api' && args.length === 4), 'only plain GET calls through glab api')
})

test('readiness: missing glab, logged out, logged in', async () => {
  const run = (code) => async () => ({ code, stdout: '', stderr: '' })
  assert.equal((await new GitLabProvider(run('ENOENT'), ['gitlab.com']).readiness('gitlab.com')).state, 'unavailable')
  assert.equal((await new GitLabProvider(run(1), ['gitlab.com']).readiness('gitlab.com')).state, 'unauthenticated')
  assert.equal((await new GitLabProvider(run(0), ['gitlab.com']).readiness('gitlab.com')).state, 'ready')
})
