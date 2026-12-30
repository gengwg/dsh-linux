import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  Config, apply, executePullRequest, executePush, githubOriginRepository,
  pullRequestArgv, pushArgv, run, setUpstream, validatePullRequest, validatePush,
} from '../src/github-handoff.js'
import settings from '../src/settings.cjs'

const SHA = '0123456789abcdef0123456789abcdef01234567'
const OTHER_SHA = 'fedcba9876543210fedcba9876543210fedcba98'
const pushArgs = (cwd = '/tmp/work') => ({
  cwd, repository: 'owner/repo', branch: 'docs/handoff', commit: SHA,
  destination: 'git@github.com:owner/repo.git',
})
const prArgs = () => ({ repository: 'owner/repo', base: 'main', head: 'docs/handoff', commit: SHA, title: 'Add handoff', body: 'First line\n\nLast line' })
const config = (env) => ({ ...Config({}), env, timeoutMs: 5000, maxChars: 2000 })

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'github-handoff-'))
  return { dir, root: join(dir, 'work'), log: join(dir, 'calls.jsonl'), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function fake(dir, name, body) {
  const path = join(dir, name)
  writeFileSync(path, `#!${process.execPath}\n${body}\n`)
  chmodSync(path, 0o755)
}

function fakeGit(f) {
  fake(f.dir, 'git', `
const fs = require('node:fs')
const args = process.argv.slice(2)
const changedOrigin = ${JSON.stringify(join(f.dir, 'changed-origin'))}
const frozenConfig = args.includes('push') && args.includes('--git-dir') ? fs.readFileSync(args[args.indexOf('--git-dir') + 1] + '/config', 'utf8') : undefined
const configuredOrigin = args.includes('push') && fs.existsSync(changedOrigin) ? fs.readFileSync(changedOrigin, 'utf8') : undefined
fs.appendFileSync(${JSON.stringify(f.log)}, JSON.stringify({ program: 'git', args, ssh: process.env.GIT_SSH_COMMAND, sock: process.env.SSH_AUTH_SOCK, terminal: process.env.GIT_TERMINAL_PROMPT, configuredOrigin, frozenConfig, routing: { gitDir: process.env.GIT_DIR, objects: process.env.GIT_OBJECT_DIRECTORY, alternates: process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES, config: process.env.GIT_CONFIG_PARAMETERS, ghToken: process.env.GH_TOKEN, githubToken: process.env.GITHUB_TOKEN } }) + '\\n')
if (args.includes('--show-toplevel')) console.log(process.env.FAKE_ROOT)
else if (args.includes('--show-object-format')) console.log('sha1')
else if (args.includes('--git-common-dir')) console.log(process.env.FAKE_COMMON_DIR)
else if (args.includes('--show-current')) console.log(process.env.FAKE_BRANCH)
else if (args.includes('--verify')) console.log(process.env.FAKE_COMMIT)
else if (args.includes('get-url')) { console.log(process.env.FAKE_ORIGIN); if (process.env.FAKE_MUTATE_ORIGIN) fs.writeFileSync(changedOrigin, process.env.FAKE_MUTATE_ORIGIN) }
else if (args.includes('push')) { console.log('PUSHED'); process.exit(Number(process.env.FAKE_EXIT || 0)) }
`)
  mkdirSync(f.root)
  return {
    ...process.env,
    PATH: `${f.dir}:${process.env.PATH}`,
    FAKE_ROOT: f.root,
    FAKE_COMMON_DIR: f.root,
    FAKE_BRANCH: 'docs/handoff',
    FAKE_COMMIT: SHA,
    FAKE_ORIGIN: 'git@github.com:owner/repo.git',
  }
}

function fakeGh(f) {
  fake(f.dir, 'gh', `
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(f.log)}, JSON.stringify({ program: 'gh', args, host: process.env.GH_HOST, prompt: process.env.GH_PROMPT_DISABLED }) + '\\n')
const endpoint = args.find((arg) => arg.startsWith('repos/'))
const jqAt = args.indexOf('--jq')
const projection = jqAt === -1 ? undefined : args[jqAt + 1]
const body = endpoint?.includes('/pulls/')
  ? { head: { sha: process.env.FAKE_PR_COMMIT || process.env.FAKE_REMOTE_COMMIT } }
  : endpoint?.includes('/branches/')
    ? { commit: { sha: process.env.FAKE_REMOTE_COMMIT } }
    : { default_branch: process.env.FAKE_DEFAULT || 'main' }
const value = projection === '.commit.sha' ? body.commit?.sha : projection === '.head.sha' ? body.head?.sha : projection === '.default_branch' ? body.default_branch : undefined
if (args[0] === 'api') console.log(value ?? null)
else if (args[0] === 'pr') { if (process.env.FAKE_NOTICE) console.error('Creating pull request for docs/handoff into main in owner/repo') ; console.log('https://github.com/owner/repo/pull/123'); process.exit(Number(process.env.FAKE_EXIT || 0)) }
`)
  return { ...process.env, PATH: `${f.dir}:${process.env.PATH}`, FAKE_REMOTE_COMMIT: SHA }
}

function fakePushPrograms(f) {
  const env = fakeGit(f)
  fakeGh(f)
  return { ...env, FAKE_REMOTE_COMMIT: SHA }
}

function realRepo(f) {
  mkdirSync(f.root)
  const git = (...args) => execFileSync('git', ['-C', f.root, ...args], { encoding: 'utf8' }).trim()
  git('init', '--quiet', '--initial-branch=docs/handoff')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  writeFileSync(join(f.root, 'file.txt'), 'test\n')
  git('add', 'file.txt')
  git('commit', '--quiet', '-m', 'test')
  git('remote', 'add', 'origin', 'git@github.com:owner/repo.git')
  return git('rev-parse', 'HEAD')
}

const calls = (f, program) => (existsSync(f.log) ? readFileSync(f.log, 'utf8') : '').trim().split('\n').filter(Boolean).map(JSON.parse).filter((call) => call.program === program)

test('push argv is a fixed non-force push with no repository-controlled helpers', () => {
  assert.deepEqual(pushArgv(pushArgs(), { gitDir: '/tmp/frozen', destination: 'git@github.com:owner/repo.git' }), [
    '--git-dir', '/tmp/frozen',
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'credential.helper=',
    '-c', 'core.sshCommand=ssh -o BatchMode=yes -o ConnectTimeout=10',
    'push', '--no-verify', 'git@github.com:owner/repo.git', '--', `${SHA}:refs/heads/docs/handoff`,
  ])
})

test('PR argv uses only inline reviewed content', () => {
  assert.deepEqual(pullRequestArgv(prArgs()), [
    'pr', 'create', '--repo', 'github.com/owner/repo', '--base', 'main', '--head', 'docs/handoff',
    '--title', 'Add handoff', '--body', 'First line\n\nLast line',
  ])
})

test('push input rejects options, refspecs, default branches and unexpected fields', () => {
  for (const branch of ['main', 'master', '-f', 'HEAD:main', ':main', 'docs//x', 'docs/../x', 'docs/@{x}', 'docs/x.lock', 'docs x', '']) {
    assert.throws(() => validatePush(pushArgs().branch ? { ...pushArgs(), branch } : {}), /branch/, branch)
  }
  for (const [key, value] of [
    ['repository', 'owner/repo/extra'], ['repository', 'https://github.com/owner/repo'],
    ['commit', 'HEAD'], ['commit', 'x'.repeat(40)], ['cwd', 'relative/path'],
    ['destination', 'https://github.com/owner/repo.git'], ['destination', 'git@github.com:other/repo.git'],
    ['destination', 'git@github.com:owner/repo.git '], ['destination', ''],
  ]) {
    assert.throws(() => validatePush({ ...pushArgs(), [key]: value }), new RegExp(key), `${key}=${value}`)
  }
  const { destination, ...withoutDestination } = pushArgs()
  assert.throws(() => validatePush(withoutDestination), /destination/)
  assert.throws(() => validatePush({ ...pushArgs(), force: true }), /unexpected/)
  assert.throws(() => validatePush({ ...pushArgs(), remote: 'upstream' }), /unexpected/)
})

test('PR input rejects destination ambiguity and oversized or unexpected content', () => {
  assert.throws(() => validatePullRequest({ ...prArgs(), base: 'docs/handoff' }), /different/)
  assert.throws(() => validatePullRequest({ ...prArgs(), title: '' }), /title/)
  assert.throws(() => validatePullRequest({ ...prArgs(), title: 'bad\ntitle' }), /title/)
  assert.throws(() => validatePullRequest({ ...prArgs(), body: 'x'.repeat(6001) }), /body/)
  assert.throws(() => validatePullRequest({ ...prArgs(), bodyFile: '/tmp/private' }), /unexpected/)
  assert.throws(() => validatePullRequest({ ...prArgs(), env: { GH_TOKEN: 'secret' } }), /unexpected/)
})

test('only credential-free GitHub SSH origins parse as repositories', () => {
  for (const origin of ['git@github.com:owner/repo.git', 'git@github.com:owner/repo', 'ssh://git@github.com/owner/repo.git']) {
    assert.equal(githubOriginRepository(origin), 'owner/repo', origin)
  }
  assert.equal(githubOriginRepository('git@github.com:other/repo.git'), 'other/repo')
  for (const origin of [
    'https://github.com/owner/repo.git', 'https://token@github.com/owner/repo.git',
    'git@evil.example:owner/repo.git', 'ssh://git@github.com:2222/owner/repo.git',
    'file:///tmp/repo', '/tmp/repo', 'git@github.com:owner/../repo.git', '',
  ]) {
    assert.equal(githubOriginRepository(origin), undefined, origin)
  }
})

test('push verifies canonical root, current branch, HEAD and effective push URL before mutating', async () => {
  const f = fixture()
  try {
    const env = fakePushPrograms(f)
    const result = await executePush(pushArgs(f.root), config({ ...env, SSH_AUTH_SOCK: '/host/agent.sock' }))
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /PUSHED/)
    const git = calls(f, 'git')
    const push = git.find((call) => call.args.includes('push'))
    assert.equal(push.args.at(-1), `${SHA}:refs/heads/docs/handoff`)
    assert.equal(push.args.at(-3), 'git@github.com:owner/repo.git')
    assert.equal(push.args.includes('origin'), false)
    assert.ok(git.some((call) => call.args.includes('branch.docs/handoff.remote') && call.args.includes('origin')))
    assert.ok(git.some((call) => call.args.includes('branch.docs/handoff.merge') && call.args.includes('refs/heads/docs/handoff')))
    assert.equal(push.ssh, 'ssh -o BatchMode=yes -o ConnectTimeout=10')
    assert.equal(push.sock, '/host/agent.sock')
    assert.equal(push.terminal, '0')
    assert.ok(git.findIndex((call) => call.args.includes('get-url')) < git.findIndex((call) => call.args.includes('push')))
  } finally { f.cleanup() }
})

