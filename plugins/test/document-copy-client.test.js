import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'

async function loadClient({ onError = console.error } = {}) {
  let factory
  const context = {
    document: { baseURI: 'http://localhost/', head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    URL,
    console: { ...console, error: onError },
    setTimeout, clearTimeout, TextDecoder,
    window: { __ModuleLoader__: { load(definition) { factory = definition.factory } } },
  }
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), context)
  const React = { createElement: (type, props, ...children) => ({ type, props, children }) }
  const primitives = new Proxy({}, { get: () => () => {} })
  return factory((id) => {
    if (id === 'react') return React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected module ${id}`)
  })
}

test('client manifest mounts the workspace file remote', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-api-remotes'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-api-workspace-files'))
})

test('rendered Markdown registers a raw-source copy action', async () => {
  const module = await loadClient()
  const registrations = []
  const ctx = {
    logger: { warn() {} },
    locale: { register() {} },
    slots: {
      inject(_name, callback) { return callback() },
      register(config, component) { registrations.push({ config, component }); return () => {} },
    },
    sessions: { async refresh() {} },
  }
  await module.apply(ctx)
  const action = registrations.find(({ config }) => config.name === 'sidebar.right.tab.document.action')
  assert.ok(action)
  assert.equal(action.config.key, '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown')
  assert.equal(typeof action.component, 'function')
})

test('copyDocumentText preserves exact Markdown source', async () => {
  const module = await loadClient()
  const source = '# Summary\r\n\r\n- **bold** and `code`\r\n'
  const writes = []
  const result = await module._copyDocumentText({
    kind: 'text', text: source.slice(0, -1), pages: [{ offset: 0, text: source.slice(0, -1), lines: 3 }], eof: true,
  }, async () => source, async (text) => { writes.push(text); return true })
  assert.equal(result, 'copied')
  assert.deepEqual(writes, [source])
})

test('copyDocumentText reports clipboard rejection', async () => {
  const module = await loadClient()
  const result = await module._copyDocumentText({
    kind: 'text', text: '# Summary\n', pages: [{ offset: 0, text: '# Summary\n', lines: 1 }], eof: true,
  }, async () => '# Summary\n', async () => false)
  assert.equal(result, 'copyFailed')
})

test('copyDocumentText reports a source read failure without writing', async () => {
  const module = await loadClient({ onError() {} })
  let called = false
  const result = await module._copyDocumentText({
    kind: 'text', text: '# Summary\n', pages: [{ offset: 0, text: '# Summary\n', lines: 1 }], eof: true,
  }, async () => { throw new Error('read failed') }, async () => { called = true; return true })
  assert.equal(result, 'copyFailed')
  assert.equal(called, false)
})

test('copyDocumentText refuses partial and non-text content without writing', async () => {
  const module = await loadClient()
  const inputs = [
    { kind: 'text', text: '# partial\n', pages: [{ offset: 0, text: '# partial\n', lines: 1 }], eof: false },
    { kind: 'bytes', data: new Uint8Array([35, 10]) },
    { kind: 'renderer', revision: 1, loaded() {}, failed() {}, reload() {} },
  ]
  for (const content of inputs) {
    let called = false
    const result = await module._copyDocumentText(content, async () => { called = true; return '' }, async () => { called = true; return true })
    assert.equal(result, 'unavailable')
    assert.equal(called, false)
  }
})

test('document source reader decodes complete bytes from the addressed Session file', async () => {
  const module = await loadClient()
  const source = '# Summary\r\n\r\n- **bold** and `code`\r\n'
  const data = new TextEncoder().encode(source)
  const signal = new AbortController().signal
  const calls = []
  const remote = { workspaceFiles: { async readBytes(...args) {
    calls.push(args)
    return { ok: true, value: { data } }
  } } }
  const read = module._createDocumentSourceReader(remote)
  const address = sessionFileAddress('session A', '/work/docs/a file.md')
  assert.equal(await read(address, signal), source)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'session A')
  assert.deepEqual({ ...calls[0][1] }, { path: '/work/docs/a file.md' })
  assert.equal(Object.keys(calls[0][2]).length, 0)
  assert.equal(calls[0][3], signal)

  await read(sessionFileAddress('session A', '/work/README.md', 'build host'), signal)
  assert.deepEqual({ ...calls[1][1] }, { path: '/work/README.md', hostId: 'build host' })
})
