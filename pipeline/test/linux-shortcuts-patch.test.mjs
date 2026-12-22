import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LINUX_DESKTOP_DEFAULTS, LINUX_SHORTCUT_EDITS, patchLinuxShortcuts } from '../../scripts/patch-linux-shortcuts.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PACKAGE = 'node_modules/@deepseek-ai/dsh-client-shortcuts'
const files = Object.keys(LINUX_SHORTCUT_EDITS)

function restorePristine(runtime) {
  for (const [relative, edits] of Object.entries(LINUX_SHORTCUT_EDITS)) {
    const path = join(runtime, PACKAGE, relative)
    let text = readFileSync(path, 'utf8')
    for (const edit of edits) {
      if (text.includes(edit.after)) text = text.replace(edit.after, edit.before)
      else assert.ok(text.includes(edit.before), `${relative}: missing pristine ${edit.name} anchor`)
    }
    writeFileSync(path, text)
  }
}

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.linux-shortcuts-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  cpSync(join(repo, 'runtime', PACKAGE), join(runtime, PACKAGE), { recursive: true })
  restorePristine(runtime)
  return runtime
}

function snapshot(runtime) {
  return Object.fromEntries(files.map((file) => [file, readFileSync(join(runtime, PACKAGE, file), 'utf8')]))
}

test('patched shortcut protocol gives Linux Web the desktop defaults', async (t) => {
  const runtime = stage(t)
  patchLinuxShortcuts(runtime)
  const protocol = await import(pathToFileURL(join(runtime, PACKAGE, 'lib/protocol.js')).href)
  const binding = (code, modifiers = ['primary']) => protocol.normalizeBinding({ code, modifiers }, 'linux')
  assert.deepEqual(protocol.normalizeBinding({ code: 'KeyN', modifiers: ['primary'] }, 'linux'), { code: 'KeyN', modifiers: ['control'] })
  for (const { code, modifiers } of Object.values(LINUX_DESKTOP_DEFAULTS)) {
    assert.equal(protocol.isWebBindingAllowed(binding(code, modifiers), 'linux'), true, `${code} should be allowed on Linux Web`)
  }
  assert.equal(protocol.isWebBindingAllowed(binding('Slash'), 'linux'), true)
  assert.equal(protocol.isWebBindingAllowed(binding('Period', ['primary', 'shift']), 'linux'), true)
  assert.equal(protocol.isWebBindingAllowed(binding('KeyW'), 'linux'), false)
  assert.equal(protocol.isWebBindingAllowed(binding('KeyG'), 'linux'), false)
  assert.equal(protocol.isWebBindingAllowed(binding('KeyN'), 'windows'), false)

  const expected = LINUX_DESKTOP_DEFAULTS
  for (const [id, { code, modifiers }] of Object.entries(expected)) {
    assert.deepEqual(protocol.resolveShortcutDefault({ id, defaults: {} }, 'web', 'linux'), { code, modifiers })
    assert.equal(protocol.bindingIssue(binding(code, modifiers), 'web', 'linux'), null)
  }
  assert.equal(protocol.resolveShortcutDefault({ id: 'session.toggleRead', defaults: {} }, 'web', 'linux'), undefined)
  assert.equal(protocol.resolveShortcutDefault({ id: 'session.new', defaults: {} }, 'web', 'windows'), undefined)
  assert.deepEqual(
    protocol.resolveShortcutDefault({ id: 'shortcuts.open', defaults: { 'web:linux': { code: 'KeyX', modifiers: ['primary'] } } }, 'web', 'linux'),
    { code: 'KeyX', modifiers: ['primary'] },
  )

  const definitions = Object.keys(expected).map((id) => ({ id, defaults: {} }))
  for (const row of protocol.effectiveShortcuts(definitions, { schemaVersion: 1, profiles: {} }, 'web', 'linux')) {
    assert.equal(row.issue, null)
    assert.deepEqual(row.binding, binding(expected[row.id].code, expected[row.id].modifiers))
  }

  const client = readFileSync(join(runtime, PACKAGE, 'lib/client.js'), 'utf8')
  for (const edit of LINUX_SHORTCUT_EDITS['lib/client.js']) assert.ok(client.includes(edit.after), `${edit.name} missing from client bundle`)
})

test('shortcut patch completes a partially applied runtime and is idempotent', (t) => {
  const runtime = stage(t)
  const [defaults] = LINUX_SHORTCUT_EDITS['src/configuration.ts']
  const path = join(runtime, PACKAGE, 'src/configuration.ts')
  writeFileSync(path, readFileSync(path, 'utf8').replace(defaults.before, defaults.after))
  patchLinuxShortcuts(runtime)
  const once = snapshot(runtime)
  patchLinuxShortcuts(runtime)
  assert.deepEqual(snapshot(runtime), once)
})

test('shortcut patch rejects an unrecognized upstream bundle', (t) => {
  const runtime = stage(t)
  const path = join(runtime, PACKAGE, 'lib/client.js')
  writeFileSync(path, readFileSync(path, 'utf8').replace('function resolveShortcutDefault', 'function resolveShortcutDefaultX'))
  assert.throws(() => patchLinuxShortcuts(runtime), /Linux Web desktop defaults anchor not found/)
})

test('shortcut patch rolls back earlier files when a write fails', (t) => {
  const runtime = stage(t)
  const before = snapshot(runtime)
  let calls = 0
  const failingWrite = (path, text) => {
    calls += 1
    if (calls === 2) throw new Error('simulated write failure')
    writeFileSync(path, text)
  }
  assert.throws(() => patchLinuxShortcuts(runtime, failingWrite), /simulated write failure/)
  assert.ok(calls >= 3, 'rollback must write the failing file and the earlier file')
  assert.deepEqual(snapshot(runtime), before)
})