test('a settings socket overrides the inherited agent without becoming a tool argument', async () => {
  const f = fixture()
  const socket = join(f.dir, 'agent.sock')
  const server = createServer()
  await new Promise((resolve) => server.listen(socket, resolve))
  try {
    const env = fakePushPrograms(f)
    await executePush(pushArgs(f.root), { ...config({ ...env, SSH_AUTH_SOCK: '/host/agent.sock' }), sshAuthSock: socket })
    assert.equal(calls(f, 'git').find((call) => call.args.includes('push')).sock, socket)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    f.cleanup()
  }
})

test('a missing or non-socket custom agent is refused before any command', async () => {
  for (const name of ['missing.sock', 'plain-file']) {
    const f = fixture()
    const path = join(f.dir, name)
    try {
      if (path.endsWith('plain-file')) writeFileSync(path, 'not a socket')
      const env = fakePushPrograms(f)
      await assert.rejects(() => executePush(pushArgs(f.root), { ...config(env), sshAuthSock: path }), /socket|agent/)
      assert.deepEqual(calls(f, 'git'), [])
    } finally { f.cleanup() }
  }
})

test('inherited Git routing and token variables cannot reach git or gh', async () => {
  const f = fixture()
  try {
    const env = {
      ...fakePushPrograms(f),
      GIT_DIR: '/tmp/redirected',
      GIT_OBJECT_DIRECTORY: '/tmp/objects',
      GIT_ALTERNATE_OBJECT_DIRECTORIES: '/tmp/alternates',
      GIT_CONFIG_PARAMETERS: "'core.sshCommand=evil'",
      GH_TOKEN: 'should-not-forward',
      GITHUB_TOKEN: 'should-not-forward',
    }
    await executePush(pushArgs(f.root), config(env))
    const push = calls(f, 'git').find((call) => call.args.includes('push'))
    assert.deepEqual(push.routing, {})
  } finally { f.cleanup() }
})

