// The pipeline itself: a curated plugin that dsh's preflight rejects is
// reported and left out of what ships; marked required, it fails the run.
// Runs the pipeline in --only-compat mode against the currently pinned dsh.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmdirSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copySkipped } from '../copy-skip.mjs'

const repo = resolve(import.meta.dirname, '../..')
const pinned = JSON.parse(readFileSync(join(repo, 'runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']

function copySource(tree) {
  cpSync(repo, tree, { recursive: true, filter: (src) => !copySkipped(repo, src) || src === repo })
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
  // Nothing compatible was offered, so nothing enters the generated index.
  assert.deepEqual(report.pluginIndex, [])
})

test('copySkipped excludes only scratch directories at the repo root', () => {
  assert.equal(copySkipped('/example/dist', '/example/dist'), false)
  for (const dir of ['tmp', '.cache']) {
    assert.equal(copySkipped(repo, join(repo, dir, 'agent.sock')), true)
    assert.equal(copySkipped(repo, join(repo, 'nested', dir, 'keep.txt')), false)
  }
  assert.equal(copySkipped(repo, join(repo, 'nested', 'node_modules')), true)
})

test('disposable scratch under tmp/ and .cache/ does not break the source copy', () => {
  // Agents keep scratch sockets under the checkout's tmp/ and .cache/; the
  // recursive copy must leave both out instead of failing on them.
  const parents = ['tmp', '.cache'].map((dir) => join(repo, dir))
  const existed = parents.map((dir) => existsSync(dir))
  const scratch = parents.map((dir) => join(dir, `.pipeline-copy-${process.pid}`))
  const holders = []
  try {
    for (const dir of scratch) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'scratch.txt'), 'scratch\n')
      const sock = join(dir, 'agent.sock')
      // Listen on a relative name from the scratch directory so a long checkout
      // path cannot exceed the Unix-socket path limit.
      const holder = spawn(process.execPath, ['-e', "require('node:net').createServer().listen('agent.sock'); setInterval(() => {}, 1e6)"], { cwd: dir, stdio: 'ignore' })
      holders.push(holder)
      for (let i = 0; i < 200 && !existsSync(sock); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
      assert.ok(existsSync(sock), 'could not create the scratch socket')
    }
    const { code, report, out } = runPipeline(false)
    assert.equal(code, 0, out.slice(-1500))
    assert.equal(report.ok, true)
  } finally {
    for (const holder of holders) holder.kill('SIGTERM')
    for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
    parents.forEach((dir, i) => {
      if (existed[i]) return
      try { rmdirSync(dir) } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error }
    })
  }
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
  mkdirSync(join(tree, 'bundle'), { recursive: true })
  mkdirSync(join(tree, 'plugins'), { recursive: true })
  mkdirSync(join(tree, 'scripts'), { recursive: true })
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  mkdirSync(join(tree, 'vendor', arch, 'node/lib/node_modules/npm/bin'), { recursive: true })
  writeFileSync(join(tree, 'scripts/fetch-vendor.mjs'), '')
  writeFileSync(join(tree, 'vendor', arch, 'node/lib/node_modules/npm/bin/npm-cli.js'), [
    "if (process.argv[2] === '--version') { console.log('11.0.0'); process.exit(0) }",
    "console.error('npm fixture: registry disabled'); process.exit(1)",
    '',
  ].join('\n'))
  for (const f of readdirSync(join(repo, 'pipeline')).filter((n) => n.endsWith('.mjs'))) writeFileSync(join(tree, 'pipeline', f), readFileSync(join(repo, 'pipeline', f)))
  writeFileSync(join(tree, 'runtime/package.json'), readFileSync(join(repo, 'runtime/package.json')))
  writeFileSync(join(tree, 'bundle/package.json'), JSON.stringify({ dependencies: { '@deepseek-ai/dsh-subagent-acp': '0.0.0' } }))
  writeFileSync(join(tree, 'plugins/package.json'), JSON.stringify({ dependencies: { '@deepseek-ai/dsh-client-ui-primitives': '0.0.0' } }))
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
    saved({})
    const r = run()
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /already passed at then/)
    assert.match(run('--skip-app').stdout, /already passed/, 'a full pass covers a lighter run')
    const applying = run('--apply')
    assert.notEqual(applying.status, 0, '--apply must run the pipeline instead of reusing the pass and exiting')
    assert.doesNotMatch(applying.stdout, /already passed/, '--apply must reach the scratch candidate')
    const applyingReport = JSON.parse(readFileSync(join(reports, '9.9.9-test-edge.json'), 'utf8'))
    assert.equal(applyingReport.ok, false)
    assert.equal(applyingReport.checks.at(-1).name, 'resolve candidate bundle packages', '--apply must reach the scratch candidate')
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
    assert.equal(bundle.dependencies['@deepseek-ai/dsh-browser-use'], '9.9.9-test')
    assert.equal(bundle.dependencies['@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'], '9.9.9-test')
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
    // --apply is the only path that copies the generated index to the checkout,
    // alongside the normal pin files. The empty curated list yields a valid,
    // empty format-1 document.
    const generatedIndex = join(tree, 'packaging/plugin-index.json')
    assert.ok(existsSync(generatedIndex), '--apply did not copy packaging/plugin-index.json')
    const index = JSON.parse(readFileSync(generatedIndex, 'utf8'))
    assert.equal(index.format, 1)
    assert.deepEqual(index.plugins, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('--only-compat --apply refuses a candidate other than the pin before any scratch install', () => {
  // Applying moves the checkout pins, which only a full run's end-to-end checks
  // may justify; the compat-only apply exists to regenerate the current index.
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  try {
    const r = spawnSync(process.execPath, [join(repo, 'pipeline/upgrade.mjs'), '--candidate', '9.9.9-test', '--force', '--only-compat', '--apply'], {
      env: { ...process.env, XDG_STATE_HOME: join(dir, 'state') }, encoding: 'utf8', timeout: 60_000,
    })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    const report = JSON.parse(readFileSync(join(dir, 'state/dsh-linux-pipeline/latest.json'), 'utf8'))
    assert.equal(report.workDir, undefined, 'a scratch tree was created')
    assert.deepEqual(report.checks.map((c) => c.name), ['only-compat apply'])
    assert.match(report.checks[0].detail, /only the pinned/)
    assert.notEqual(report.applied, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a custom curated list is the whole admission: the checkout list and its history never leak in', () => {
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  const tree = join(dir, 'repo')
  try {
    copySource(tree)
    // History for a plugin the checkout admits but the custom list does not.
    writeFileSync(join(tree, 'packaging/plugin-index.json'), JSON.stringify({ format: 1, title: 'DSH Linux Curated', plugins: [
      { name: '@deepseek-ai/dsh-notion', versions: [{ version: '0.2.2-rc.5', publishTimestamp: 1, source: { type: 'npm' }, engines: { dsh: '0.2.2-rc.5' } }] },
    ] }))
    const curated = join(dir, 'curated.json')
    writeFileSync(curated, JSON.stringify({ plugins: [
      { package: 'dsh-linux-fixture-incompatible', path: 'test/fixtures/incompatible-plugin', required: false },
    ] }))
    const r = spawnSync(process.execPath, [join(tree, 'pipeline/upgrade.mjs'), '--candidate', pinned, '--force', '--only-compat'], {
      env: { ...process.env, DSH_LINUX_CURATED: curated, XDG_STATE_HOME: join(dir, 'state') }, encoding: 'utf8', timeout: 900_000,
    })
    assert.equal(r.status, 0, (r.stdout + r.stderr).slice(-2000))
    const report = JSON.parse(readFileSync(join(dir, 'state/dsh-linux-pipeline/latest.json'), 'utf8'))
    assert.deepEqual(report.pluginIndex, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a failing generator stops the run at the generate plugin index check', () => {
  // The pipeline wraps generation in `check`, which must record the failure and
  // exit non-zero. This drives the real entrypoint with a sabotaged scratch
  // `pipeline/plugin-index.mjs` whose generator always throws: no production test
  // hook, just a replaced module in the throwaway tree.
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  const tree = join(dir, 'repo')
  try {
    copySource(tree)
    writeFileSync(join(tree, 'pipeline/plugin-index.mjs'), `export function curatedSource(entry, candidate) {\n  if (entry.path) return { name: entry.package, publishable: false }\n  const version = entry.version === 'match-dsh' ? candidate : entry.version\n  return { name: entry.package, version, spec: entry.package + '@' + version, source: { type: 'npm' }, channel: 'npm' }\n}\nexport async function generatePluginIndex() {\n  throw new Error('GEN_SENTINEL')\n}\n`)
    const curated = join(dir, 'curated.json')
    writeFileSync(curated, JSON.stringify({ plugins: [
      { package: 'dsh-linux-fixture-incompatible', path: 'test/fixtures/incompatible-plugin', required: false },
    ] }))
    const r = spawnSync(process.execPath, [join(tree, 'pipeline/upgrade.mjs'), '--candidate', pinned, '--force', '--only-compat'], {
      env: { ...process.env, DSH_LINUX_CURATED: curated, XDG_STATE_HOME: join(dir, 'state') }, encoding: 'utf8', timeout: 900_000,
    })
    assert.equal(r.status, 1, (r.stdout + r.stderr).slice(-2000))
    const report = JSON.parse(readFileSync(join(dir, 'state/dsh-linux-pipeline/latest.json'), 'utf8'))
    const gen = report.checks.find((c) => c.name === 'generate plugin index')
    assert.ok(gen, 'no generate plugin index check was recorded')
    assert.equal(gen.ok, false)
    assert.match(gen.detail, /GEN_SENTINEL/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('an unloadable connector list fails the upstream package check by name', () => {
  // The check reads plugins/src/official-connectors.js from the copy. If that
  // fails, the run must still end through `check` and write its report.
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  const tree = join(dir, 'repo')
  try {
    copySource(tree)
    writeFileSync(join(tree, 'plugins/src/official-connectors.js'), `throw new Error('REGISTRY_SENTINEL')\n`)
    const curated = join(dir, 'curated.json')
    writeFileSync(curated, JSON.stringify({ plugins: [] }))
    const r = spawnSync(process.execPath, [join(tree, 'pipeline/upgrade.mjs'), '--candidate', pinned, '--force', '--only-compat'], {
      env: { ...process.env, DSH_LINUX_CURATED: curated, XDG_STATE_HOME: join(dir, 'state') }, encoding: 'utf8', timeout: 900_000,
    })
    assert.equal(r.status, 1, (r.stdout + r.stderr).slice(-2000))
    const report = JSON.parse(readFileSync(join(dir, 'state/dsh-linux-pipeline/latest.json'), 'utf8'))
    const upstream = report.checks.find((c) => c.name === 'upstream packages resolve to the versions dsh uses')
    assert.ok(upstream, 'no upstream package check was recorded')
    assert.equal(upstream.ok, false)
    assert.match(upstream.detail, /REGISTRY_SENTINEL/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the compatibility preflight checks the installed name and exact version', () => {
  // DSH_LINUX_COMPAT_NAME/VERSION drive compat.test.mjs's identity branch: after
  // a clean install the installed package must match the expected identity. A
  // matching run passes; a mismatched expected version fails. Run as a child so
  // the module-scope env of compat.test.mjs is the exact env the pipeline sets.
  const dir = mkdtempSync(join(homedir(), '.cache', 'dsh-linux-pipeline-test-'))
  try {
    mkdirSync(join(dir, 'plugin'), { recursive: true })
    // A permissive engines range so a future dsh minor never refuses the fixture.
    writeFileSync(join(dir, 'plugin/package.json'), JSON.stringify({ name: 'dsh-linux-fixture-compatible', version: '1.2.3', private: true, type: 'module', main: 'index.js', engines: { dsh: '>=0.0.1' } }))
    writeFileSync(join(dir, 'plugin/index.js'), 'export function apply() {}\n')
    const run = (version) => {
      // Like the pipeline's childEnv: a nested `node --test` that inherits
      // NODE_TEST_CONTEXT reports to this parent and skips running, so drop it
      // (and outer npm lifecycle vars) before spawning the preflight child.
      const env = { ...process.env, DSH_LINUX_COMPAT_SPEC: join(dir, 'plugin'), DSH_LINUX_COMPAT_NAME: 'dsh-linux-fixture-compatible', DSH_LINUX_COMPAT_VERSION: version }
      delete env.NODE_TEST_CONTEXT
      for (const k of Object.keys(env)) if (/^npm_(config|lifecycle|package)_/i.test(k)) delete env[k]
      return spawnSync(process.execPath, ['--test', 'pipeline/test/compat.test.mjs'], { cwd: repo, encoding: 'utf8', timeout: 400_000, env })
    }
    const ok = run('1.2.3')
    assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`.slice(-1500))
    const bad = run('9.9.9')
    assert.notEqual(bad.status, 0, `${bad.stdout}${bad.stderr}`.slice(-1500))
    assert.match(bad.stdout + bad.stderr, /expected version|9\.9\.9|actual: '1\.2\.3'|dsh-linux-fixture-compatible/)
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
