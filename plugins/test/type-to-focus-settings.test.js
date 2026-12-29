import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TYPE_TO_FOCUS_SETTINGS_PATH, createTypeToFocusSettingsFetch, typeToFocusSettings, writeSettings, writeTypeToFocusSettings } from '../src/settings.js'

const request = (method = 'GET', path = TYPE_TO_FOCUS_SETTINGS_PATH, body) => new Request(`http://localhost${path}`, {
  method, headers: { 'content-type': 'application/json' }, body,
})
const responseJson = async (response) => ({ status: response.status, body: await response.json() })

function home() {
  const dir = mkdtempSync(join(tmpdir(), 'type-to-focus-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  return { dir, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('GET reports type-to-focus on by default and off when settings.json disables it', async () => {
  const h = home()
  try {
    const fetch = createTypeToFocusSettingsFetch({ env: h.env })
    assert.deepEqual(await responseJson(await fetch(request())), { status: 200, body: { typeToFocus: true } })
    writeSettings({ typeToFocus: false }, h.env)
    assert.deepEqual(await responseJson(await fetch(request())), { status: 200, body: { typeToFocus: false } })
    writeSettings({ typeToFocus: true }, h.env)
    assert.deepEqual(await responseJson(await fetch(request())), { status: 200, body: { typeToFocus: true } })
  } finally { h.cleanup() }
})

test('only GET on the type-to-focus path is served', async () => {
  const h = home()
  try {
    const fetch = createTypeToFocusSettingsFetch({ env: h.env })
    assert.equal((await fetch(request('POST'))).status, 405)
    assert.equal((await fetch(request('GET', '/api/dsh-linux-settings/other'))).status, 404)
  } finally { h.cleanup() }
})

test('the settings helper defaults on, stores booleans, and rejects other values', () => {
  const h = home()
  try {
    assert.deepEqual(typeToFocusSettings(h.env), { typeToFocus: true })
    assert.equal(writeTypeToFocusSettings(false, h.env), false)
    assert.deepEqual(typeToFocusSettings(h.env), { typeToFocus: false })
    assert.equal(writeTypeToFocusSettings(true, h.env), true)
    assert.deepEqual(typeToFocusSettings(h.env), { typeToFocus: true })
    assert.throws(() => writeTypeToFocusSettings('false', h.env), /typeToFocus must be a boolean/)
  } finally { h.cleanup() }
})
