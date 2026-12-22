import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import secretPaths from '../src/secret-paths.cjs'
import { refusal } from '../src/secret-paths.js'

const { hiddenPaths, bwrapUsable, sandboxConfig } = secretPaths

function home() {
  const dir = mkdtempSync(join(tmpdir(), 'secret-paths-'))
  for (const d of ['.ssh', 'proj', '.config/gh', 'work/creds']) mkdirSync(join(dir, d), { recursive: true })
  writeFileSync(join(dir, '.ssh/id_test'), 'SSH-CANARY\n')
  writeFileSync(join(dir, '.netrc'), 'NETRC-CANARY\n')
  writeFileSync(join(dir, 'work/creds/token'), 'WORK-CANARY\n')
  writeFileSync(join(dir, 'proj/README.md'), 'readme\n')
  symlinkSync(join(dir, '.ssh/id_test'), join(dir, 'proj/innocent.txt'))
  return dir
}

test('the list: defaults under $HOME, dsh credentials, and safe additions only', () => {
  const env = { HOME: '/home/u', DSH_HOME: '/home/u/.dsh' }
  const list = hiddenPaths(env, { hiddenPaths: ['~/.kube', '/srv/secrets', 'relative/x', '/', '/home', '/home/u', 42] })
  for (const p of ['/home/u/.ssh', '/home/u/.netrc', '/home/u/.config/gh', '/home/u/.dsh/.credentials.yaml', '/home/u/.kube', '/srv/secrets']) assert.ok(list.includes(p), p)
  for (const p of ['relative/x', '/', '/home', '/home/u']) assert.ok(!list.includes(p), `${p} would hide every workspace`)
  assert.ok(!hiddenPaths(env, {}).includes('/home/u/.kube'), '~/.kube stays readable by default')
})

test('the list: host connection state follows XDG_STATE_HOME without hiding its log directory', () => {
  assert.ok(hiddenPaths({ HOME: '/home/u' }, {}).includes('/home/u/.local/state/dsh-linux/host'))
  assert.ok(hiddenPaths({ HOME: '/home/u', XDG_STATE_HOME: '/xdg/state' }, {}).includes('/xdg/state/dsh-linux/host'))
  assert.ok(!hiddenPaths({ HOME: '/home/u' }, {}).includes('/home/u/.local/state/dsh-linux'))
})

