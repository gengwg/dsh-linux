import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function fakeDocument() {
  const head = []
  return {
    baseURI: 'http://localhost/',
    head: { append(element) { head.push(element) } },
    createElement(tag) {
      const element = { tag, dataset: {}, textContent: '', remove() { head.splice(head.indexOf(element), 1) } }
      return element
    },
    styles: head,
  }
}

function loadClient(document) {
  let factory
  const context = {
    document, URL, console, setTimeout, clearTimeout, TextDecoder,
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

const ctx = {
  logger: { warn() {} },
  locale: { register() {} },
  slots: { inject(_name, callback) { return callback() }, register() { return () => {} } },
  sessions: { async refresh() {} },
}

test('message action rows stay visible while the client plugin runs', async () => {
  const document = fakeDocument()
  const module = loadClient(document)
  const dispose = await module.apply(ctx)
  const style = document.styles.find((entry) => entry.dataset.dshLinux === 'message-actions')
  assert.ok(style)
  assert.equal(style.tag, 'style')
  assert.equal(style.textContent, module._messageActionsCss)
  assert.match(style.textContent, /\[data-clock\]\s*\{\s*opacity:\s*1\s*!important;?\s*\}/)
  dispose()
  assert.equal(document.styles.length, 0)
})

// The override keys on upstream markup. If an upgrade renames the attribute or
// moves the hiding rule, this fails instead of the buttons silently hiding again.
test('upstream chat still marks action rows with data-clock and hides them on hover-capable screens', () => {
  const bundle = readFileSync(new URL(import.meta.resolve('@deepseek-ai/dsh-client-ui-chat/client')), 'utf8')
  // The row that carries the hashed `actions` class is the one marked data-clock.
  assert.match(bundle, /\.actions\}[^,]*`,"data-clock":clock/)
  assert.match(bundle, /@media \(hover:hover\)\{\[data-actions-reveal=hover\] \.\w+_actions[^{]*\{opacity:0/)
})
