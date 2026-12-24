import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

async function loadClient() {
  let factory
  const transport = { fetch: async () => { throw new Error('unexpected transport') } }
  const context = {
    __DSH_TRANSPORT__: transport,
    document: {
      baseURI: 'http://localhost/', visibilityState: 'visible',
      head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }),
      addEventListener() {}, removeEventListener() {},
    },
    URL, console, Response,
    setTimeout, clearTimeout, TextDecoder, AbortController,
    window: {
      __DSH_TRANSPORT__: transport,
      addEventListener() {}, removeEventListener() {},
      __ModuleLoader__: { load(definition) { factory = definition.factory } },
    },
  }
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), context)
  const primitives = new Proxy({}, { get: () => () => {} })
  const module = factory((id) => {
    if (id === 'react') return { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected module ${id}`)
  })
  return { module, context }
}

test('the notice names plugins by title where they have one, and says nothing when all loaded', async () => {
  const { module } = await loadClient()
  const text = (found, strings) => module._skippedPluginsText(found, (title) => title.en, (key, { names }) => strings[key].replace('{names}', names))
  assert.equal(text({ skipped: [], restart: [] }, module._skippedPluginsEn), '')
  assert.equal(
    text({ skipped: [{ name: 'a', title: { en: 'Plugin A' } }, { name: 'b' }], restart: [{ name: 'c' }] }, module._skippedPluginsEn),
    'Not loaded: Plugin A, b. Open Plugins to see why. Updated for this version: c. Restart DSH to load them.',
  )
  assert.deepEqual(Object.keys(module._skippedPluginsZh), Object.keys(module._skippedPluginsEn))
})

test('the notice registers as a shell overlay and disposes cleanly', async () => {
  const { module } = await loadClient()
  const registrations = []
  const disposed = []
  const dispose = module.apply({
    logger: { warn() {} }, locale: { register() {} }, sessions: { async refresh() {} },
    slots: { inject: (_name, callback) => callback(), register: (config) => { registrations.push(config); return () => { disposed.push(config.id) } } },
  })
  const overlay = registrations.find(({ id }) => id === 'dsh-linux-skipped-plugins')
  assert.equal(overlay.name, 'shell.overlay')
  assert.equal(typeof overlay.inject().load, 'function')
  dispose()
  assert.ok(disposed.includes('dsh-linux-skipped-plugins'))
})
