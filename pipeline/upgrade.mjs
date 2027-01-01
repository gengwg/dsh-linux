#!/usr/bin/env node
// Upgrade pipeline: try a new upstream dsh release against this repo and say
// whether it is safe to ship. Runs everything in a scratch copy of the repo;
// the checkout changes only with --apply, and only after every check passed.
//
//   node pipeline/upgrade.mjs [--channel stable|edge|next] [--candidate <version>]
//                             [--apply] [--build] [--skip-app] [--only-compat] [--force]
//
// stable follows npm's `latest` dist-tag, edge `alpha`, next `next`. Exit 0:
// the candidate passed (or nothing to do); 1: a check failed (report says which).
// `--only-compat` stops after install, coherence, curated preflight and plugin
// index generation. Combined with `--apply` it is allowed only for the pinned
// release (`--candidate <pin> --force`) and regenerates the checked-in index
// without moving any pin; a new release reaches the checkout only through a run
// that also passed the end-to-end checks.
import { createRequire } from 'node:module'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { dropFollowed } from './lock.mjs'
import { e2eCheck, e2eSuites } from './e2e-suites.mjs'
import { curatedSource, generatePluginIndex } from './plugin-index.mjs'
import { auditSignatures } from './registry-retry.mjs'
import { provideShellDeps } from './shell-deps.mjs'
import { COPY_SKIP } from './copy-skip.mjs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

const repo = resolve(import.meta.dirname, '..')
const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
const vendorNode = join(repo, 'vendor', arch, 'node')
const npmCli = join(vendorNode, 'lib/node_modules/npm/bin/npm-cli.js')
const { values: opt } = parseArgs({ options: {
  channel: { type: 'string', default: 'stable' }, candidate: { type: 'string' }, apply: { type: 'boolean' },
  build: { type: 'boolean' }, 'skip-app': { type: 'boolean' }, force: { type: 'boolean' },
  // Stop after the install, coherence and plugin compatibility checks.
  'only-compat': { type: 'boolean' },
} })
const TAGS = { stable: 'latest', edge: 'alpha', next: 'next' }
if (!TAGS[opt.channel]) throw new Error(`unknown channel ${opt.channel}`)

// Never pass a parent test runner's context down: a nested `node --test` that
// inherits NODE_TEST_CONTEXT reports to that parent and exits 0 whatever happens.
// Likewise drop an outer npm's npm_config_* (as under `npm test`): the inner
// npm would read them as its own flags.
const childEnv = (env = process.env) => {
  const e = { ...env }
  delete e.NODE_TEST_CONTEXT
  for (const k of Object.keys(e)) if (/^npm_(config|lifecycle|package)_/i.test(k)) delete e[k]
  return e
}
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...o, env: childEnv(o.env) })
const npm = (args, o = {}) => sh(process.execPath, [npmCli, ...args], o)
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))
const current = readJson(join(repo, 'runtime/package.json')).dependencies['@deepseek-ai/dsh']

// The pinned Node ships npm too: the host's npm can be too old to verify
// current registry signatures, and npx would introduce an unpinned download.
let npmVersion
function ensureNpm() {
  if (npmVersion) return
  execFileSync(process.execPath, [join(repo, 'scripts/fetch-vendor.mjs')], { stdio: ['ignore', 'inherit', 'inherit'] })
  npmVersion = execFileSync(process.execPath, [npmCli, '--version'], { encoding: 'utf8' }).trim()
  if (Number(npmVersion.split('.')[0]) < 11) throw new Error(`vendored npm ${npmVersion} is too old; npm 11 or newer is required`)
}
if (!opt.candidate) ensureNpm()
const candidate = opt.candidate ?? JSON.parse(execFileSync(process.execPath, [npmCli, 'view', '@deepseek-ai/dsh', 'dist-tags', '--json'], { encoding: 'utf8' }))[TAGS[opt.channel]]
// It names files and reaches notices on another machine: a plain version only.
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(candidate ?? '')) throw new Error(`unexpected dsh version ${JSON.stringify(candidate)}`)
// The tree under test: a pass is reused only for the same clean commit, and
// only from a run at least as thorough as this one.
const dirty = sh('git', ['status', '--porcelain'], { cwd: repo }).stdout?.trim() !== ''
const commit = dirty ? undefined : sh('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout?.trim() || undefined
const MODES = ['compat', 'no-app', 'full']
const mode = opt['only-compat'] ? 'compat' : opt['skip-app'] ? 'no-app' : 'full'

// semver order with prereleases: 0.2.2-rc.5 < 0.2.2 < 0.2.3-alpha.1
const parse = (v) => { const [core, pre] = v.split('-'); return { core: core.split('.').map(Number), pre: pre ? pre.split('.') : [] } }
function cmp(a, b) {
  const x = parse(a); const y = parse(b)
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i]
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (x.pre[i] === undefined) return -1
    if (y.pre[i] === undefined) return 1
    const n = Number(x.pre[i]) - Number(y.pre[i])
    if (!Number.isNaN(n) && n !== 0) return n
    if (Number.isNaN(n) && x.pre[i] !== y.pre[i]) return x.pre[i] < y.pre[i] ? -1 : 1
  }
  return 0
}

