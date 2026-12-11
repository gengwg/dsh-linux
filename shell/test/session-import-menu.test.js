import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IMPORT_SESSIONS_EVENT, importSessionsMenuItem, openSessionImport } from '../src/session-import.js'

test('desktop menu opens the importer through a named event, not DOM coupling', async () => {
  let shown = 0
  const scripts = []
  const mainWindow = { isDestroyed: () => false, webContents: { async executeJavaScript(script) { scripts.push(script) } } }
  await openSessionImport({ mainWindow, showMain: async () => { shown++ } })
  assert.equal(shown, 1)
  assert.equal(scripts.length, 1)
  assert.ok(scripts[0].includes(IMPORT_SESSIONS_EVENT))
  assert.ok(!scripts[0].includes('querySelector') && !scripts[0].includes('getElementById'))
})

test('menu item invokes the same importer action and handles a missing window', async () => {
  let opened = 0
  const item = importSessionsMenuItem(() => { opened++ })
  assert.equal(item.label, 'Import sessions…')
  item.click()
  assert.equal(opened, 1)
  await openSessionImport({ mainWindow: undefined, showMain: async () => {} })
})
