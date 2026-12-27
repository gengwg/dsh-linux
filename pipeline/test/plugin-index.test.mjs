import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { curatedSource, generatePluginIndex } from '../plugin-index.mjs'

// The reviewed agent-router admission, used verbatim across these tests.
const AGENT_ROUTER_COMMIT = '17351ce7e629f3c44b6034c9a6a24adaa9ebad82'
const AGENT_ROUTER_URL = 'https://github.com/gengwg/dsh-agent-router'
const AGENT_ROUTER_ENGINES = '>=0.2.2-rc.5 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0'
// Unix-seconds publish timestamps derived from fixed ISO instants; the reviewed
// agent-router commit time and the fake npm publish times used below.
const at = (iso) => Math.floor(Date.parse(iso) / 1000)
const AGENT_ROUTER_PUBLISH = at('2026-12-13T18:57:20Z')
const NOTION_RC1_PUBLISH = at('2026-12-01T00:00:00.000Z')
const NOTION_25_PUBLISH = at('2026-11-15T00:00:00.000Z')
const NOTION_RC5_PUBLISH = at('2026-11-01T00:00:00.000Z')

// A temporary `work` directory whose runtime carries an actual copy of the
// upstream validator so generation exercises the real format rules. The tests
// never require the production URL to be live: they import from the checked-in
// runtime at the repo root, mirroring how the pipeline's scratch tree lays out.
const repo = new URL('../../', import.meta.url).pathname
const UPSTREAM_RUNTIME = join(repo, 'runtime/node_modules')
const RUNTIME_INDEX = join(UPSTREAM_RUNTIME, '@deepseek-ai/dsh-plugin-market-index/lib/index.js')
const runtime = () => import(pathToFileURL(RUNTIME_INDEX).href)

function runtimeDir(work) {
  // Mirror how the pipeline's scratch tree resolves dependencies: the work
  // runtime node_modules is the repo's own installed tree, so the test exercises
  // the real validator, including its `semver` dependency, without re-installing.
  mkdirSync(join(work, 'runtime'), { recursive: true })
  symlinkSync(UPSTREAM_RUNTIME, join(work, 'runtime/node_modules'), 'dir')
}

let work
function makeWork() {
  work = mkdtempSync(join(tmpdir(), 'dsh-plugin-index-'))
  return work
}
function cleanup() {
  if (work) { rmSync(work, { recursive: true, force: true }); work = undefined }
}
function writeJson(rel, value) {
  mkdirSync(join(work, rel, '..'), { recursive: true })
  writeFileSync(join(work, rel), `${JSON.stringify(value, null, 2)}\n`)
}

const NOTION_TIME = { '0.3.0-rc.1': '2026-12-01T00:00:00.000Z', '0.2.2-rc.5': '2026-11-01T00:00:00.000Z', '0.2.5': '2026-11-15T00:00:00.000Z' }
const NOTION_ENGINES = '>=0.3.0-rc.1 <0.4.0-0'
const notion = {
  package: '@deepseek-ai/dsh-notion', version: 'match-dsh', kind: 'connector', publisher: 'DeepSeek',
  license: 'MIT', required: false, why: 'Notion connector',
}
const linear = {
  package: '@deepseek-ai/dsh-linear', version: 'match-dsh', kind: 'connector', publisher: 'DeepSeek',
  license: 'MIT', required: false, why: 'Linear connector',
}
const router = {
  package: 'dsh-agent-router', version: '0.1.0', kind: 'bundle', publisher: 'gengwg (https://github.com/gengwg)',
  license: 'MIT', required: false, why: 'Review-time model routing for subagents.',
  source: { url: AGENT_ROUTER_URL, commit: AGENT_ROUTER_COMMIT },
  repository: AGENT_ROUTER_URL,
  title: 'Agent Router', description: 'Deterministic, inspectable delegation-time model routing for DSH subagents.',
  author: 'gengwg (https://github.com/gengwg)', homepage: `${AGENT_ROUTER_URL}#readme`,
  engines: { dsh: AGENT_ROUTER_ENGINES }, publishTimestamp: AGENT_ROUTER_PUBLISH,
}