test('the guard: hidden paths refused directly, relatively and through links; the workspace is not', () => {
  const dir = home()
  try {
    const hidden = hiddenPaths({ HOME: dir }, { hiddenPaths: ['~/work/creds'] })
    const cwd = join(dir, 'proj')
    assert.match(refusal('read', { file_path: join(dir, '.ssh/id_test') }, hidden, cwd), /credential location/)
    assert.match(refusal('read', { file_path: '../.ssh/id_test' }, hidden, cwd), /credential location/)
    assert.match(refusal('read', { file_path: 'innocent.txt' }, hidden, cwd), /credential location/, 'a symlink in the workspace')
    assert.match(refusal('str_replace_editor', { command: 'view', path: join(dir, '.netrc') }, hidden, cwd), /credential location/)
    assert.match(refusal('glob', { pattern: '*', path: join(dir, '.ssh') }, hidden, cwd), /credential location/)
    assert.match(refusal('read', { file_path: join(dir, '.ssh/not-yet-there') }, hidden, cwd), /credential location/)
    assert.equal(refusal('read', { file_path: 'README.md' }, hidden, cwd), undefined)
    assert.equal(refusal('grep', { pattern: 'x' }, hidden, cwd), undefined, 'grep in the workspace')
    // grep skips hidden folders, so searching home is fine until a non-hidden secret sits inside it.
    assert.equal(refusal('grep', { pattern: 'x', path: dir }, hiddenPaths({ HOME: dir }, {}), cwd), undefined)
    assert.match(refusal('grep', { pattern: 'x', path: dir }, hidden, cwd), /work\/creds/)
    assert.equal(refusal('bash', { command: `cat ${dir}/.ssh/id_test` }, hidden, cwd), undefined, 'commands are the runner\'s job')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the runner: masks hidden directories and files in a confined command, and nothing else', (t) => {
  if (!bwrapUsable()) return t.skip('bwrap cannot create a sandbox here')
  const dir = home()
  try {
    symlinkSync(join(dir, '.config/gh'), join(dir, '.gh-link'))
    const env = { HOME: dir, DSH_HOME: join(dir, '.dsh') }
    const { runnerCommand, runnerFailureSignatures } = sandboxConfig(env)
    assert.ok(runnerFailureSignatures.length > 0)
    writeFileSync(join(dir, '.config/gh/hosts.yml'), 'GH-CANARY\n')
    // dsh's own read-only profile, as dsh-sandbox-local builds it.
    const profile = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']
    const run = (cmd) => spawnSync(runnerCommand[0], [...runnerCommand.slice(1), ...profile, '--', 'sh', '-c', cmd], { encoding: 'utf8' })
    const out = run(`cat ${dir}/.ssh/id_test ${dir}/.netrc ${dir}/.config/gh/hosts.yml ${dir}/.gh-link/hosts.yml ${dir}/proj/innocent.txt 2>&1; ls -A ${dir}/.ssh; cat ${dir}/proj/README.md; exit 7`)
    assert.equal(out.status, 7, out.stderr)
    assert.doesNotMatch(out.stdout, /CANARY/)
    assert.match(out.stdout, /readme/)
    assert.match(run(`cat ${dir}/work/creds/token`).stdout, /WORK-CANARY/, 'only listed paths are hidden')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the guard and runner: host tokens are fenced but the redacted host log stays readable', async (t) => {
  const dir = home()
  try {
    const state = join(dir, 'xdg-state/dsh-linux')
    mkdirSync(join(state, 'host/lock'), { recursive: true })
    writeFileSync(join(state, 'host/lock/owner.json'), 'HOST-CANARY\n')
    writeFileSync(join(state, 'dsh.log'), 'LOG-CANARY\n')
    const env = { HOME: dir, XDG_STATE_HOME: join(dir, 'xdg-state') }
    const hidden = hiddenPaths(env, {})
    const cwd = join(dir, 'proj')
    assert.match(refusal('read', { file_path: join(state, 'host/lock/owner.json') }, hidden, cwd), /credential location/)
    assert.match(refusal('grep', { pattern: 'token', path: state }, hidden, cwd), /would read/)
    assert.equal(refusal('read', { file_path: join(state, 'dsh.log') }, hidden, cwd), undefined)
    if (!bwrapUsable()) return t.skip('bwrap cannot create a sandbox here')
    const { runnerCommand } = sandboxConfig(env)
    const profile = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']
    const out = spawnSync(runnerCommand[0], [...runnerCommand.slice(1), ...profile, '--', 'sh', '-c', `cat ${state}/host/lock/owner.json ${state}/dsh.log`], { encoding: 'utf8' })
    assert.doesNotMatch(out.stdout, /HOST-CANARY/)
    assert.match(out.stdout, /LOG-CANARY/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the runner: without bwrap, commands are refused with the reason, never run unmasked', () => {
  const { runnerCommand, runnerFailureSignatures } = sandboxConfig({ HOME: '/nonexistent-home' })
  const out = spawnSync(runnerCommand[0], [...runnerCommand.slice(1), '--ro-bind', '/', '/', '--', 'echo', 'RAN'], { encoding: 'utf8', env: { PATH: '/nonexistent' } })
  assert.equal(out.status, 126)
  assert.doesNotMatch(out.stdout, /RAN/)
  assert.ok(runnerFailureSignatures.some((s) => out.stderr.startsWith(s)), out.stderr)
  assert.match(out.stderr, /bubblewrap/)
})

test('the guard: ~ paths, apply_patch paths and office inputs are checked too', () => {
  const dir = home()
  try {
    const hidden = hiddenPaths({ HOME: dir }, {})
    const cwd = join(dir, 'proj')
    assert.match(refusal('read', { file_path: '~/.ssh/id_test' }, hidden, cwd, dir), /credential location/)
    assert.match(refusal('glob', { pattern: '*', path: '~/.ssh' }, hidden, cwd, dir), /credential location/)
    const patch = (line) => `*** Begin Patch\n${line}\n@@\n-a\n+b\n*** End Patch`
    for (const line of ['*** Update File: ~/.netrc', `*** Delete File: ${dir}/.ssh/id_test`, '*** Add File: ../.ssh/authorized_keys', '*** Update File: README.md\n*** Move to: ../.ssh/x']) {
      assert.match(refusal('apply_patch', { input: patch(line) }, hidden, cwd, dir) ?? '', /credential location/, line)
    }
    assert.equal(refusal('apply_patch', { input: patch('*** Update File: README.md') }, hidden, cwd, dir), undefined)
    assert.match(refusal('office_render', { input: '~/.netrc' }, hidden, cwd, dir), /credential location/)
    assert.ok(hidden.includes(join(dir, '.claude.json')) && hidden.includes(join(dir, '.dsh/.env')) && hidden.includes(join(dir, '.npmrc')))
    assert.ok(hidden.includes(join(dir, '.codex/config.toml')) && hidden.includes(join(dir, '.codex/auth.json')))
    const custom = hiddenPaths({ HOME: dir, CODEX_HOME: '/custom/codex' }, {})
    assert.ok(custom.includes('/custom/codex/config.toml') && custom.includes('/custom/codex/auth.json'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the runner: the session bus, runtime dir and agent socket are out of reach', async (t) => {
  if (!bwrapUsable()) return t.skip('bwrap cannot create a sandbox here')
  const { createServer } = await import('node:net')
  const dir = home()
  const runtime = join(dir, 'run')
  mkdirSync(runtime, { mode: 0o700 })
  writeFileSync(join(runtime, 'bus-marker'), 'BUS-CANARY\n')
  // An agent socket inside the runtime dir (nested) and one outside it.
  const servers = []
  for (const p of [join(runtime, 'agent.sock'), join(dir, 'proj/agent.sock')]) {
    const s = createServer(() => {})
    await new Promise((r) => s.listen(p, r))
    servers.push(s)
  }
  try {
    const profile = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']
    for (const sock of servers.map((s) => s.address())) {
      const env = { HOME: dir, PATH: process.env.PATH, XDG_RUNTIME_DIR: runtime, SSH_AUTH_SOCK: sock, DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` }
      const { runnerCommand } = sandboxConfig(env)
      const out = spawnSync(runnerCommand[0], [...runnerCommand.slice(1), ...profile, '--', 'sh', '-c', `cat ${runtime}/bus-marker 2>&1; [ -S "${sock}" ] && echo SOCKET-VISIBLE; echo "agent=\${SSH_AUTH_SOCK:-unset} bus=\${DBUS_SESSION_BUS_ADDRESS:-unset}"; echo RAN`], { encoding: 'utf8', env })
      assert.equal(out.status, 0, out.stderr)
      assert.match(out.stdout, /RAN/, 'a nested socket must not break the command')
      assert.doesNotMatch(out.stdout, /BUS-CANARY|SOCKET-VISIBLE/)
      assert.match(out.stdout, /agent=unset bus=unset/)
    }
  } finally {
    for (const s of servers) s.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('second review: whitespace before a patch header, grep with include, a trailing slash', () => {
  const dir = home()
  try {
    const hidden = hiddenPaths({ HOME: dir }, {})
    const cwd = join(dir, 'proj')
    for (const lead of [' ', '\t', ' ', '　']) {
      const input = `*** Begin Patch\n${lead}*** Add File: ${dir}/.ssh/authorized_keys\n+ssh-ed25519 AAAA\n*** End Patch`
      assert.match(refusal('apply_patch', { input }, hidden, cwd, dir) ?? '', /credential location/, JSON.stringify(lead))
    }
    // ripgrep searches hidden files whenever a glob matches them, even `*`.
    assert.match(refusal('grep', { pattern: 'x', path: dir, include: '*' }, hidden, cwd, dir) ?? '', /would read/)
    assert.equal(refusal('grep', { pattern: 'x', path: dir }, hidden, cwd, dir), undefined)
    assert.equal(refusal('grep', { pattern: 'x', include: '*.md' }, hidden, cwd, dir), undefined, 'the workspace holds no hidden path')
    const list = hiddenPaths({ HOME: '/home/u' }, { hiddenPaths: ['/home/u/', '/home/u//', '~/', '/srv/x/'] })
    assert.ok(!list.some((p) => p === '/home/u' || p === '/home/u/' || p === '/home/u//'), list.join(' '))
    assert.ok(list.includes('/srv/x'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