const report = { channel: opt.channel, current, candidate, commit, mode, startedAt: new Date().toISOString(), checks: [], ok: false }
const outDir = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local/state'), 'dsh-linux-pipeline')
mkdirSync(outDir, { recursive: true })

function finish(code) {
  report.finishedAt = new Date().toISOString()
  // The scratch copy is kept only on request (DSH_LINUX_KEEP_WORK=1) for debugging.
  if (report.workDir && process.env.DSH_LINUX_KEEP_WORK !== '1') rmSync(report.workDir, { recursive: true, force: true })
  const file = join(outDir, `${candidate}-${opt.channel}.json`)
  // Whole files only: the watcher may read while this runs.
  for (const f of [file, join(outDir, 'latest.json')]) {
    writeFileSync(`${f}.tmp`, `${JSON.stringify(report, null, 2)}\n`)
    renameSync(`${f}.tmp`, f)
  }
  const lines = [`dsh ${current} -> ${candidate} (${opt.channel}): ${report.ok ? 'PASS' : 'FAIL'}`]
  for (const c of report.checks) lines.push(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.detail ? `: ${c.detail}` : ''}`)
  if (report.guides?.length) lines.push(`  upstream upgrade guides to review: ${report.guides.join(', ')}`)
  console.log(`${lines.join('\n')}\nreport: ${file}`)
  process.exit(code)
}

function check(name, fn) {
  let result
  try { result = fn() } catch (error) { result = { ok: false, detail: error.message.split('\n').slice(0, 6).join(' | ') } }
  report.checks.push({ name, ...result })
  if (!result.ok) finish(1)
  return result
}

// Last lines of a test runner's output, enough to see what failed.
const tail = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').filter((l) => !/^\s*✔/.test(l) && /✖|not ok|Error|fail/i.test(l)).slice(0, 6).join(' | ')

// Without end-to-end checks a compat-only run must never move the pins.
if (opt['only-compat'] && opt.apply && candidate !== current) {
  report.checks.push({ name: 'only-compat apply', ok: false, detail: `--only-compat --apply regenerates the index for only the pinned ${current}; ${candidate} needs a run with the end-to-end checks` })
  finish(1)
}
if (candidate === current && !opt.force) {
  const r = sh('sh', [join(repo, 'scripts/dev-install.sh')], { cwd: repo, env: { ...process.env, PATH: `${join(vendorNode, 'bin')}:${process.env.PATH}` } })
  if (r.status !== 0) {
    report.checks.push({ name: 'synchronize checkout runtime', ok: false, detail: `runtime synchronization failed: ${tail(r) || r.stderr.slice(-300)}` })
    finish(1)
  }
  report.ok = true
  report.checks.push({ name: 'up to date', ok: true, detail: `pinned ${current} is the ${opt.channel} release` })
  finish(0)
}
// A dist-tag moved behind the pin is not an upgrade.
if (cmp(candidate, current) < 0 && !opt.force) {
  report.ok = true
  report.checks.push({ name: 'up to date', ok: true, detail: `the ${opt.channel} release ${candidate} is older than the pinned ${current}` })
  finish(0)
}

// The timer fires every few hours; a candidate that already passed (with a
// build, when one is asked for) is not tested again. Failures are retried.
const previous = join(outDir, `${candidate}-${opt.channel}.json`)
if (!opt.force && !opt.apply && existsSync(previous)) {
  const last = readJson(previous)
  if (last.ok && commit && last.commit === commit && MODES.indexOf(last.mode) >= MODES.indexOf(mode) && (!opt.build || last.checks.some((c) => c.name === 'build .deb' && c.ok))) {
    console.log(`dsh ${current} -> ${candidate} (${opt.channel}): already passed at ${last.finishedAt}; --force to test again`)
    process.exit(0)
  }
}

ensureNpm()
report.npm = npmVersion

// 1. Scratch copy of the repo with the candidate pinned.
const work = mkdtempSync(join(homedir(), '.cache', `dsh-linux-pipeline-${candidate}-`))
report.workDir = work
const skip = new Set(COPY_SKIP)
cpSync(repo, work, { recursive: true, filter: (src) => !skip.has(src.split('/').pop()) || src === repo })
symlinkSync(join(repo, 'vendor'), join(work, 'vendor'))
const runtimePkg = readJson(join(work, 'runtime/package.json'))
runtimePkg.dependencies['@deepseek-ai/dsh'] = candidate
// npm rejects a prerelease such as 0.4.1-alpha.1 for a peer range that does not
// name 0.4.1, then fails or installs a second dsh. The plugin's engines.dsh,
// checked below with prereleases included, decides whether it is supported.
runtimePkg.overrides = { ...runtimePkg.overrides, 'dsh-noca': { '@deepseek-ai/dsh-tools': candidate } }
writeFileSync(join(work, 'runtime/package.json'), `${JSON.stringify(runtimePkg, null, 2)}\n`)
const bundlePkg = readJson(join(work, 'bundle/package.json'))
const bundleDshPackages = ['@deepseek-ai/dsh-subagent-acp', '@deepseek-ai/dsh-browser-use', '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp']
for (const pkg of bundleDshPackages) bundlePkg.dependencies[pkg] = candidate
writeFileSync(join(work, 'bundle/package.json'), `${JSON.stringify(bundlePkg, null, 2)}\n`)
const pluginsPkg = readJson(join(work, 'plugins/package.json'))
pluginsPkg.dependencies['@deepseek-ai/dsh-client-ui-primitives'] = candidate
writeFileSync(join(work, 'plugins/package.json'), `${JSON.stringify(pluginsPkg, null, 2)}\n`)

// Keep the lockfile so third-party packages stay at the versions the last
// passing build shipped, except the ones lock.mjs lets follow upstream. A
// compat run for the pinned release follows nothing: it moves no pin.
const lockPath = join(work, 'runtime/package-lock.json')
const follow = !(opt['only-compat'] && candidate === current)
if (existsSync(lockPath)) writeFileSync(lockPath, `${JSON.stringify(dropFollowed(readJson(lockPath), { follow }), null, 2)}\n`)

check('resolve candidate bundle packages', () => {
  for (const pkg of [...bundleDshPackages, '@deepseek-ai/dsh-client-ui-primitives']) {
    const r = npm(['view', `${pkg}@${candidate}`, 'version'], { cwd: join(work, 'bundle') })
    if (r.status !== 0 || !r.stdout.trim()) return { ok: false, detail: `${pkg}: ${r.stderr.slice(-400)}` }
  }
  return { ok: true, detail: 'ACP, browser-use and client UI packages resolve' }
})

check('install candidate', () => {
  const r = npm(['install', '--install-links', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error', '--save-exact', `@deepseek-ai/dsh@${candidate}`], { cwd: join(work, 'runtime') })
  if (r.status !== 0 || !existsSync(join(work, 'runtime/node_modules/@deepseek-ai/dsh/lib/bin.js'))) return { ok: false, detail: r.stderr.slice(-400) }
  // The built-in providers' model lists come from this version.
  report.piAi = readJson(join(work, 'runtime/node_modules/@earendil-works/pi-ai/package.json')).version
  return { ok: true, detail: `model catalog: pi-ai ${report.piAi}` }
})

check('npm registry signatures', () => {
  const { result: r, attempts } = auditSignatures((args) => npm(args, { cwd: join(work, 'runtime') }))
  const summary = `${r.stdout}${r.stderr}`.trim().split('\n').filter((l) => /verified|invalid|missing/i.test(l)).join('; ')
  const tries = attempts > 1 ? ` (after ${attempts} attempts)` : ''
  return { ok: r.status === 0, detail: `${summary.slice(0, 300)}${tries}` }
})

check('regenerate presets from upstream', () => {
  const r = sh(process.execPath, [join(work, 'bundle/scripts/gen-presets.mjs'), join(work, 'runtime'), join(work, 'bundle/generated/presets.patch.yml')])
  if (r.status !== 0) return { ok: false, detail: r.stderr.slice(-400) }
  // The generated presets and local packages go into their runtime copies too.
  for (const name of ['dsh-linux-bundle', 'dsh-linux-plugins', 'dsh-history-nav', 'dsh-session-nav', 'dsh-dialog-drag']) rmSync(join(work, 'runtime/node_modules', name), { recursive: true, force: true })
  const s = npm(['install', '--install-links', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: join(work, 'runtime') })
  if (s.status !== 0) return { ok: false, detail: s.stderr.slice(-300) }
  const p = sh(process.execPath, [join(work, 'scripts/patch-account-launcher.mjs'), join(work, 'runtime')], { cwd: work })
  if (p.status !== 0) return { ok: false, detail: p.stderr.slice(-300) }
  const t = sh(process.execPath, [join(work, 'scripts/patch-session-title.mjs'), join(work, 'runtime')], { cwd: work })
  if (t.status !== 0) return { ok: false, detail: t.stderr.slice(-300) }
  const w = sh(process.execPath, [join(work, 'scripts/patch-workspace-activity-order.mjs'), join(work, 'runtime')], { cwd: work })
  if (w.status !== 0) return { ok: false, detail: w.stderr.slice(-300) }
  const m = sh(process.execPath, [join(work, 'scripts/patch-session-workspace-move.mjs'), join(work, 'runtime')], { cwd: work })
  if (m.status !== 0) return { ok: false, detail: m.stderr.slice(-300) }
  const folded = sh(process.execPath, [join(work, 'scripts/patch-workspace-folded-pending.mjs'), join(work, 'runtime')], { cwd: work })
  if (folded.status !== 0) return { ok: false, detail: folded.stderr.slice(-300) }
  const f = sh(process.execPath, [join(work, 'scripts/patch-model-failover.mjs'), join(work, 'runtime')], { cwd: work })
  if (f.status !== 0) return { ok: false, detail: f.stderr.slice(-300) }
  const c = sh(process.execPath, [join(work, 'scripts/patch-provider-error-classification.mjs'), join(work, 'runtime')], { cwd: work })
  if (c.status !== 0) return { ok: false, detail: c.stderr.slice(-300) }
  const e = sh(process.execPath, [join(work, 'scripts/patch-settings-expressions.mjs'), join(work, 'runtime')], { cwd: work })
  if (e.status !== 0) return { ok: false, detail: e.stderr.slice(-300) }
  const o = sh(process.execPath, [join(work, 'scripts/patch-openrouter-models.mjs'), join(work, 'runtime')], { cwd: work })
  if (o.status !== 0) return { ok: false, detail: o.stderr.slice(-300) }
  const b = sh(process.execPath, [join(work, 'scripts/patch-worktree-base.mjs'), join(work, 'runtime')], { cwd: work })
  if (b.status !== 0) return { ok: false, detail: b.stderr.slice(-300) }
  const k = sh(process.execPath, [join(work, 'scripts/patch-linux-shortcuts.mjs'), join(work, 'runtime')], { cwd: work })
  return { ok: k.status === 0, detail: k.status === 0 ? undefined : k.stderr.slice(-300) }
})

// Our plugins import upstream packages by name from the runtime's top level.
// That must be the exact copy dsh itself uses, or plugins load other code.
// Official connectors are named but never loaded: they install per profile.
// A load failure is rethrown inside the check so the run still reports it.
const connectors = await import(pathToFileURL(join(work, 'plugins/src/official-connectors.js')).href).then((m) => m.CONNECTOR_SERVERS, (error) => error)
check('upstream packages resolve to the versions dsh uses', () => {
  if (connectors instanceof Error) throw connectors
  const rt = join(work, 'runtime/node_modules')
  const dshDir = join(rt, '@deepseek-ai/dsh')
  const used = new Set()
  for (const dir of ['plugins/src', 'bundle']) {
    for (const f of readdirSync(join(work, dir), { recursive: true })) {
      if (!/\.(m?js|cjs|yml)$/.test(f)) continue
      for (const m of readFileSync(join(work, dir, f), 'utf8').matchAll(/@deepseek-ai\/[a-z0-9-]+/g)) used.add(m[0])
    }
  }
  const wrong = []
  for (const name of used) {
    if (Object.hasOwn(connectors, name)) continue
    const top = join(rt, name, 'package.json')
    if (!existsSync(top)) { wrong.push(`${name} missing at top level`); continue }
    const nested = join(dshDir, 'node_modules', name, 'package.json')
    const topV = readJson(top).version
    if (existsSync(nested) && readJson(nested).version !== topV) wrong.push(`${name} top ${topV} vs dsh ${readJson(nested).version}`)
  }
  return { ok: wrong.length === 0, detail: wrong.length ? wrong.join('; ') : `${used.size} packages` }
})

// dsh skips a plugin whose engines.dsh excludes it with only a log line, so the
// app would start without that feature.
check('bundled plugins accept the candidate', () => {
  const rt = join(work, 'runtime/node_modules')
  const semver = createRequire(join(work, 'runtime/package.json'))('semver')
  const refused = Object.keys(readJson(join(work, 'runtime/package.json')).dependencies)
    .map((name) => ({ name, range: readJson(join(rt, name, 'package.json')).engines?.dsh }))
    .filter(({ range }) => range !== undefined && !semver.satisfies(candidate, range, { includePrerelease: true }))
  return { ok: refused.length === 0, detail: refused.map(({ name, range }) => `${name} needs dsh ${range}`).join('; ') || undefined }
})

// Upstream records each breaking change as an upgrade guide; list the ones
// between the two versions so a human reads them before promoting to stable.
const guidesDir = join(work, 'runtime/node_modules/@deepseek-ai/dsh/docs/upgrade-guide')
if (existsSync(guidesDir)) {
  report.guides = readdirSync(guidesDir).filter((d) => d.startsWith('v') && cmp(d.slice(1), current) >= 0 && cmp(d.slice(1), candidate) < 0)
    .flatMap((v) => readdirSync(join(guidesDir, v)).map((item) => `${v}/${item}`))
}

const env = { ...process.env, DSH_LINUX_RUNTIME: join(work, 'runtime') }
const nodeTest = (files, extra = {}) => sh(process.execPath, ['--test', '--test-concurrency=1', ...files], { cwd: work, env: { ...env, ...extra }, timeout: 1_800_000 })
const tapResult = (r, emptyDetail) => {
  const output = `${r.stdout}\n${r.stderr}`
  const skipped = /^# skipped [1-9]/m.test(output)
  const passed = Number((output.match(/^# pass (\d+)/m) ?? [])[1] ?? 0)
  const ok = r.status === 0 && !skipped && passed > 0
  return { ok, detail: ok ? undefined : tail(r) || emptyDetail }
}

check('plugin unit tests', () => {
  symlinkSync(join(work, 'runtime/node_modules'), join(work, 'plugins/node_modules'))
  const files = readdirSync(join(work, 'plugins/test')).filter((f) => f.endsWith('.test.js')).map((f) => join('test', f))
  const r = sh(process.execPath, ['--test', ...files], { cwd: join(work, 'plugins'), timeout: 300_000 })
  return { ok: r.status === 0, detail: r.status === 0 ? undefined : tail(r) }
})

// TAP, because the counts are parsed: Node 24 picks the spec reporter even when piped.
check('session navigation tests against the candidate', () => {
  const r = nodeTest(['--test-reporter=tap', 'session-nav/test/nav.test.mjs', 'session-nav/test/upstream.test.mjs'], { DSH_NODE_MODULES: join(work, 'runtime/node_modules') })
  return tapResult(r, 'session-nav contract tests skipped or empty')
})

check('history navigation tests against the candidate', () => {
  const r = nodeTest(['--test-reporter=tap', 'history-nav/test/nav.test.mjs', 'history-nav/test/upstream.test.mjs'], { DSH_NODE_MODULES: join(work, 'runtime/node_modules') })
  return tapResult(r, 'history-nav contract tests skipped or empty')
})

check('dialog dragging tests against the candidate', () => {
  const r = nodeTest(['--test-reporter=tap', 'dialog-drag/test/nav.test.mjs', 'dialog-drag/test/upstream.test.mjs'], { DSH_NODE_MODULES: join(work, 'runtime/node_modules') })
  return tapResult(r, 'dialog-drag contract tests skipped or empty')
})

check('compatibility checker rejects a known-incompatible plugin', () => {
  const r = nodeTest(['pipeline/test/compat.test.mjs'])
  return { ok: r.status === 0, detail: r.status === 0 ? undefined : tail(r) }
})

// Only plugins that pass dsh's own preflight against this release are offered
// with the build; the rest are reported. A `required` one failing fails the run,
// and so does any install that broke for another reason: then nothing was checked.
const curated = readJson(process.env.DSH_LINUX_CURATED ?? join(work, 'packaging/curated.json'))
report.curated = []
for (const entry of curated.plugins) {
  // A local `path` fixture is preflight-checked but never publishable; every
  // other entry resolves through the same curated identity the generator uses.
  const resolved = curatedSource(entry, candidate)
  const spec = entry.path ? resolve(repo, entry.path) : resolved.spec
  // Git entries are pinned to a reviewed commit, so there is no npm-only
  // "does this version exist" question to answer.
  if (!entry.path && !entry.source) {
    // Only a clean "no such version" counts as unpublished; a registry error must not skip a check.
    const view = npm(['view', spec, 'version'])
    if (view.status === 0 && view.stdout.trim() === '' || /E404/.test(view.stderr)) {
      report.curated.push({ spec, status: 'not published for this dsh' })
      if (entry.required) check(`curated plugin ${spec}`, () => ({ ok: false, detail: 'required, but not published for this dsh' }))
      continue
    }
    if (view.status !== 0) check(`curated plugin ${spec}`, () => ({ ok: false, detail: `npm view failed: ${view.stderr.trim().split('\n').slice(-2).join(' | ')}` }))
  }
  const env = { DSH_LINUX_COMPAT_SPEC: spec }
  if (resolved.version) { env.DSH_LINUX_COMPAT_NAME = resolved.name; env.DSH_LINUX_COMPAT_VERSION = resolved.version }
  if (entry.allowBuilds !== undefined) {
    check(`curated plugin ${spec} allowBuilds`, () => {
      const valid = typeof entry.source?.url === 'string' && entry.source.url.startsWith('https://')
        && typeof entry.source?.commit === 'string' && /^[0-9a-f]{40}$/.test(entry.source.commit)
        && Array.isArray(entry.allowBuilds)
        && entry.allowBuilds.length > 0
        && entry.allowBuilds.every((key) => typeof key === 'string' && key.startsWith(`${entry.package}@`))
      if (!valid) throw new Error('allowBuilds is only for reviewed Git entries pinned to a full commit and must list "<package>@<key>" strings')
      return { ok: true, detail: entry.allowBuilds.join(', ') }
    })
    env.DSH_LINUX_COMPAT_ALLOW_BUILDS = JSON.stringify(entry.allowBuilds)
  }
  const r = nodeTest(['pipeline/test/compat.test.mjs'], env)
  const status = r.status === 0 ? 'compatible' : /refused by dsh preflight/.test(r.stdout + r.stderr) ? 'incompatible' : 'error'
  report.curated.push({ spec, status, ...(status === 'compatible' ? {} : { detail: tail(r) }) })
  if (status === 'error' || (status === 'incompatible' && entry.required)) check(`curated plugin ${spec}`, () => ({ ok: false, detail: tail(r) }))
}
report.offered = report.curated.filter((c) => c.status === 'compatible').map((c) => c.spec)
check('curated plugins checked', () => ({ ok: true, detail: report.curated.map((c) => `${c.spec}: ${c.status}`).join('; ') }))

// The generated index merges the admitted history with only the plugins that
// passed preflight. Generation is async, so it is awaited here and its rejection
// fed back through `check`, which stops the run and leaves no partial document
// behind (the generator writes only after the candidate runtime has validated it).
let pluginIndex
try {
  pluginIndex = await generatePluginIndex({ work, candidate, offered: report.offered, npm, curated })
} catch (error) {
  check('generate plugin index', () => { throw error })
}
if (pluginIndex) {
  report.pluginIndex = pluginIndex.plugins.map((p) => ({ name: p.name, versions: p.versions.map((v) => v.version) }))
  check('generate plugin index', () => ({ ok: true, detail: report.pluginIndex.map((p) => `${p.name}@${p.versions.join(',')}`).join('; ') || 'no candidable plugins' }))
}

if (!opt['only-compat']) {
  const needsShell = !opt['skip-app'] || opt.build
  if (needsShell) {
    check('desktop shell packages', () => provideShellDeps(join(repo, 'shell'), join(work, 'shell'), { npm, node: (args, o) => sh(process.execPath, args, o) }))
  }
  const suites = e2eSuites(work)
  const e2e = (files) => e2eCheck(nodeTest, files)
  check('end-to-end: headless (context, memory, connectors, sandbox, keyring)', () => e2e(suites.headless))

  if (!opt['skip-app']) {
    check('end-to-end: desktop app (first run, chat, approvals)', () => e2e(suites.app))
  }

  if (opt.build) {
    check('build .deb', () => {
      // The pinned builder from shell/node_modules, never one npx would fetch.
      const builder = join(work, 'shell/node_modules/.bin/electron-builder')
      if (!existsSync(builder)) return { ok: false, detail: 'shell/node_modules is missing: run npm ci in shell/' }
      const r = sh(builder, ['--config', 'electron-builder.config.cjs', '--linux', 'deb'], { cwd: join(work, 'shell'), timeout: 3_600_000 })
      const debs = existsSync(join(work, 'dist')) ? readdirSync(join(work, 'dist')).filter((f) => f.endsWith('.deb')) : []
      if (r.status !== 0 || !debs.length) return { ok: false, detail: r.stderr.slice(-400) }
      const dest = join(repo, 'dist', opt.channel)
      mkdirSync(dest, { recursive: true })
      for (const d of debs) cpSync(join(work, 'dist', d), join(dest, d.replace('.deb', `+dsh${candidate}.deb`)))
      writeFileSync(join(dest, `offered-plugins+dsh${candidate}.json`), `${JSON.stringify(report.offered, null, 2)}\n`)
      return { ok: true, detail: `dist/${opt.channel}/${debs[0].replace('.deb', `+dsh${candidate}.deb`)}` }
    })
  }
}

if (opt.apply) {
  // Only now does the checkout change: the pin, its lockfile, the presets, any
  // bundle dependencies pinned to the same upstream release, and the generated
  // plugin index. `--apply` is the only path that copies the index back out.
  for (const rel of ['runtime/package.json', 'runtime/package-lock.json', 'bundle/package.json', 'plugins/package.json', 'bundle/generated/presets.patch.yml', 'packaging/plugin-index.json']) cpSync(join(work, rel), join(repo, rel))
  report.checkoutModified = true
  check('synchronize checkout runtime', () => {
    const r = sh('sh', [join(repo, 'scripts/dev-install.sh')], { cwd: repo, env: { ...process.env, PATH: `${join(vendorNode, 'bin')}:${process.env.PATH}` } })
    if (r.status !== 0) return { ok: false, detail: `checkout pins changed; runtime synchronization failed: ${tail(r) || r.stderr.slice(-300)}` }
    const installed = readJson(join(repo, 'runtime/node_modules/@deepseek-ai/dsh/package.json')).version
    return { ok: installed === candidate, detail: installed === candidate ? `installed dsh ${installed}` : `manifest is ${candidate}, installed runtime is ${installed}` }
  })
  report.applied = true
}
report.ok = true
rmSync(work, { recursive: true, force: true })
finish(0)