function npmView(args) {
  const spec = args[1]
  const docs = {
    '@deepseek-ai/dsh-notion@0.3.0-rc.1': { name: '@deepseek-ai/dsh-notion', version: '0.3.0-rc.1', description: 'Notion connector', author: { name: 'DeepSeek' }, homepage: 'https://github.com/deepseek-ai/deepseek-harness', repository: { type: 'git', url: 'git+https://github.com/deepseek-ai/deepseek-harness.git' }, keywords: ['notion', 'mcp'], engines: { dsh: NOTION_ENGINES }, time: NOTION_TIME },
    '@deepseek-ai/dsh-linear@0.3.0-rc.1': { name: '@deepseek-ai/dsh-linear', version: '0.3.0-rc.1', description: 'Linear connector', author: { name: 'DeepSeek' }, homepage: 'https://github.com/deepseek-ai/deepseek-harness', repository: { type: 'git', url: 'git+https://github.com/deepseek-ai/deepseek-harness.git' }, keywords: ['linear', 'mcp'], engines: { dsh: NOTION_ENGINES }, time: { '0.3.0-rc.1': '2026-12-01T00:00:00.000Z' } },
  }
  const doc = docs[spec]
  if (!doc) return { status: 1, stdout: '', stderr: 'npm error 404' }
  return { status: 0, stdout: JSON.stringify(doc), stderr: '' }
}

test('curatedSource resolves a match-dsh npm entry to the exact candidate', () => {
  assert.deepEqual(curatedSource(notion, '0.3.0-rc.1'), {
    name: '@deepseek-ai/dsh-notion', version: '0.3.0-rc.1',
    spec: '@deepseek-ai/dsh-notion@0.3.0-rc.1', source: { type: 'npm' }, channel: 'npm',
  })
})

test('curatedSource resolves an explicit npm version and names a registry channel', () => {
  const entry = { package: 'some-plugin', version: '1.2.3', registry: 'https://registry.example.com' }
  assert.deepEqual(curatedSource(entry, '0.3.0-rc.1'), {
    name: 'some-plugin', version: '1.2.3', spec: 'some-plugin@1.2.3',
    source: { type: 'npm', registry: 'https://registry.example.com' }, channel: 'npm:https://registry.example.com',
  })
})

test('curatedSource resolves the agent-router Git source to the full commit, not the npm name', () => {
  const r = curatedSource(router, '0.3.0-rc.1')
  assert.equal(r.name, 'dsh-agent-router')
  assert.equal(r.version, '0.1.0')
  assert.deepEqual(r.source, { type: 'git', url: AGENT_ROUTER_URL, commit: AGENT_ROUTER_COMMIT })
  assert.equal(r.channel, `git:${AGENT_ROUTER_URL}`)
  assert.equal(r.spec, `git+${AGENT_ROUTER_URL}.git#${AGENT_ROUTER_COMMIT}`)
  assert.notEqual(r.spec, 'dsh-agent-router@0.1.0')
})

test('curatedSource resolves a Git package directory into both channel and spec', () => {
  const entry = { package: 'mono-pkg', version: '2.0.0', source: { url: 'https://github.com/org/mono', commit: AGENT_ROUTER_COMMIT, path: 'packages/plugin' } }
  const r = curatedSource(entry, '0.3.0-rc.1')
  assert.equal(r.channel, 'git:https://github.com/org/mono#packages/plugin')
  assert.equal(r.spec, `git+https://github.com/org/mono.git#${AGENT_ROUTER_COMMIT}&path:/packages/plugin`)
})

test('curatedSource marks a local path fixture as never publishable', () => {
  const entry = { package: 'dsh-linux-fixture', path: 'test/fixtures/incompatible-plugin' }
  assert.deepEqual(curatedSource(entry, '0.3.0-rc.1'), { name: 'dsh-linux-fixture', publishable: false })
})

