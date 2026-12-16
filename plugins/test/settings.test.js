import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectProvider, writeSettings, readSettings, llmProviders, defaultModel, DEFAULT_MODEL, settingsPath, oncallSettings } from '../src/settings.js'

test('a pasted key picks its provider by prefix', () => {
  assert.equal(detectProvider('sk-or-v1-abcdef0123456789').id, 'openrouter')
  assert.equal(detectProvider('sk-ant-api03-abcdef0123').id, 'anthropic')
  assert.equal(detectProvider('sk-0123456789abcdef').id, 'deepseek')
  assert.equal(detectProvider('  sk-0123456789abcdef \n').id, 'deepseek')
  assert.equal(detectProvider('hello'), undefined)
  assert.equal(detectProvider('sk-short'), undefined)
})

test('settings drive routes and the default model; private file mode', () => {
  const home = mkdtempSync(join(tmpdir(), 'settings-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  try {
    assert.deepEqual(llmProviders(env), {})
    assert.deepEqual(defaultModel(env), DEFAULT_MODEL)
    writeSettings({ providers: ['openrouter'], defaultModel: { provider: 'openrouter', model: '~deepseek/deepseek-flash-latest' } }, env)
    assert.deepEqual(llmProviders(env), { openrouter: { apiKeyEnv: 'OPENROUTER_API_KEY' } })
    assert.equal(defaultModel(env).provider, 'openrouter')
    writeSettings({ providers: ['openrouter', 'ollama'], ollamaModel: 'qwen3:8b' }, env)
    assert.equal(llmProviders(env).ollama.models[0].id, 'qwen3:8b')
    assert.equal(llmProviders(env).ollama.baseURL, 'http://127.0.0.1:11434/v1')
    writeSettings({ mcpImports: ['grafana'] }, env)
    assert.deepEqual(readSettings(env).providers, ['openrouter', 'ollama'])
    assert.equal(statSync(settingsPath(env)).mode & 0o777, 0o600)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('route generation leaves provider retry policies unchanged', () => {
  const home = mkdtempSync(join(tmpdir(), 'settings-retry-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  try {
    writeSettings({ providers: ['openrouter', 'anthropic', 'ollama'], ollamaModel: 'qwen3:8b' }, env)
    const routes = llmProviders(env)
    assert.equal(routes.openrouter.retryPolicy, undefined)
    assert.equal(routes.anthropic.retryPolicy, undefined)
    assert.equal(routes.ollama.retryPolicy, undefined)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('a settings file that is not an object reads as empty', async () => {
  const { mkdtempSync, mkdirSync: mk, writeFileSync: wf, rmSync: rm } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join: j } = await import('node:path')
  const dir = mkdtempSync(j(tmpdir(), 'settings-null-'))
  try {
    mk(j(dir, 'dsh-linux'), { recursive: true })
    for (const text of ['null', '[1]', '5', '"x"']) {
      wf(j(dir, 'dsh-linux/settings.json'), text)
      assert.deepEqual(readSettings({ XDG_CONFIG_HOME: dir }), {}, text)
      assert.doesNotThrow(() => llmProviders({ XDG_CONFIG_HOME: dir }), text)
      assert.doesNotThrow(() => defaultModel({ XDG_CONFIG_HOME: dir }), text)
    }
  } finally { rm(dir, { recursive: true, force: true }) }
})

test('oncall: an object turns the mode on; bad hosts are dropped, never fatal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oncall-settings-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  try {
    assert.equal(oncallSettings(env), undefined, 'no settings file')
    const cases = [
      [{}, undefined],
      [{ oncall: true }, undefined],
      [{ oncall: ['bastion'] }, undefined],
      [{ oncall: {} }, { hosts: [] }],
      [{ oncall: { hosts: ['bastion', '-oProxyCommand=x', 3, 'a b'] } }, { hosts: ['bastion'] }],
      [{ oncall: { hosts: 'bastion' } }, { hosts: [] }],
    ]
    for (const [value, expected] of cases) {
      writeSettings({ oncall: undefined, ...value }, env)
      assert.deepEqual(oncallSettings(env), expected, JSON.stringify(value))
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('oncall workspace expands ~ and drops what is not an absolute path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oncall-settings-'))
  const env = { HOME: '/h', XDG_CONFIG_HOME: join(dir, '.config') }
  try {
    const cases = [
      ['~/work/repo', { hosts: [], workspace: '/h/work/repo' }],
      ['/srv/x', { hosts: [], workspace: '/srv/x' }],
      ['rel/x', { hosts: [] }],
      [42, { hosts: [] }],
      [undefined, { hosts: [] }],
    ]
    for (const [workspace, expected] of cases) {
      writeSettings({ oncall: { hosts: [], workspace } }, env)
      assert.deepEqual(oncallSettings(env), expected, JSON.stringify(workspace))
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
