import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSettings, settingsPath, writeSettings } from '../src/settings.js'
import {
  DEFAULT_MODEL_FAVORITES_SETTINGS, MODEL_FAVORITE_LIMIT, MODEL_FAVORITES_SETTINGS_PATH, ModelFavoritesSettingsValidationError,
  apply as applyModule, createModelFavoritesFetch, modelFavoritesSettingsStatus, validateModelFavoritesSettings, writeModelFavoritesSettings,
} from '../src/model-favorites.js'

const SETTINGS_PATH = MODEL_FAVORITES_SETTINGS_PATH
const jsonRequest = (path, body, { method = 'PUT', type = 'application/json' } = {}) => new Request(`http://localhost${path}`, {
  method, headers: { 'content-type': type }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
})
const responseJson = async (response) => ({ status: response.status, body: await response.json() })

function home() {
  const dir = mkdtempSync(join(tmpdir(), 'model-favorites-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  return { dir, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('model favorites default to an empty list and round-trip beside other settings', () => {
  const h = home()
  try {
    assert.deepEqual(DEFAULT_MODEL_FAVORITES_SETTINGS, { favorites: [] })
    assert.deepEqual(modelFavoritesSettingsStatus(h.env, { onInvalid() { assert.fail('valid default must not warn') } }), { favorites: [], invalid: false })
    writeSettings({ setupDone: true, compaction: { auto: false } }, h.env)
    const favorites = [{ provider: 'deepseek-account', model: 'deepseek-flash' }, { provider: 'openrouter', model: '~deepseek/deepseek-flash-latest' }]
    const saved = writeModelFavoritesSettings({ favorites }, h.env)
    assert.deepEqual(saved, { favorites })
    assert.notEqual(saved.favorites, favorites)
    const stored = readSettings(h.env)
    assert.equal(stored.setupDone, true)
    assert.deepEqual(stored.compaction, { auto: false })
    assert.deepEqual(stored.modelFavorites, { favorites })
    assert.deepEqual(modelFavoritesSettingsStatus(h.env), { favorites, invalid: false })
    const raw = JSON.parse(readFileSync(settingsPath(h.env), 'utf8'))
    assert.deepEqual(raw.modelFavorites, { favorites })
  } finally { h.cleanup() }
})

test('model favorites validation rejects malformed candidates without writing', () => {
  const h = home()
  try {
    const original = { favorites: [{ provider: 'p', model: 'm' }] }
    writeModelFavoritesSettings(original, h.env)
    const atLimit = Array.from({ length: MODEL_FAVORITE_LIMIT }, (_, index) => ({ provider: 'p', model: `m${index}` }))
    const overLimit = [...atLimit, { provider: 'p', model: 'extra' }]
    const bad = [
      [null, /object/],
      [[], /object/],
      [{}, /exactly favorites/],
      [{ favorites: [], extra: true }, /exactly favorites/],
      [{ favorites: {} }, /array/],
      [{ favorites: [{ provider: 'p', model: 'm', effort: 'high' }] }, /exactly provider and model/],
      [{ favorites: [{ provider: 'p' }] }, /exactly provider and model/],
      [{ favorites: [{ provider: '', model: 'm' }] }, /provider/],
      [{ favorites: [{ provider: 'p', model: 7 }] }, /model/],
      [{ favorites: [{ provider: 'p', model: 'x'.repeat(201) }] }, /model/],
      [{ favorites: [{ provider: 'p', model: 'm' }, { provider: 'p', model: 'm' }] }, /duplicates/],
      [{ favorites: overLimit }, /at most 50/],
    ]
    for (const [candidate, pattern] of bad) {
      assert.throws(() => writeModelFavoritesSettings(candidate, h.env), (error) => {
        assert.ok(error instanceof ModelFavoritesSettingsValidationError)
        assert.match(error.message, pattern)
        return true
      }, JSON.stringify(candidate))
      assert.deepEqual(readSettings(h.env).modelFavorites, original)
    }
    assert.deepEqual(validateModelFavoritesSettings({ favorites: atLimit }), { favorites: atLimit })
  } finally { h.cleanup() }
})

test('invalid stored model favorites warn once and fall back to empty', () => {
  const h = home()
  try {
    writeSettings({ modelFavorites: { favorites: [{ provider: 'p', model: 'm', extra: true }] } }, h.env)
    const warnings = []
    const status = modelFavoritesSettingsStatus(h.env, { onInvalid: (message) => warnings.push(message) })
    assert.deepEqual(status, {
      favorites: [], invalid: true,
      warning: 'Invalid stored model favorites; favorites stay empty until a valid list is saved.',
    })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /invalid model favorites/i)
    assert.deepEqual(modelFavoritesSettingsStatus(h.env, { onInvalid: (message) => warnings.push(message) }).favorites, [])
    assert.equal(warnings.length, 2)
    writeModelFavoritesSettings({ favorites: [{ provider: 'p', model: 'm' }] }, h.env)
    assert.deepEqual(modelFavoritesSettingsStatus(h.env, { onInvalid() { assert.fail('valid stored value must not warn') } }), {
      favorites: [{ provider: 'p', model: 'm' }], invalid: false,
    })
  } finally { h.cleanup() }
})