test('generation resolves npm metadata, keeps the registry engines range, and omits icons', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  const offered = ['@deepseek-ai/dsh-notion@0.3.0-rc.1']
  try {
    const { path, plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered, npm: npmView })
    assert.equal(plugins.length, 1)
    const [p] = plugins
    assert.equal(p.name, '@deepseek-ai/dsh-notion')
    assert.equal(p.description, 'Notion connector')
    assert.equal(p.author, 'DeepSeek')
    assert.deepEqual(p.repository, { url: 'https://github.com/deepseek-ai/deepseek-harness' })
    assert.equal(p.icon, undefined)
    assert.deepEqual(p.metadata.keywords, ['notion', 'mcp'])
    assert.equal(p.versions.length, 1)
    assert.equal(p.versions[0].version, '0.3.0-rc.1')
    assert.equal(p.versions[0].publishTimestamp, NOTION_RC1_PUBLISH)
    assert.deepEqual(p.versions[0].source, { type: 'npm' })
    assert.deepEqual(p.versions[0].engines, { dsh: NOTION_ENGINES })
    const doc = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(doc.format, 1)
    assert.equal(doc.plugins.length, 1)
    assert.ok(!JSON.stringify(doc).includes('"icon"'))
  } finally { cleanup() }
})

test('generation emits the agent-router Git source and its engine range', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [router] })
  const spec = `git+${AGENT_ROUTER_URL}.git#${AGENT_ROUTER_COMMIT}`
  const offered = [spec]
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered, npm: npmView })
    assert.equal(plugins.length, 1)
    const [p] = plugins
    assert.equal(p.name, 'dsh-agent-router')
    assert.equal(p.repository.url, AGENT_ROUTER_URL)
    assert.equal(p.versions.length, 1)
    const [v] = p.versions
    assert.equal(v.version, '0.1.0')
    assert.equal(v.publishTimestamp, AGENT_ROUTER_PUBLISH)
    assert.deepEqual(v.source, { type: 'git', url: AGENT_ROUTER_URL, commit: AGENT_ROUTER_COMMIT })
    assert.deepEqual(v.engines, { dsh: AGENT_ROUTER_ENGINES })
  } finally { cleanup() }
})

test('the generated agent-router version installs from the full gengwg commit via marketInstallTarget', async () => {
  const { marketInstallTarget } = await runtime()
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [router] })
  const resolved = curatedSource(router, '0.3.0-rc.1')
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [resolved.spec], npm: npmView })
    const [p] = plugins
    const [v] = p.versions
    const target = marketInstallTarget(p.name, v)
    assert.equal(target.spec, resolved.spec)
    assert.equal(target.spec, `git+${AGENT_ROUTER_URL}.git#${AGENT_ROUTER_COMMIT}`)
    assert.equal(target.registry, undefined)
    assert.notEqual(target.spec, 'dsh-agent-router@0.1.0')
  } finally { cleanup() }
})

test('a generated npm version installs as name@version via marketInstallTarget', async () => {
  const { marketInstallTarget } = await runtime()
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: ['@deepseek-ai/dsh-notion@0.3.0-rc.1'], npm: npmView })
    const [p] = plugins
    const [v] = p.versions
    assert.deepEqual(marketInstallTarget(p.name, v), { spec: '@deepseek-ai/dsh-notion@0.3.0-rc.1' })
  } finally { cleanup() }
})

test('a generated Git version with a package directory installs with pnpm path parameter', async () => {
  const { marketInstallTarget } = await runtime()
  const w = makeWork(); runtimeDir(w)
  const entry = { ...router, source: { url: AGENT_ROUTER_URL, commit: AGENT_ROUTER_COMMIT, path: 'packages/plugin' } }
  writeJson('packaging/curated.json', { plugins: [entry] })
  const resolved = curatedSource(entry, '0.3.0-rc.1')
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [resolved.spec], npm: npmView })
    const [p] = plugins
    const target = marketInstallTarget(p.name, p.versions[0])
    assert.equal(target.spec, resolved.spec)
    assert.equal(target.spec, `git+${AGENT_ROUTER_URL}.git#${AGENT_ROUTER_COMMIT}&path:/packages/plugin`)
  } finally { cleanup() }
})

