import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

async function loadClient({ fetch } = {}) {
  let factory
  const context = {
    document: { baseURI: 'http://localhost/', head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    fetch,
    URL,
    console,
    setTimeout, clearTimeout, TextDecoder,
    window: { __ModuleLoader__: { load(definition) { factory = definition.factory } } },
  }
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), context)
  const React = { createElement: (type, props, ...children) => ({ type, props, children }) }
  const primitives = new Proxy({}, { get: () => () => {} })
  return context.window.__ModuleLoader__ ? factory((id) => {
    if (id === 'react') return React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected module ${id}`)
  }) : undefined
}

test('browser artifact registers the sidebar action and locale without a second app root', async () => {
  const module = await loadClient()
  const registrations = []
  const locales = []
  const ctx = {
    logger: { warn() {} },
    locale: { register(...args) { locales.push(args) } },
    slots: {
      inject(_name, callback) { return callback() },
      register(config, component) { registrations.push({ config, component }); return () => {} },
    },
    sessions: { async refresh() {} },
  }
  await module.apply(ctx)
  assert.deepEqual([...module.inject], ['slots', 'locale', 'sessions', 'remote', 'remote.workspaceFiles'])
  const registration = registrations.find(({ config }) => config.id === 'dsh-linux-agent-session-import')
  assert.ok(registration)
  assert.equal(registration.config.name, 'sidebar.session.action')
  assert.equal(registration.config.locale, 'dshLinuxImport')
  assert.equal(typeof registration.component, 'function')
  const locale = locales.find(([namespace]) => namespace === 'dshLinuxImport')
  assert.ok(locale)
  assert.match(locale[1].en['action.label'], /Import sessions/)
})

test('recent selection skips imported sessions and caps each source independently', async () => {
  const module = await loadClient()
  const sessions = [
    ...Array.from({ length: 12 }, (_, i) => ({ source: 'claude-code', id: `c${i}`, updatedAt: 100 - i })),
    ...Array.from({ length: 11 }, (_, i) => ({ source: 'opencode', id: `o${i}`, updatedAt: 50 - i })),
  ]
  const imports = [{ source: 'claude-code', id: 'c0', sessionId: 'x' }, { source: 'opencode', id: 'o1', sessionId: 'y' }]
  const selected = module._selectRecent(sessions, imports)
  assert.equal(selected.filter((s) => s.source === 'claude-code').length, 10)
  assert.equal(selected.filter((s) => s.source === 'opencode').length, 10)
  assert.ok(!selected.some((s) => s.id === 'c0' || s.id === 'o1'))
  assert.equal(selected[0].id, 'c1')
  assert.equal(selected[1].id, 'c2')
})

test('import calls refresh after success and failure', async () => {
  let refreshes = 0
  const result = { imported: [], recovered: [], duplicates: [], failed: [], warnings: [] }
  const fetch = async () => ({ ok: true, status: 200, json: async () => result })
  const module = await loadClient({ fetch })
  const api = module._createImportApi({ sessions: { async refresh() { refreshes++ } }, logger: { warn() {} } })
  await api.importSessions([{ source: 'claude-code', id: 'a' }])
  assert.equal(refreshes, 1)
  const failing = await loadClient({ fetch: async () => ({ ok: false, status: 500, json: async () => ({ error: 'failed' }) }) })
  const api2 = failing._createImportApi({ sessions: { async refresh() { refreshes++ } }, logger: { warn() {} } })
  await assert.rejects(api2.importSessions([]), /failed/)
  assert.equal(refreshes, 2)
})
