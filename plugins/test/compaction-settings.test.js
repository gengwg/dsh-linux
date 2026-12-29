import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_COMPACTION_SETTINGS, compactionSettings, createCompactionSettingsFetch,
  apply as applyCompactionSettings, readSettings, writeSettings,
} from '../src/settings.js'

const PATH = '/api/dsh-linux-settings/compaction'
const request = (method, body, type = 'application/json') => new Request(`http://localhost${PATH}`, {
  method, headers: { 'content-type': type }, body,
})
const responseJson = async (response) => ({ status: response.status, body: await response.json() })

function home() {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-route-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  return { dir, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('GET returns defaults and PUT saves a custom manual-only policy', async () => {
  const h = home()
  try {
    writeSettings({ providers: ['openrouter'] }, h.env)
    const fetch = createCompactionSettingsFetch({ env: h.env })
    assert.deepEqual(await responseJson(await fetch(request('GET'))), { status: 200, body: { ...DEFAULT_COMPACTION_SETTINGS, invalid: false } })

    const custom = { auto: false, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 }
    assert.deepEqual(await responseJson(await fetch(request('PUT', JSON.stringify(custom)))), {
      status: 200,
      body: { saved: true, restartRequired: true, compaction: custom },
    })
    assert.deepEqual(compactionSettings(h.env), custom)
    assert.deepEqual(readSettings(h.env).providers, ['openrouter'])
    assert.deepEqual(await responseJson(await fetch(request('GET'))), { status: 200, body: { ...custom, invalid: false } })
  } finally { h.cleanup() }
})

test('GET surfaces an invalid stored policy instead of presenting it as valid', async () => {
  const h = home()
  try {
    writeSettings({ compaction: { auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.75 } }, h.env)
    const fetch = createCompactionSettingsFetch({ env: h.env })
    const result = await responseJson(await fetch(request('GET')))
    assert.equal(result.status, 200)
    assert.equal(result.body.invalid, true)
    assert.equal(result.body.auto, false)
    assert.match(result.body.warning, /invalid stored compaction settings/i)
  } finally { h.cleanup() }
})

test('PUT rejects malformed and invalid input without changing the saved policy', async () => {
  const h = home()
  try {
    const original = { auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.16 }
    writeSettings({ compaction: original }, h.env)
    const fetch = createCompactionSettingsFetch({ env: h.env })
    const invalid = [
      {}, { ...original, auto: 'true' }, { ...original, thresholdRatio: 0 },
      { ...original, thresholdRatio: 1.1 }, { ...original, headroomTokens: 0 },
      { ...original, headroomTokens: 1.5 }, { ...original, retainRatio: 0 },
      { ...original, retainRatio: original.thresholdRatio }, { ...original, extra: true },
    ]
    for (const candidate of invalid) {
      const result = await responseJson(await fetch(request('PUT', JSON.stringify(candidate))))
      assert.equal(result.status, 400, JSON.stringify(candidate))
      assert.match(result.body.error, /compaction/i)
      assert.deepEqual(compactionSettings(h.env), original, JSON.stringify(candidate))
    }
    assert.equal((await fetch(request('PUT', '{'))).status, 400)
    assert.equal((await fetch(request('PUT', JSON.stringify(original), 'text/plain'))).status, 415)
    assert.equal((await fetch(request('PUT', JSON.stringify(Array(70000).fill('x'))))).status, 413)
    assert.deepEqual(compactionSettings(h.env), original)
  } finally { h.cleanup() }
})

test('unsupported methods return 405', async () => {
  const h = home()
  try {
    const fetch = createCompactionSettingsFetch({ env: h.env })
    assert.equal((await fetch(request('POST', '{}'))).status, 405)
  } finally { h.cleanup() }
})

test('apply registers and disposes the compaction and type-to-focus routes', () => {
  const registrations = []
  let disposed = 0
  const ctx = {
    effect(setup) { return setup() },
    connection: { fetch: { register(value) { registrations.push(value); return () => { disposed += 1 } } } },
  }
  const dispose = applyCompactionSettings(ctx)
  const registration = registrations.find((value) => value.path === PATH)
  assert.ok(registration)
  assert.equal(registration.path, PATH)
  assert.deepEqual(registration.methods, ['GET', 'PUT'])
  assert.equal(registration.requestBody, 'buffered')
  assert.equal(typeof registration.fetch, 'function')
  const typeToFocus = registrations.find((value) => value.path === '/api/dsh-linux-settings/type-to-focus')
  assert.ok(typeToFocus)
  assert.deepEqual(typeToFocus.methods, ['GET'])
  assert.equal(typeof typeToFocus.fetch, 'function')
  dispose()
  assert.equal(disposed, 2)
})