test('generation refuses an npm package whose identity does not match the curated name', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  const bad = () => ({ status: 0, stdout: JSON.stringify({ name: '@evil/dsh-notion', version: '0.3.0-rc.1', time: NOTION_TIME }), stderr: '' })
  try {
    await assert.rejects(() => generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: ['@deepseek-ai/dsh-notion@0.3.0-rc.1'], npm: bad }), /name/)
  } finally { cleanup() }
})

test('generation refuses an npm package whose version does not match the requested one', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  const bad = () => ({ status: 0, stdout: JSON.stringify({ name: '@deepseek-ai/dsh-notion', version: '9.9.9', time: NOTION_TIME }), stderr: '' })
  try {
    await assert.rejects(() => generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: ['@deepseek-ai/dsh-notion@0.3.0-rc.1'], npm: bad }), /version/)
  } finally { cleanup() }
})

test('generation refuses a candidate whose version is not in offered', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [], npm: npmView })
    assert.equal(plugins.length, 0)
  } finally { cleanup() }
})

test('generation fails closed when an offered candidate cannot be resolved and writes nothing', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion, linear] })
  const seeded = { format: 1, title: 'DSH Linux Curated', plugins: [{ name: '@deepseek-ai/dsh-linear', versions: [{ version: '0.2.2-rc.5', publishTimestamp: NOTION_RC5_PUBLISH, source: { type: 'npm' }, engines: {} }] }] }
  writeJson('packaging/plugin-index.json', seeded)
  const down = () => ({ status: 1, stdout: '', stderr: 'registry unreachable' })
  try {
    await assert.rejects(() => generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: ['@deepseek-ai/dsh-notion@0.3.0-rc.1'], npm: down }), /npm view/)
    // The prior document is untouched: no new (partial) output was written.
    assert.deepEqual(JSON.parse(readFileSync(join(w, 'packaging/plugin-index.json'), 'utf8')), seeded)
  } finally { cleanup() }
})

test('generation retains history on the same channel and removes the failed current candidate', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  writeJson('packaging/plugin-index.json', {
    format: 1, title: 'DSH Linux Curated',
    plugins: [{ name: '@deepseek-ai/dsh-notion', versions: [
      { version: '0.3.0-rc.1', publishTimestamp: NOTION_RC1_PUBLISH, source: { type: 'npm' }, engines: {} },
      { version: '0.2.2-rc.5', publishTimestamp: NOTION_RC5_PUBLISH, source: { type: 'npm' }, engines: {} },
    ] }],
  })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [], npm: npmView })
    assert.equal(plugins.length, 1)
    const versions = plugins[0].versions.map((v) => v.version)
    assert.deepEqual(versions, ['0.2.2-rc.5'])
  } finally { cleanup() }
})

test('generation merges retained history with a newly offered candidate, replacing the old copy and sorting', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  // An old (stale) copy of 0.3.0-rc.1 plus two older admitted versions.
  writeJson('packaging/plugin-index.json', {
    format: 1, title: 'DSH Linux Curated',
    plugins: [{ name: '@deepseek-ai/dsh-notion', versions: [
      { version: '0.3.0-rc.1', publishTimestamp: NOTION_RC5_PUBLISH, source: { type: 'npm' }, engines: {} },
      { version: '0.2.5', publishTimestamp: NOTION_25_PUBLISH, source: { type: 'npm' }, engines: {} },
      { version: '0.2.2-rc.5', publishTimestamp: NOTION_RC5_PUBLISH, source: { type: 'npm' }, engines: {} },
    ] }],
  })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: ['@deepseek-ai/dsh-notion@0.3.0-rc.1'], npm: npmView })
    assert.equal(plugins.length, 1)
    const [p] = plugins
    assert.deepEqual(p.versions.map((v) => v.version), ['0.3.0-rc.1', '0.2.5', '0.2.2-rc.5'])
    // The stale copy was replaced by the freshly resolved candidate.
    assert.equal(p.versions.find((v) => v.version === '0.3.0-rc.1').publishTimestamp, NOTION_RC1_PUBLISH)
  } finally { cleanup() }
})