test('model favorites route reads, writes, validates and refuses unsupported requests', async () => {
  const h = home()
  try {
    writeSettings({ setupDone: true }, h.env)
    const fetch = createModelFavoritesFetch({ env: h.env })
    assert.deepEqual(await responseJson(await fetch(new Request(`http://localhost${SETTINGS_PATH}`))), {
      status: 200, body: { favorites: [], invalid: false },
    })
    const favorites = [{ provider: 'ollama', model: 'qwen' }, { provider: 'openrouter', model: 'anthropic/claude' }]
    assert.deepEqual(await responseJson(await fetch(jsonRequest(SETTINGS_PATH, { favorites }))), {
      status: 200, body: { saved: true, modelFavorites: { favorites } },
    })
    assert.equal(readSettings(h.env).setupDone, true)
    assert.deepEqual(readSettings(h.env).modelFavorites, { favorites })
    assert.deepEqual(await responseJson(await fetch(jsonRequest(SETTINGS_PATH, { favorites: [{ provider: 'p', model: 'm' }, { provider: 'p', model: 'm' }] }))), {
      status: 400, body: { error: 'model favorites must not contain duplicates' },
    })
    assert.deepEqual(readSettings(h.env).modelFavorites, { favorites })
    assert.equal((await fetch(jsonRequest(SETTINGS_PATH, { favorites: [] }, { method: 'POST' }))).status, 405)
    assert.equal((await fetch(new Request('http://localhost/api/dsh-linux-settings/other'))).status, 404)
    assert.equal((await fetch(jsonRequest(SETTINGS_PATH, { favorites: [] }, { type: 'text/plain' }))).status, 415)
    assert.equal((await fetch(jsonRequest(SETTINGS_PATH, '{'))).status, 400)
    const huge = { favorites: [{ provider: 'p', model: 'x'.repeat(200), padding: 'x'.repeat(70_000) }] }
    assert.equal((await fetch(new Request(`http://localhost${SETTINGS_PATH}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(huge),
    }))).status, 413)
  } finally { h.cleanup() }
})

test('apply registers and disposes the model favorites route', () => {
  const registrations = []
  const disposers = []
  const disposed = []
  const ctx = {
    effect(setup) {
      const dispose = setup()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    connection: { fetch: { register(value) { registrations.push(value); return () => { disposed.push(value.path) } } } },
  }
  applyModule(ctx)
  assert.equal(registrations.length, 1)
  const route = registrations[0]
  assert.equal(route.path, SETTINGS_PATH)
  assert.deepEqual(route.methods, ['GET', 'PUT'])
  assert.equal(route.requestBody, 'buffered')
  assert.equal(typeof route.fetch, 'function')
  for (const dispose of disposers) dispose()
  assert.deepEqual(disposed, [SETTINGS_PATH])
})
