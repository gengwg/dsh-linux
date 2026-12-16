import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { headQuery, checkGitHub, checkGitLab, checkModel, checkGrafana, reviewedCheckout } from '../live-check.mjs'

const QUERY = 'query($owner: String!, $name: String!, $branch: String!) {\n  repository(owner: $owner, name: $name) {\n    defaultBranchRef { name }\n    pullRequests(headRefName: $branch, states: OPEN, first: 20) { nodes { number isCrossRepository } }\n  }\n}'
const SECRET = 'sk-or-v1-0123456789abcdef0123456789abcdef'

// A command runner answering from a table keyed by the first two arguments.
const runner = (answers, calls = []) => async (cmd, args) => {
  calls.push([cmd, ...args])
  const answer = answers[`${cmd} ${args[0]}`]
  if (answer === undefined) return { code: 127, stdout: '', stderr: `${cmd}: not found` }
  return typeof answer === 'function' ? answer(args) : answer
}
const ok = (body) => ({ code: 0, stdout: typeof body === 'string' ? body : JSON.stringify(body), stderr: '' })
const http = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })

test('the head-branch query is read from the provider source as text', () => {
  assert.equal(headQuery(`const X = 1;\nconst HEAD_QUERY = \`${QUERY}\`;\nconst Y = 2;`), QUERY)
  assert.throws(() => headQuery('const OTHER = `query {}`'), /HEAD_QUERY not found/)
})

test('GitHub passes when gh answers upstream\'s query in the shape the provider parses', async () => {
  const calls = []
  const run = runner({
    'gh auth': ok(''),
    'gh api': ok({ data: { repository: { defaultBranchRef: { name: 'main' }, pullRequests: { nodes: [{ number: 7, isCrossRepository: false }] } } } }),
  }, calls)
  const result = await checkGitHub({ run, query: QUERY, repo: { owner: 'octo', name: 'demo', branch: 'main' } })
  assert.deepEqual(result, { name: 'GitHub', status: 'pass', detail: 'octo/demo main: 1 open pull request' })
  const api = calls.find((c) => c[1] === 'api')
  for (const want of ['graphql', '--hostname', 'github.com', `query=${QUERY}`, 'owner=octo', 'name=demo', 'branch=main']) assert.ok(api.includes(want), want)
})

test('GitHub fails on GraphQL errors, a changed shape, or no login', async () => {
  const repo = { owner: 'octo', name: 'demo', branch: 'main' }
  const errors = runner({ 'gh auth': ok(''), 'gh api': ok({ errors: [{ message: "Field 'isCrossRepository' doesn't exist" }] }) })
  assert.match((await checkGitHub({ run: errors, query: QUERY, repo })).detail, /isCrossRepository/)
  const shape = runner({ 'gh auth': ok(''), 'gh api': ok({ data: { repository: { pullRequests: { nodes: [{ number: '7' }] } } } }) })
  assert.equal((await checkGitHub({ run: shape, query: QUERY, repo })).status, 'fail')
  const signedOut = runner({ 'gh auth': { code: 1, stdout: '', stderr: 'You are not logged into any GitHub hosts' } })
  assert.deepEqual(await checkGitHub({ run: signedOut, query: QUERY, repo }), { name: 'GitHub', status: 'fail', detail: 'gh is not signed in to github.com: You are not logged into any GitHub hosts' })
})

test('GitLab is skipped without a configured project, and fails on a glab older than the provider needs', async () => {
  assert.deepEqual(await checkGitLab({ run: runner({}), gitlab: undefined }), { name: 'GitLab', status: 'skip', detail: 'no gitlab project in live-check.json' })
  const old = runner({ 'glab --version': ok('glab 1.115.0 (c3612c8de)\n') })
  assert.deepEqual(await checkGitLab({ run: old, gitlab: { host: 'gitlab.example.com', project: 'group/app', branch: 'main' } }),
    { name: 'GitLab', status: 'fail', detail: 'glab 1.115.0 is older than 1.122.0, which the GitLab provider needs' })
})

