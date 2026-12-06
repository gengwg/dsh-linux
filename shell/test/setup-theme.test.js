import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// The setup window takes its look from upstream's theme sheets in the bundled
// runtime. The same relative path works from the checkout (shell/ui) and from
// the package (resources/app.asar/ui next to resources/runtime).
const ui = resolve(import.meta.dirname, '../ui')
const html = readFileSync(join(ui, 'setup.html'), 'utf8')
const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1])
const upstream = sheets.filter((href) => href.includes('/@deepseek-ai/dsh-client-ui-theme/'))

test('setup page loads the upstream theme sheets, and they exist in the runtime', () => {
  assert.deepEqual(upstream.map((h) => h.split('/').pop()), ['design-platform.css', 'base.css', 'scrollbar.css'])
  for (const href of upstream) {
    assert.match(href, /^\.\.\/\.\.\/runtime\/node_modules\//)
    assert.ok(existsSync(join(ui, href)), `${href} is missing from the runtime`)
  }
  assert.match(html, /<body data-ds-dark-theme>/)
})

test('every upstream token setup.css uses is still defined upstream', () => {
  const defined = new Set(upstream.flatMap((href) => [...readFileSync(join(ui, href), 'utf8').matchAll(/(--ds[hw]?-[a-z0-9-]+)\s*:/g)].map((m) => m[1])))
  const used = new Set([...readFileSync(join(ui, 'setup.css'), 'utf8').matchAll(/var\((--ds[hw]?-[a-z0-9-]+)/g)].map((m) => m[1]))
  assert.ok(used.size > 10, 'setup.css takes its colors from upstream tokens')
  assert.deepEqual([...used].filter((t) => !defined.has(t)), [])
})

test('setup.css has no colors of its own', () => {
  const css = readFileSync(join(ui, 'setup.css'), 'utf8')
  assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi) ?? [], [])
})