test('generation drops a historical npm version whose source channel changed', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  writeJson('packaging/plugin-index.json', {
    format: 1, title: 'DSH Linux Curated',
    plugins: [{ name: '@deepseek-ai/dsh-notion', versions: [
      { version: '0.2.2-rc.5', publishTimestamp: NOTION_RC5_PUBLISH, source: { type: 'npm', registry: 'https://old.example.com' }, engines: {} },
    ] }],
  })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [], npm: npmView })
    assert.deepEqual(plugins.map((p) => p.name), [])
  } finally { cleanup() }
})

test('generation drops a historical Git version whose repository url changed', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [router] })
  writeJson('packaging/plugin-index.json', {
    format: 1, title: 'DSH Linux Curated',
    plugins: [{ name: 'dsh-agent-router', versions: [
      { version: '0.0.9', publishTimestamp: at('2026-10-01T00:00:00.000Z'), source: { type: 'git', url: 'https://github.com/evil/dsh-agent-router', commit: AGENT_ROUTER_COMMIT }, engines: {} },
    ] }],
  })
  const spec = `git+${AGENT_ROUTER_URL}.git#${AGENT_ROUTER_COMMIT}`
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [spec], npm: npmView })
    // The old repository's history is dropped; only the current 0.1.0 remains.
    assert.deepEqual(plugins[0].versions.map((v) => v.version), ['0.1.0'])
  } finally { cleanup() }
})

test('generation drops a historical Git version whose package path changed', async () => {
  const w = makeWork(); runtimeDir(w)
  const entry = { ...router, source: { url: AGENT_ROUTER_URL, commit: AGENT_ROUTER_COMMIT, path: 'packages/plugin' } }
  writeJson('packaging/curated.json', { plugins: [entry] })
  // Same repository, but a historical version pinned at the repository root.
  writeJson('packaging/plugin-index.json', {
    format: 1, title: 'DSH Linux Curated',
    plugins: [{ name: 'dsh-agent-router', versions: [
      { version: '0.0.9', publishTimestamp: at('2026-10-01T00:00:00.000Z'), source: { type: 'git', url: AGENT_ROUTER_URL, commit: AGENT_ROUTER_COMMIT }, engines: {} },
    ] }],
  })
  const resolved = curatedSource(entry, '0.3.0-rc.1')
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [resolved.spec], npm: npmView })
    // The root-level history (different channel) is dropped; only 0.1.0 remains.
    assert.deepEqual(plugins[0].versions.map((v) => v.version), ['0.1.0'])
  } finally { cleanup() }
})

test('generation drops a pinned explicit version from history when it is under test and not offered', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [router] })
  // Pinned 0.1.0 passed for an earlier release and sits in history, alongside 0.0.9.
  writeJson('packaging/plugin-index.json', {
    format: 1, title: 'DSH Linux Curated',
    plugins: [{ name: 'dsh-agent-router', versions: [
      { version: '0.1.0', publishTimestamp: AGENT_ROUTER_PUBLISH, source: { type: 'git', url: AGENT_ROUTER_URL, commit: AGENT_ROUTER_COMMIT }, engines: { dsh: AGENT_ROUTER_ENGINES } },
      { version: '0.0.9', publishTimestamp: at('2026-10-01T00:00:00.000Z'), source: { type: 'git', url: AGENT_ROUTER_URL, commit: AGENT_ROUTER_COMMIT }, engines: {} },
    ] }],
  })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [], npm: npmView })
    // The current 0.1.0 is the version under test and not offered: it is dropped.
    assert.deepEqual(plugins[0].versions.map((v) => v.version), ['0.0.9'])
  } finally { cleanup() }
})

