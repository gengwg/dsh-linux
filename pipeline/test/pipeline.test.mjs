// The pipeline itself: a curated plugin that dsh's preflight rejects is
// reported and left out of what ships; marked required, it fails the run.
// Runs the pipeline in --only-compat mode against the currently pinned dsh.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'

const repo = resolve(import.meta.dirname, '../..')
const pinned = JSON.parse(readFileSync(join(repo, 'runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']

function copySource(tree) {
  cpSync(repo, tree, { recursive: true, filter: (src) => !['node_modules', 'vendor', 'dist', '.git', '.cache'].includes(src.split('/').pop()) || src === repo })
  symlinkSync(resolve(repo, 'vendor'), join(tree, 'vendor'), 'dir')
}

function runPipeline(required, path = 'test/fixtures/incompatible-plugin') {
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  const curated = join(dir, 'curated.json')
  writeFileSync(curated, JSON.stringify({ plugins: [
    { package: 'dsh-linux-fixture-incompatible', path, required },
  ] }))
  const state = join(dir, 'state')
  const r = spawnSync(process.execPath, [join(repo, 'pipeline/upgrade.mjs'), '--candidate', pinned, '--force', '--only-compat'], {
    env: { ...process.env, DSH_LINUX_CURATED: curated, XDG_STATE_HOME: state }, encoding: 'utf8', timeout: 900_000,
  })
  const report = JSON.parse(readFileSync(join(state, 'dsh-linux-pipeline/latest.json'), 'utf8'))
  rmSync(dir, { recursive: true, force: true })
  return { code: r.status, report, out: r.stdout + r.stderr }
}

test('an incompatible curated plugin is reported and not offered', () => {
  const { code, report, out } = runPipeline(false)
  assert.equal(code, 0, out.slice(-1500))
  assert.equal(report.curated[0].status, 'incompatible')
  assert.deepEqual(report.offered, [])
})

test('a required curated plugin that is incompatible fails the run', () => {
  const { code, report } = runPipeline(true)
  assert.equal(code, 1)
  assert.equal(report.ok, false)
  assert.match(report.checks.at(-1).name, /curated plugin/)
})

test('a curated plugin that fails to install for another reason fails the run, even if optional', () => {
  // A missing package stands in for a missing pnpm or a network error: dsh's
  // preflight never judged it, so it must not be reported as incompatible.
  const { code, report } = runPipeline(false, 'test/fixtures/does-not-exist')
  assert.equal(code, 1)
  assert.equal(report.curated[0].status, 'error')
  assert.match(report.checks.at(-1).name, /curated plugin/)
})

test('a pass is reused only for the same clean commit and an equally thorough run', () => {
  // A throwaway clean repo holding just what the skip decision reads.
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  const tree = join(dir, 'repo')
  mkdirSync(join(tree, 'pipeline'), { recursive: true })
  mkdirSync(join(tree, 'runtime'), { recursive: true })
  for (const f of ['upgrade.mjs', 'lock.mjs']) writeFileSync(join(tree, 'pipeline', f), readFileSync(join(repo, 'pipeline', f)))
  writeFileSync(join(tree, 'runtime/package.json'), readFileSync(join(repo, 'runtime/package.json')))
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: tree, encoding: 'utf8' })
  git('init', '-q'); git('add', '.'); git('commit', '-q', '-m', 'x')
  const commit = git('rev-parse', 'HEAD').stdout.trim()
  const reports = join(dir, 'state/dsh-linux-pipeline')
  mkdirSync(reports, { recursive: true })
  const run = (...extra) => spawnSync(process.execPath, [join(tree, 'pipeline/upgrade.mjs'), '--candidate', '9.9.9-test', '--channel', 'edge', '--build', ...extra], {
    env: { ...process.env, XDG_STATE_HOME: join(dir, 'state') }, encoding: 'utf8', timeout: 60_000,
  })
  const saved = (fields) => writeFileSync(join(reports, '9.9.9-test-edge.json'), JSON.stringify({ ok: true, finishedAt: 'then', commit, mode: 'full', checks: [{ name: 'build .deb', ok: true }], ...fields }))
  // Each of these must go ahead (and fails here, since 9.9.9-test does not exist).
  try {
    saved({ checks: [{ name: 'install', ok: true }] })
    assert.doesNotMatch(run().stdout, /already passed/, 'passed without a build')
    saved({ commit: '0000000' })
    assert.doesNotMatch(run().stdout, /already passed/, 'another commit')
    saved({ mode: 'compat' })
    assert.doesNotMatch(run().stdout, /already passed/, 'a compat-only pass')
    saved({})
    writeFileSync(join(tree, 'pipeline/extra.txt'), 'uncommitted')
    assert.doesNotMatch(run().stdout, /already passed/, 'a dirty tree')
    rmSync(join(tree, 'pipeline/extra.txt'))
    const r = run()
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /already passed at then/)
    assert.match(run('--skip-app').stdout, /already passed/, 'a full pass covers a lighter run')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a candidate updates the selected bundle ACP pin before dependency installation', () => {
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  let work
  try {
    const r = spawnSync(process.execPath, [join(repo, 'pipeline/upgrade.mjs'), '--candidate', '9.9.9-test', '--channel', 'edge'], {
      env: { ...process.env, XDG_STATE_HOME: join(dir, 'state'), DSH_LINUX_KEEP_WORK: '1' }, encoding: 'utf8', timeout: 60_000,
    })
    assert.notEqual(r.status, 0, 'the nonexistent candidate should fail installation')
    const report = JSON.parse(readFileSync(join(dir, 'state/dsh-linux-pipeline/latest.json'), 'utf8'))
    work = report.workDir
    assert.equal(report.checks.at(-1).name, 'resolve candidate bundle packages')
    const bundle = JSON.parse(readFileSync(join(work, 'bundle/package.json'), 'utf8'))
    assert.equal(bundle.dependencies['@deepseek-ai/dsh-subagent-acp'], '9.9.9-test')
    const plugins = JSON.parse(readFileSync(join(work, 'plugins/package.json'), 'utf8'))
    assert.equal(plugins.dependencies['@deepseek-ai/dsh-client-ui-primitives'], '9.9.9-test')
  } finally {
    if (work) rmSync(work, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('dist-tag discovery uses the vendored npm, not an expired host npm on PATH', () => {
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  const tree = join(dir, 'repo')
  try {
    copySource(tree)
    writeFileSync(join(tree, 'runtime/package.json'), JSON.stringify({ dependencies: { '@deepseek-ai/dsh': '999.0.0' } }))
    writeFileSync(join(tree, 'scripts/fetch-vendor.mjs'), '')
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const hostNpmCalled = join(dir, 'host-npm-called')
    writeFileSync(join(bin, 'npm'), `#!/bin/sh\ntouch '${hostNpmCalled}'\necho 'EEXPIREDSIGNATUREKEY' >&2\nexit 1\n`, { mode: 0o755 })
    const state = join(dir, 'state')
    const r = spawnSync(process.execPath, [join(tree, 'pipeline/upgrade.mjs'), '--channel', 'stable'], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: state }, encoding: 'utf8', timeout: 60_000,
    })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(existsSync(hostNpmCalled), false, 'the pipeline fell back to the host npm')
    const report = JSON.parse(readFileSync(join(state, 'dsh-linux-pipeline/latest.json'), 'utf8'))
    assert.equal(report.ok, true)
    assert.match(report.checks[0].detail, /older than the pinned/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the next channel resolves npm’s next dist-tag', () => {
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  const tree = join(dir, 'repo')
  try {
    copySource(tree)
    writeFileSync(join(tree, 'runtime/package.json'), JSON.stringify({ dependencies: { '@deepseek-ai/dsh': '999.0.0' } }))
    writeFileSync(join(tree, 'scripts/fetch-vendor.mjs'), '')
    const state = join(dir, 'state')
    const r = spawnSync(process.execPath, [join(tree, 'pipeline/upgrade.mjs'), '--channel', 'next'], {
      env: { ...process.env, XDG_STATE_HOME: state }, encoding: 'utf8', timeout: 60_000,
    })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const report = JSON.parse(readFileSync(join(state, 'dsh-linux-pipeline/latest.json'), 'utf8'))
    const npmCli = resolve(repo, 'vendor/x64/node/lib/node_modules/npm/bin/npm-cli.js')
    const tags = JSON.parse(execFileSync(process.execPath, [npmCli, 'view', '@deepseek-ai/dsh', 'dist-tags', '--json'], { encoding: 'utf8' }))
    assert.equal(report.channel, 'next')
    assert.equal(report.candidate, tags.next)
    assert.equal(report.ok, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('--apply synchronizes the installed runtime and generated presets in the checkout', () => {
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  const tree = join(dir, 'repo')
  try {
    copySource(tree)
    const stale = join(tree, 'runtime/node_modules/@deepseek-ai/dsh')
    mkdirSync(stale, { recursive: true })
    writeFileSync(join(stale, 'package.json'), JSON.stringify({ version: '0.0.1' }))
    writeFileSync(join(tree, 'bundle/generated/presets.patch.yml'), '# GENERATED from @deepseek-ai/dsh-web-app@0.0.1\n')
    const curated = join(dir, 'curated.json')
    writeFileSync(curated, JSON.stringify({ plugins: [] }))
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const hostNpmCalled = join(dir, 'host-npm-called')
    writeFileSync(join(bin, 'npm'), `#!/bin/sh\ntouch '${hostNpmCalled}'\necho 'EEXPIREDSIGNATUREKEY' >&2\nexit 1\n`, { mode: 0o755 })
    const r = spawnSync(process.execPath, [join(tree, 'pipeline/upgrade.mjs'), '--candidate', pinned, '--force', '--skip-app', '--apply'], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: join(dir, 'state'), DSH_LINUX_CURATED: curated }, encoding: 'utf8', timeout: 900_000,
    })
    assert.equal(r.status, 0, (r.stdout + r.stderr).slice(-2000))
    assert.equal(existsSync(hostNpmCalled), false, 'an apply operation fell back to the host npm')
    assert.equal(JSON.parse(readFileSync(join(stale, 'package.json'), 'utf8')).version, pinned)
    const header = new RegExp(`dsh-web-app@${pinned.replaceAll('.', '\\.')}`)
    assert.match(readFileSync(join(tree, 'bundle/generated/presets.patch.yml'), 'utf8'), header)
    assert.match(readFileSync(join(tree, 'runtime/node_modules/dsh-linux-bundle/generated/presets.patch.yml'), 'utf8'), header)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a dist-tag that moved behind the pin is not an upgrade, and a malformed version is refused', () => {
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  try {
    const run = (candidate) => spawnSync(process.execPath, [join(repo, 'pipeline/upgrade.mjs'), '--candidate', candidate], { env: { ...process.env, XDG_STATE_HOME: join(dir, 'state') }, encoding: 'utf8', timeout: 60_000 })
    const older = run('0.0.1')
    assert.equal(older.status, 0, older.stderr)
    const report = JSON.parse(readFileSync(join(dir, 'state/dsh-linux-pipeline/latest.json'), 'utf8'))
    assert.match(report.checks[0].detail, /older than the pinned/)
    assert.equal(report.checks.some((c) => c.name === 'build .deb'), false)
    const bad = run("1.0.0'; touch /tmp/x; '")
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /unexpected dsh version/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