test('GitLab passes when both of the provider\'s REST reads answer as it expects', async () => {
  const calls = []
  const paths = {
    'projects/group%2Fapp': { default_branch: 'main' },
    'projects/group%2Fapp/merge_requests?state=opened&source_branch=main&order_by=created_at&sort=desc&per_page=20': [{ iid: 3, title: 't', state: 'opened', web_url: 'https://x', source_branch: 'main', sha: 'a'.repeat(40) }],
  }
  const run = runner({
    'glab --version': ok('glab 1.122.0 (abc)\n'),
    'glab auth': ok(''),
    'glab api': (args) => (args.at(-1) in paths ? ok(paths[args.at(-1)]) : { code: 1, stdout: '', stderr: 'glab: 404 Not Found' }),
  }, calls)
  const result = await checkGitLab({ run, gitlab: { host: 'gitlab.example.com', project: 'group/app', branch: 'main' } })
  assert.deepEqual(result, { name: 'GitLab', status: 'pass', detail: 'group/app main: 1 open merge request' })
  assert.ok(calls.filter((c) => c[1] === 'api').every((c) => c.includes('--hostname') && c.includes('gitlab.example.com')))
})

test('the model check sends one short prompt to the default model and never reports the key', async () => {
  let sent
  const fetch = async (url, init) => { sent = { url, init }; return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'OK' } }] }) } }
  const result = await checkModel({ fetch, model: { provider: 'openrouter', model: '~deepseek/deepseek-flash-latest' }, key: SECRET, baseUrl: 'https://openrouter.ai/api/v1' })
  assert.deepEqual(result, { name: 'Model', status: 'pass', detail: 'openrouter ~deepseek/deepseek-flash-latest answered' })
  assert.equal(sent.url, 'https://openrouter.ai/api/v1/chat/completions')
  assert.equal(sent.init.headers.Authorization, `Bearer ${SECRET}`)
  const body = JSON.parse(sent.init.body)
  assert.equal(body.model, '~deepseek/deepseek-flash-latest')
  assert.ok(body.max_tokens <= 16)
  const denied = await checkModel({ fetch: http(401, { error: { message: `bad key ${SECRET}` } }), model: { provider: 'openrouter', model: 'm' }, key: SECRET, baseUrl: 'https://openrouter.ai/api/v1' })
  assert.equal(denied.status, 'fail')
  assert.ok(!denied.detail.includes(SECRET), denied.detail)
  assert.deepEqual(await checkModel({ fetch, model: { provider: 'openrouter', model: 'm' }, key: undefined, baseUrl: 'https://openrouter.ai/api/v1' }),
    { name: 'Model', status: 'fail', detail: 'no OPENROUTER_API_KEY in the keyring' })
})

test('the Grafana check reads one search result with the stored token', async () => {
  let sent
  const fetch = async (url, init) => { sent = { url, init }; return { ok: true, status: 200, json: async () => [{ uid: 'a' }] } }
  assert.deepEqual(await checkGrafana({ fetch, url: 'https://grafana.example.com', token: 'glsa_x' }), { name: 'Grafana', status: 'pass', detail: 'grafana.example.com search answered' })
  assert.equal(sent.url, 'https://grafana.example.com/api/search?limit=1')
  assert.equal(sent.init.method ?? 'GET', 'GET')
  assert.equal((await checkGrafana({ fetch: http(401, {}), url: 'https://grafana.example.com', token: 'glsa_x' })).detail, 'grafana.example.com search: HTTP 401')
  assert.equal((await checkGrafana({ fetch, url: undefined, token: 'glsa_x' })).status, 'skip')
})

test('credentialed checks run only from a clean main that origin/main contains', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-live-guard-'))
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' })
  try {
    git('init', '-q', '-b', 'main'); writeFileSync(join(dir, 'a'), '1'); git('add', '.'); git('commit', '-q', '-m', 'one')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    assert.deepEqual(reviewedCheckout(dir), { ok: true })
    writeFileSync(join(dir, 'a'), '2')
    assert.match(reviewedCheckout(dir).detail, /uncommitted changes/)
    git('checkout', '-q', '--', 'a'); git('checkout', '-q', '-b', 'agent-work')
    assert.match(reviewedCheckout(dir).detail, /on agent-work, not main/)
    git('checkout', '-q', 'main'); writeFileSync(join(dir, 'b'), '1'); git('add', '.'); git('commit', '-q', '-m', 'local')
    assert.match(reviewedCheckout(dir).detail, /not on origin\/main/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