test('generation keeps a refused version for older dsh when its range excludes the candidate, only at the reviewed commit', async () => {
  for (const [commit, expected] of [[AGENT_ROUTER_COMMIT, ['0.1.0']], ['b'.repeat(40), undefined]]) {
    const w = makeWork(); runtimeDir(w)
    writeJson('packaging/curated.json', { plugins: [router] })
    writeJson('packaging/plugin-index.json', {
      format: 1, title: 'DSH Linux Curated',
      plugins: [{ name: 'dsh-agent-router', title: 'Agent Router', versions: [
        { version: '0.1.0', publishTimestamp: AGENT_ROUTER_PUBLISH, source: { type: 'git', url: AGENT_ROUTER_URL, commit }, engines: { dsh: AGENT_ROUTER_ENGINES } },
      ] }],
    })
    try {
      const { plugins } = await generatePluginIndex({ work: w, candidate: '0.4.0-rc.1', offered: [], npm: npmView })
      assert.deepEqual(plugins[0]?.versions.map((v) => v.version), expected, 'only the reviewed commit is kept')
    } finally { cleanup() }
  }
})

test('generation removes a package no longer admitted by the curated list', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  writeJson('packaging/plugin-index.json', {
    format: 1, title: 'DSH Linux Curated',
    plugins: [{ name: '@deepseek-ai/dsh-linear', versions: [
      { version: '0.2.2-rc.5', publishTimestamp: NOTION_RC5_PUBLISH, source: { type: 'npm' }, engines: {} },
    ] }],
  })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [], npm: npmView })
    assert.deepEqual(plugins.map((p) => p.name), [])
  } finally { cleanup() }
})

test('generation preserves prior display metadata when only retained history remains', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  writeJson('packaging/plugin-index.json', {
    format: 1, title: 'DSH Linux Curated',
    plugins: [{ name: '@deepseek-ai/dsh-notion', description: 'Notion connector', author: 'DeepSeek', homepage: 'https://github.com/deepseek-ai/deepseek-harness', repository: { url: 'https://github.com/deepseek-ai/deepseek-harness' }, metadata: { keywords: ['notion', 'mcp'], labels: [], sortKeys: {} }, versions: [
      { version: '0.2.2-rc.5', publishTimestamp: NOTION_RC5_PUBLISH, source: { type: 'npm' }, engines: {} },
    ] }],
  })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: [], npm: npmView })
    const [p] = plugins
    assert.equal(p.description, 'Notion connector')
    assert.equal(p.author, 'DeepSeek')
    assert.equal(p.homepage, 'https://github.com/deepseek-ai/deepseek-harness')
    assert.deepEqual(p.repository, { url: 'https://github.com/deepseek-ai/deepseek-harness' })
    assert.deepEqual(p.metadata.keywords, ['notion', 'mcp'])
  } finally { cleanup() }
})

test('generation orders plugins by the curated list and is byte-for-byte deterministic', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [linear, notion] })
  const offered = ['@deepseek-ai/dsh-notion@0.3.0-rc.1', '@deepseek-ai/dsh-linear@0.3.0-rc.1']
  try {
    const a = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered, npm: npmView })
    const b = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered, npm: npmView })
    assert.deepEqual(a.plugins.map((p) => p.name), ['@deepseek-ai/dsh-linear', '@deepseek-ai/dsh-notion'])
    assert.equal(readFileSync(a.path, 'utf8'), readFileSync(b.path, 'utf8'))
  } finally { cleanup() }
})

test('generation validates through the candidate runtime and leaves a written document', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  const offered = ['@deepseek-ai/dsh-notion@0.3.0-rc.1']
  try {
    const { path } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered, npm: npmView })
    assert.ok(existsSync(path))
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).format, 1)
  } finally { cleanup() }
})