test('stale or redirected repository state never reaches push', async () => {
  for (const change of [
    { FAKE_BRANCH: 'main' },
    { FAKE_BRANCH: 'docs/other' },
    { FAKE_COMMIT: OTHER_SHA },
    { FAKE_ORIGIN: 'git@github.com:other/repo.git' },
    { FAKE_ORIGIN: 'git@github.com:owner/repo' },
    { FAKE_ORIGIN: 'ssh://git@github.com/owner/repo.git' },
    { FAKE_ORIGIN: 'https://github.com/owner/repo.git' },
    { FAKE_ORIGIN: 'git@github.com:owner/repo.git\ngit@github.com:owner/other.git' },
    { FAKE_DEFAULT: 'docs/handoff' },
    { FAKE_ROOT: '/tmp/not-the-worktree' },
  ]) {
    const f = fixture()
    try {
      const env = { ...fakePushPrograms(f), ...change }
      await assert.rejects(() => executePush(pushArgs(f.root), config(env)), /branch|commit|origin|root|worktree/)
      assert.equal(calls(f, 'git').some((call) => call.args.includes('push')), false, JSON.stringify(change))
    } finally { f.cleanup() }
  }
})

test('PR creation verifies the approved remote commit and returns the PR URL', async () => {
  const f = fixture()
  try {
    const env = fakeGh(f)
    const result = await executePullRequest(prArgs(), config(env))
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /pull\/123/)
    const gh = calls(f, 'gh')
    assert.deepEqual(gh[0].args, ['api', '--hostname', 'github.com', '--method', 'GET', 'repos/owner/repo/branches/docs%2Fhandoff', '--jq', '.commit.sha'])
    assert.deepEqual(gh[1].args, pullRequestArgv(prArgs()))
    assert.deepEqual(gh[2].args, ['api', '--hostname', 'github.com', '--method', 'GET', 'repos/owner/repo/pulls/123', '--jq', '.head.sha'])
    assert.ok(gh.every((call) => call.host === 'github.com' && call.prompt === '1'))
  } finally { f.cleanup() }
})

