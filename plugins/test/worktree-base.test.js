import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as worktreeBasePlugin from '../src/worktree-base.js'
import { createWorktreeBaseService, name, worktreeBaseRef } from '../src/worktree-base.js'

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'worktree-base-'))
  t.after(() => { rmSync(home, { recursive: true, force: true }) })
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  mkdirSync(join(env.XDG_CONFIG_HOME, 'dsh-linux'), { recursive: true })
  return { home, env }
}

function writeSettings(env, value) {
  writeFileSync(join(env.XDG_CONFIG_HOME, 'dsh-linux', 'settings.json'), JSON.stringify(value))
}

function initRepo(t, home) {
  const repo = join(home, 'repo')
  mkdirSync(repo)
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'ignore' })
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('commit', '--allow-empty', '-q', '-m', 'init')
  git('branch', 'dev')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  return repo
}

test('worktreeBase maps a repository path, including ~ and symlinks, to a branch ref', (t) => {
  const { home, env } = tempHome(t)
  const repo = join(home, 'projects', 'dsh-linux')
  mkdirSync(repo, { recursive: true })
  assert.equal(worktreeBaseRef({ worktreeBase: { '~/projects/dsh-linux': 'main' } }, repo, env), 'refs/heads/main')
  assert.equal(worktreeBaseRef({ worktreeBase: { [`${repo}/`]: 'dev' } }, repo, env), 'refs/heads/dev')
  assert.equal(worktreeBaseRef({ worktreeBase: { 'projects/dsh-linux': 'main' } }, repo, env), 'refs/heads/main')
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: 'refs/remotes/origin/main' } }, repo, env), 'refs/remotes/origin/main')
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: 'refs/heads/release/v1' } }, repo, env), 'refs/heads/release/v1')
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: 'refs/tags/v1' } }, repo, env), null)
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: 'refs/pull/1/head' } }, repo, env), null)
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: 'refs/heads/' } }, repo, env), null)
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: 'refs/remotes/' } }, repo, env), null)
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: 'main' } }, join(home, 'projects', 'other'), env), null)
  assert.equal(worktreeBaseRef({}, repo, env), null)
  assert.equal(worktreeBaseRef({ worktreeBase: ['main'] }, repo, env), null)
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: '  ' } }, repo, env), null)
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: '-main' } }, repo, env), null)
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: 'main branch' } }, repo, env), null)
  assert.equal(worktreeBaseRef({ worktreeBase: { [repo]: 42 } }, repo, env), null)

  const link = join(home, 'projects', 'link')
  symlinkSync(repo, link)
  assert.equal(worktreeBaseRef({ worktreeBase: { [link]: 'main' } }, realpathSync(repo), env), 'refs/heads/main')
  const broken = join(home, 'projects', 'broken')
  symlinkSync(join(home, 'projects', 'missing'), broken)
  assert.equal(worktreeBaseRef({ worktreeBase: { [broken]: 'main' } }, repo, env), null)
})

test('the service reads settings on every request and checks local base branches', async (t) => {
  const { home, env } = tempHome(t)
  const repo = initRepo(t, home)
  const warnings = []
  const service = createWorktreeBaseService(env, { warn: (message) => warnings.push(message) })

  writeSettings(env, { worktreeBase: { [repo]: 'main' }, providers: ['openrouter'] })
  assert.equal(await service.refFor(repo), 'refs/heads/main')

  writeSettings(env, { worktreeBase: { [repo]: 'dev' } })
  assert.equal(await service.refFor(repo), 'refs/heads/dev')

  writeSettings(env, { worktreeBase: { [repo]: 'missing' } })
  assert.equal(await service.refFor(repo), null)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /worktreeBase entry "refs\/heads\/missing"/)
  assert.match(warnings[0], /does not exist/)
  assert.equal(await service.refFor(repo), null)
  assert.equal(warnings.length, 1)

  writeSettings(env, { worktreeBase: { [repo]: 'refs/remotes/origin/main' } })
  assert.equal(await service.refFor(repo), 'refs/remotes/origin/main')

  writeSettings(env, { worktreeBase: { [repo]: 'refs/remotes/origin/missing' } })
  assert.equal(await service.refFor(repo), null)
  assert.equal(warnings.length, 2)
  assert.match(warnings[1], /refs\/remotes\/origin\/missing/)

  writeSettings(env, { worktreeBase: { [join(home, 'missing-repo')]: 'main', [repo]: 'dev' } })
  assert.equal(await service.refFor(repo), 'refs/heads/dev')
  assert.equal(warnings.length, 3)
  assert.match(warnings[2], /is not an existing repository path/)
  assert.equal(await service.refFor(repo), 'refs/heads/dev')
  assert.equal(warnings.length, 3)

  writeSettings(env, { worktreeBase: { [repo]: 'dev', [join(home, 'missing-repo-2')]: 'main' } })
  assert.equal(await service.refFor(repo), 'refs/heads/dev')
  assert.equal(warnings.length, 4)
  assert.match(warnings[3], /missing-repo-2/)
  assert.equal(await service.refFor(repo), 'refs/heads/dev')
  assert.equal(warnings.length, 4)

  writeFileSync(join(env.XDG_CONFIG_HOME, 'dsh-linux', 'settings.json'), '{not json')
  assert.equal(await service.refFor(repo), null)
})

test('the plugin provides the worktree base service to a Cordis context', async () => {
  assert.equal(name, 'dsh-linux-worktree-base')
  const ctx = new Context()
  ctx.plugin(worktreeBasePlugin)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(typeof ctx.get('dshLinuxWorktreeBase').refFor, 'function')
})