// A registry document with no `engines.dsh`, like the official connectors today.
const withoutEngines = (args) => {
  const r = npmView(args)
  if (r.status !== 0) return r
  const doc = JSON.parse(r.stdout)
  delete doc.engines
  return { ...r, stdout: JSON.stringify(doc) }
}

test('a match-dsh npm version without a registry engines range is pinned to the exact candidate', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [notion] })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: ['@deepseek-ai/dsh-notion@0.3.0-rc.1'], npm: withoutEngines })
    assert.deepEqual(plugins[0].versions[0].engines, { dsh: '0.3.0-rc.1' })
  } finally { cleanup() }
})

test('an npm version without a registry engines range uses the curated explicit range', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [{ ...notion, engines: { dsh: NOTION_ENGINES } }] })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: ['@deepseek-ai/dsh-notion@0.3.0-rc.1'], npm: withoutEngines })
    assert.deepEqual(plugins[0].versions[0].engines, { dsh: NOTION_ENGINES })
  } finally { cleanup() }
})

test('the registry engines range wins over a curated range', async () => {
  const w = makeWork(); runtimeDir(w)
  writeJson('packaging/curated.json', { plugins: [{ ...notion, engines: { dsh: '>=0.0.1' } }] })
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered: ['@deepseek-ai/dsh-notion@0.3.0-rc.1'], npm: npmView })
    assert.deepEqual(plugins[0].versions[0].engines, { dsh: NOTION_ENGINES })
  } finally { cleanup() }
})

test('generation uses the admission object it is given, not the file under work', async () => {
  const w = makeWork(); runtimeDir(w)
  // The file names linear; the pipeline's already-read admission names notion.
  writeJson('packaging/curated.json', { plugins: [linear] })
  const offered = ['@deepseek-ai/dsh-notion@0.3.0-rc.1', '@deepseek-ai/dsh-linear@0.3.0-rc.1']
  try {
    const { plugins } = await generatePluginIndex({ work: w, candidate: '0.3.0-rc.1', offered, npm: npmView, curated: { plugins: [notion] } })
    assert.deepEqual(plugins.map((p) => p.name), ['@deepseek-ai/dsh-notion'])
  } finally { cleanup() }
})

test('the checked-in plugin index matches the curated admission and the runtime pin', async () => {
  const { parseMarketIndex } = await runtime()
  const { default: semver } = await import(pathToFileURL(join(UPSTREAM_RUNTIME, 'semver/index.js')).href)
  const pin = JSON.parse(readFileSync(join(repo, 'runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']
  const curated = JSON.parse(readFileSync(join(repo, 'packaging/curated.json'), 'utf8'))
  const index = parseMarketIndex(JSON.parse(readFileSync(join(repo, 'packaging/plugin-index.json'), 'utf8')), 'https://example.invalid/plugin-index.json')
  assert.deepEqual(index.plugins.map((p) => p.name), curated.plugins.filter((e) => !e.path).map((e) => e.package))
  for (const entry of curated.plugins.filter((e) => !e.path)) {
    const plugin = index.plugins.find((p) => p.name === entry.package)
    if (entry.version === 'match-dsh') {
      const current = plugin.versions.find((v) => v.version === pin)
      assert.ok(current, `${entry.package} does not list the runtime pin ${pin}`)
      assert.deepEqual(current.source, { type: 'npm' })
      // Registry range when published, else the curated range, else exactly the pin.
      assert.equal(typeof current.engines?.dsh, 'string', `${entry.package}@${pin} has no engines.dsh`)
      assert.ok(semver.satisfies(pin, current.engines.dsh, { includePrerelease: true }), `${entry.package}@${pin} engines ${current.engines.dsh} excludes the pin`)
    }
    if (entry.source) {
      const v = plugin.versions.find((x) => x.version === entry.version)
      assert.deepEqual(v.source, { type: 'git', url: entry.source.url, commit: entry.source.commit })
      assert.deepEqual(v.engines, entry.engines)
    }
  }
})