test('a head change between creation and readback returns a loud mismatch with the URL', async () => {
  const f = fixture()
  try {
    const env = { ...fakeGh(f), FAKE_PR_COMMIT: OTHER_SHA }
    const result = await executePullRequest(prArgs(), config(env))
    assert.equal(result.exitCode, 1)
    assert.match(result.output, /pull\/123/)
    assert.match(result.output, new RegExp(OTHER_SHA))
    assert.equal(calls(f, 'gh').filter((call) => call.args[0] === 'pr').length, 1)
  } finally { f.cleanup() }
})

test('PR creation accepts the URL alongside gh informational output', async () => {
  const f = fixture()
  try {
    const result = await executePullRequest(prArgs(), config({ ...fakeGh(f), FAKE_NOTICE: '1' }))
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /Creating pull request/)
    assert.equal(calls(f, 'gh').filter((call) => call.args.some((arg) => arg.includes('/pulls/'))).length, 1)
  } finally { f.cleanup() }
})

test('a remote head race stops before PR creation', async () => {
  const f = fixture()
  try {
    const env = { ...fakeGh(f), FAKE_REMOTE_COMMIT: OTHER_SHA }
    await assert.rejects(() => executePullRequest(prArgs(), config(env)), /remote.*commit|remote.*head/i)
    assert.equal(calls(f, 'gh').some((call) => call.args[0] === 'pr'), false)
  } finally { f.cleanup() }
})

test('nonzero git and gh exits remain bounded results', async () => {
  const f = fixture()
  try {
    const push = await executePush(pushArgs(f.root), config({ ...fakePushPrograms(f), FAKE_EXIT: '7' }))
    assert.equal(push.exitCode, 7)
    assert.match(push.output, /outcome unknown/i)
    const pr = await executePullRequest(prArgs(), config({ ...fakeGh(f), FAKE_EXIT: '9' }))
    assert.equal(pr.exitCode, 9)
    assert.match(pr.output, /outcome unknown/i)
  } finally { f.cleanup() }
})

