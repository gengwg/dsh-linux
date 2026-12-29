import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as plugin from '../src/plugin-market-default.js'
import { DEFAULT_PLUGIN_INDEX_URL, pluginIndexUrl, offerDefaultPluginIndex, name, apply, statePath } from '../src/plugin-market-default.js'

// One profile-local state record the plugin reads and writes. The exact
// location is an implementation detail of the plugin but stays under the
// profile dir the tests point at.
const record = (profileDir) => join(profileDir, '.plugin-market-default.json')

function market({ sources = [], failing = false } = {}) {
  const calls = { list: 0, set: [] }
  return {
    calls,
    async listIndexes() { calls.list += 1; return sources.map((url) => ({ url })) },
    async setIndexes(urls) { calls.set.push(urls); if (failing) throw new Error('settings write failed') },
  }
}

function env(overrides = {}) {
  return { ...overrides }
}

test('the production URL is the stable raw path on main', () => {
  assert.equal(DEFAULT_PLUGIN_INDEX_URL, 'https://raw.githubusercontent.com/gengwg/dsh-linux/main/packaging/plugin-index.json')
})

test('pluginIndexUrl uses the production URL and honors the development override', () => {
  assert.equal(pluginIndexUrl(env()), DEFAULT_PLUGIN_INDEX_URL)
  assert.equal(pluginIndexUrl(env({ DSH_LINUX_PLUGIN_INDEX_URL: 'http://127.0.0.1:0/index.json' })), 'http://127.0.0.1:0/index.json')
})

test('the row itself waits for nothing and offers once the market is mounted', async () => {
  assert.equal(name, 'dsh-linux-plugin-market-default')
  assert.equal(plugin.inject, undefined)
  const dir = mkdtempSync(join(tmpdir(), 'pmd-'))
  try {
    const m = market()
    let mounted
    apply({ inject: (services, run) => { assert.deepEqual(services, ['pluginMarket', 'profileContext']); mounted = run } })
    assert.equal(m.calls.list, 0)
    mounted({ pluginMarket: m, profileContext: { dir }, logger: { warn: assert.fail } })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(m.calls.set.length, 1)
    assert.equal(existsSync(record(dir)), true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a first offer lists, appends the stable URL, and records it atomically at mode 0600', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pmd-'))
  try {
    const m = market({ sources: ['https://example.com/plugins.json'] })
    const logs = []
    const result = await offerDefaultPluginIndex({ market: m, profileDir: dir, env: env(), logger: { warn: (msg) => logs.push(msg) } })
    assert.equal(result, 'offered')
    assert.equal(m.calls.list, 1)
    assert.deepEqual(m.calls.set, [['https://example.com/plugins.json', DEFAULT_PLUGIN_INDEX_URL]])
    const raw = readFileSync(record(dir), 'utf8')
    assert.equal(JSON.parse(raw).offered, true)
    assert.equal(JSON.parse(raw).url, DEFAULT_PLUGIN_INDEX_URL)
    assert.equal(statSync(record(dir)).mode & 0o777, 0o600)
    assert.deepEqual(logs, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('an already-configured stable URL records the offer without rewriting the list', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pmd-'))
  try {
    const m = market({ sources: ['https://example.com/plugins.json', DEFAULT_PLUGIN_INDEX_URL] })
    const result = await offerDefaultPluginIndex({ market: m, profileDir: dir, env: env(), logger: { warn: () => {} } })
    assert.equal(result, 'already-configured')
    assert.equal(m.calls.list, 1)
    assert.deepEqual(m.calls.set, [])
    assert.equal(JSON.parse(readFileSync(record(dir), 'utf8')).offered, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('custom sources are preserved and the default is appended after them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pmd-'))
  try {
    const m = market({ sources: ['https://a/idx.json', 'https://b/idx.json'] })
    await offerDefaultPluginIndex({ market: m, profileDir: dir, env: env(), logger: { warn: () => {} } })
    assert.deepEqual(m.calls.set, [['https://a/idx.json', 'https://b/idx.json', DEFAULT_PLUGIN_INDEX_URL]])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('an existing success record means no list, no write, and no re-add', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pmd-'))
  try {
    writeFileSync(record(dir), JSON.stringify({ offered: true, url: DEFAULT_PLUGIN_INDEX_URL }))
    const m = market({ sources: ['https://example.com/plugins.json'] })
    const result = await offerDefaultPluginIndex({ market: m, profileDir: dir, env: env(), logger: { warn: () => {} } })
    assert.equal(result, 'already-offered')
    assert.equal(m.calls.list, 0)
    assert.deepEqual(m.calls.set, [])
    // The user removed the default source after the offer: it is never re-added.
    assert.deepEqual(m.calls.set, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('removing the default after a successful offer is never re-added on a later start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pmd-'))
  try {
    writeFileSync(record(dir), JSON.stringify({ offered: true, url: DEFAULT_PLUGIN_INDEX_URL }))
    const m = market({ sources: [] })
    const result = await offerDefaultPluginIndex({ market: m, profileDir: dir, env: env(), logger: { warn: () => {} } })
    assert.equal(result, 'already-offered')
    assert.equal(m.calls.list, 0)
    assert.deepEqual(m.calls.set, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a malformed state record fails closed without listing, writing, or overwriting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pmd-'))
  try {
    for (const text of ['not json', 'null', '[1]', '"ok"', '{"offered":false}']) {
      writeFileSync(record(dir), text)
      const m = market({ sources: ['https://example.com/plugins.json'] })
      const logs = []
      const result = await offerDefaultPluginIndex({ market: m, profileDir: dir, env: env(), logger: { warn: (msg) => logs.push(msg) } })
      assert.equal(result, 'failed', text)
      assert.equal(m.calls.list, 0, text)
      assert.deepEqual(m.calls.set, [], text)
      assert.equal(readFileSync(record(dir), 'utf8'), text, 'malformed record left untouched')
      assert.equal(logs.length, 1, 'a warning is logged')
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a failed settings write is not recorded and retries on the next start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pmd-'))
  try {
    const m = market({ sources: [], failing: true })
    const logs = []
    const first = await offerDefaultPluginIndex({ market: m, profileDir: dir, env: env(), logger: { warn: (msg) => logs.push(msg) } })
    assert.equal(first, 'failed')
    assert.equal(existsSync(record(dir)), false, 'no success record after a failed write')
    assert.equal(logs.length, 1)
    // A later start with the settings write working completes the offer.
    const m2 = market({ sources: [] })
    const second = await offerDefaultPluginIndex({ market: m2, profileDir: dir, env: env(), logger: { warn: () => {} } })
    assert.equal(second, 'offered')
    assert.deepEqual(m2.calls.set, [[DEFAULT_PLUGIN_INDEX_URL]])
    assert.equal(JSON.parse(readFileSync(record(dir), 'utf8')).offered, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('statePath is the profile-local record the plugin reads and writes', () => {
  const dir = join('ignored', 'profiles', 'linux')
  assert.equal(statePath(dir), record(dir))
})