test('a repository SSH command cannot replace the fixed Host-side ssh', async () => {
  const f = fixture()
  try {
    const sha = realRepo(f)
    const marker = join(f.dir, 'malicious-ran')
    execFileSync('git', ['-C', f.root, 'config', 'core.sshCommand', `${process.execPath} -e "require('node:fs').writeFileSync('${marker}','ran')"`])
    fakeGh(f)
    fake(f.dir, 'ssh', `require('node:fs').writeFileSync(${JSON.stringify(join(f.dir, 'ssh-ran'))}, 'fixed ssh')\nprocess.exit(1)`)
    const result = await executePush({ ...pushArgs(f.root), commit: sha }, config({ ...process.env, PATH: `${f.dir}:${process.env.PATH}`, FAKE_REMOTE_COMMIT: sha }))
    assert.notEqual(result.exitCode, 0)
    assert.equal(readFileSync(join(f.dir, 'ssh-ran'), 'utf8'), 'fixed ssh')
    assert.equal(existsSync(marker), false)
  } finally { f.cleanup() }
})

test('an effective push URL rewrite is rejected before git or gh can mutate', async () => {
  const f = fixture()
  try {
    const sha = realRepo(f)
    execFileSync('git', ['-C', f.root, 'config', 'url.git@evil.example:owner/repo.git.insteadOf', 'git@github.com:owner/repo.git'])
    fakeGh(f)
    await assert.rejects(() => executePush({ ...pushArgs(f.root), commit: sha }, config({ ...process.env, PATH: `${f.dir}:${process.env.PATH}`, FAKE_REMOTE_COMMIT: sha })), /origin push URL/)
    assert.equal(calls(f, 'gh').some((call) => call.args[0] === 'pr'), false)
  } finally { f.cleanup() }
})

test('a destination changed after validation cannot redirect the frozen push', async () => {
  const f = fixture()
  try {
    const env = { ...fakePushPrograms(f), FAKE_MUTATE_ORIGIN: 'git@github.com:other/repo.git' }
    const result = await executePush(pushArgs(f.root), config(env))
    assert.equal(result.exitCode, 0)
    const push = calls(f, 'git').find((call) => call.args.includes('push'))
    assert.equal(push.configuredOrigin, 'git@github.com:other/repo.git', 'the race really changed the configured destination')
    assert.ok(push.args.includes('git@github.com:owner/repo.git'))
    assert.equal(push.args.includes('git@github.com:other/repo.git'), false)
    assert.doesNotMatch(push.frozenConfig, /insteadOf|pushurl|sshCommand|hooksPath|credential/)
  } finally { f.cleanup() }
})

test('upstream is written explicitly without needing a remote-tracking ref', async () => {
  const f = fixture()
  try {
    realRepo(f)
    await setUpstream(f.root, 'docs/handoff', config(process.env))
    assert.equal(execFileSync('git', ['-C', f.root, 'config', '--get', 'branch.docs/handoff.remote'], { encoding: 'utf8' }).trim(), 'origin')
    assert.equal(execFileSync('git', ['-C', f.root, 'config', '--get', 'branch.docs/handoff.merge'], { encoding: 'utf8' }).trim(), 'refs/heads/docs/handoff')
  } finally { f.cleanup() }
})

test('run closes stdin and caps output', async () => {
  const f = fixture()
  try {
    fake(f.dir, 'git', `
process.stdin.on('end', () => { console.log('x'.repeat(50)); process.exit(0) })
process.stdin.resume()
`)
    const result = await run('git', [], { timeoutMs: 5000, maxChars: 10, env: { ...process.env, PATH: `${f.dir}:${process.env.PATH}` } })
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /^x{10}\n… \(41 more characters cut\)$/)
  } finally { f.cleanup() }
})

test('every handoff call asks with a distinct bounded request hash and preview', async () => {
  const f = fixture()
  try {
    const tools = []
    let hook
    const ctx = {
      tools: { register: (tool) => tools.push(tool) },
      on: (event, fn) => { assert.equal(event, 'tools/pre-execute'); hook = fn },
      approval: { effectivePolicy: () => 'ask' },
    }
    await apply(ctx, config(fakeGit(f)))
    assert.equal(tools.length, 2)
    const ask = (name, args) => hook({ name, arguments: args, agent: { session: {} } }, () => 'next')
    const push = await ask('github_push', pushArgs(f.root))
    assert.equal(push.kind, 'ask')
    for (const part of ['owner/repo', 'docs/handoff', SHA, 'SHA-256', 'Destination: git@github.com:owner/repo.git']) {
      assert.ok(push.reason.includes(part), part)
    }
    assert.ok(push.reason.includes(createHash('sha256').update(JSON.stringify(pushArgs(f.root))).digest('hex')))
    const otherDestination = await ask('github_push', { ...pushArgs(f.root), destination: 'ssh://git@github.com/owner/repo.git' })
    assert.equal(otherDestination.kind, 'ask')
    assert.notEqual(push.reason, otherDestination.reason)
    const first = await ask('github_create_pull_request', prArgs())
    const changed = await ask('github_create_pull_request', { ...prArgs(), body: 'changed' })
    assert.equal(first.kind, 'ask')
    assert.match(first.reason, /Add handoff/)
    assert.match(first.reason, /First line\n\nLast line/)
    assert.ok(first.reason.includes(createHash('sha256').update(JSON.stringify(prArgs())).digest('hex')))
    const controlArgs = { ...prArgs(), title: 'Add \u202ehandoff\u200b', body: 'before\u001b[2J\r\nafter' }
    const control = await ask('github_create_pull_request', controlArgs)
    assert.equal(control.kind, 'ask')
    assert.doesNotMatch(control.reason, /\u001b/)
    assert.doesNotMatch(control.reason, /\r/)
    assert.doesNotMatch(control.reason, /[\u200b\u202e]/)
    assert.match(control.reason, /\\u001b/)
    assert.match(control.reason, /\\r/)
    assert.match(control.reason, /\\u202e/)
    assert.match(control.reason, /\\u200b/)
    assert.ok(control.reason.includes(createHash('sha256').update(JSON.stringify(controlArgs)).digest('hex')))
    assert.notEqual(first.reason, changed.reason)
    const long = await ask('github_create_pull_request', { ...prArgs(), body: `start-${'x'.repeat(6000)}-end` })
    assert.equal(long.kind, 'deny')
    assert.equal(await hook({ name: 'bash', arguments: {} }, () => 'next'), 'next')
  } finally { f.cleanup() }
})

test('approval-off sessions get an explanatory refusal, not a silent write', async () => {
  const f = fixture()
  try {
    let hook
    const ctx = {
      tools: { register: () => {} },
      on: (_event, fn) => { hook = fn },
      approval: { effectivePolicy: () => 'never' },
    }
    await apply(ctx, config(fakeGit(f)))
    const verdict = await hook({ name: 'github_push', arguments: pushArgs(f.root), agent: { session: {} } }, () => 'next')
    assert.equal(verdict.kind, 'deny')
    assert.match(verdict.reason, /approval prompts are off/)
    assert.deepEqual(calls(f, 'git').filter((call) => call.args.includes('push')), [])
  } finally { f.cleanup() }
})

test('missing agent, approval service or policy fails closed with a refusal', async () => {
  const f = fixture()
  try {
    const env = fakeGit(f)
    const cases = [
      { label: 'no agent', approval: { effectivePolicy: () => 'ask' }, agent: undefined },
      { label: 'no approval service', approval: undefined, agent: { session: {} } },
      { label: 'policy throws', approval: { effectivePolicy: () => { throw new Error('gone') } }, agent: { session: {} } },
      { label: 'unknown policy', approval: { effectivePolicy: () => undefined }, agent: { session: {} } },
    ]
    for (const { label, approval, agent } of cases) {
      let hook
      const ctx = { tools: { register: () => {} }, on: (_event, fn) => { hook = fn }, ...(approval ? { approval } : {}) }
      await apply(ctx, config(env))
      const verdict = await hook({ name: 'github_push', arguments: pushArgs(f.root), ...(agent ? { agent } : {}) }, () => 'next')
      assert.equal(verdict.kind, 'deny', label)
      assert.match(verdict.reason, /approval policy for this call is unavailable/, label)
    }
    assert.deepEqual(calls(f, 'git').filter((call) => call.args.includes('push')), [])
  } finally { f.cleanup() }
})

test('github settings accept only an absolute SSH agent socket', () => {
  const home = mkdtempSync(join(tmpdir(), 'github-handoff-settings-'))
  try {
    const dir = join(home, '.config/dsh-linux')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ github: { sshAuthSock: '/tmp/agent.sock' } }))
    assert.deepEqual(settings.githubHandoffConfig({ HOME: home }), { sshAuthSock: '/tmp/agent.sock' })
    for (const sshAuthSock of ['relative.sock', '~/agent.sock', '/tmp/a\0b', 42]) {
      writeFileSync(file, JSON.stringify({ github: { sshAuthSock } }))
      assert.deepEqual(settings.githubHandoffConfig({ HOME: home }), { sshAuthSock: '' })
    }
  } finally { rmSync(home, { recursive: true, force: true }) }
})
