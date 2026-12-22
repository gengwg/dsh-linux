import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROVIDERS, detectProvider, writeSettings, readSettings, llmProviders, defaultModel, DEFAULT_MODEL, settingsPath, oncallSettings, DEFAULT_COMPACTION_SETTINGS, compactionSettings, writeCompactionSettings } from '../src/settings.js'
import settings from '../src/settings.cjs'

const { validateCompactionSettings, compactionSettingsStatus, acquireSettingsLock } = settings

function captureWarnings(run) {
  const warnings = []
  const original = console.warn
  console.warn = (message) => { warnings.push(message) }
  try { run(); return warnings } finally { console.warn = original }
}

test('a pasted key picks its provider by prefix', () => {
  assert.equal(detectProvider('sk-or-v1-abcdef0123456789').id, 'openrouter')
  assert.equal(detectProvider('sk-ant-api03-abcdef0123').id, 'anthropic')
  for (const key of ['sk-proj-abcdef0123456789', 'sk-svcacct-abcdef0123456789', 'sk-admin-abcdef0123456789']) {
    assert.equal(detectProvider(key).id, 'openai', key)
  }
  assert.equal(detectProvider('sk-0123456789abcdef').id, 'deepseek')
  assert.equal(detectProvider('  sk-0123456789abcdef \n').id, 'deepseek')
  assert.equal(detectProvider('hello'), undefined)
  assert.equal(detectProvider('sk-short'), undefined)
})

test('OpenAI keys route through pi-ai and default to its current model', () => {
  const openai = PROVIDERS.find((p) => p.id === 'openai')
  assert.equal(openai.label, 'OpenAI')
  assert.equal(openai.credential, 'OPENAI_API_KEY')
  assert.deepEqual(openai.route, { openai: { apiKeyEnv: 'OPENAI_API_KEY' } })
  assert.deepEqual(openai.defaultModel, { provider: 'openai', model: 'gpt-6.3-astra' })
  const home = mkdtempSync(join(tmpdir(), 'settings-openai-'))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  try {
    writeSettings({ providers: ['openai'] }, env)
    assert.deepEqual(llmProviders(env), { openai: { apiKeyEnv: 'OPENAI_API_KEY' } })
    writeSettings({ defaultModel: openai.defaultModel }, env)
    assert.deepEqual(defaultModel(env), openai.defaultModel)
  } finally { rmSync(home, { recursive: true, force: true }) }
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

test('a missing settings file reads empty; malformed and non-object files fail closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-null-'))
  try {
    assert.deepEqual(readSettings({ XDG_CONFIG_HOME: dir }), {})
    mkdirSync(join(dir, 'dsh-linux'), { recursive: true })
    for (const text of ['null', '[1]', '5', '"x"', '{bad']) {
      writeFileSync(join(dir, 'dsh-linux/settings.json'), text)
      assert.deepEqual(readSettings({ XDG_CONFIG_HOME: dir }), {}, text)
      assert.doesNotThrow(() => llmProviders({ XDG_CONFIG_HOME: dir }), text)
      assert.doesNotThrow(() => defaultModel({ XDG_CONFIG_HOME: dir }), text)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a held settings lock rejects conflicting writes without losing the saved policy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-lock-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  const original = { auto: false, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 }
  const other = { auto: true, thresholdRatio: 0.7, headroomTokens: 16384, retainRatio: 0.12 }
  try {
    writeCompactionSettings(original, env)
    mkdirSync(`${settingsPath(env)}.lock`)
    assert.throws(() => writeCompactionSettings(other, env), /settings\.json\.lock is held/)
    assert.deepEqual(compactionSettings(env), original)
    rmSync(`${settingsPath(env)}.lock`, { recursive: true })
    assert.deepEqual(writeCompactionSettings(other, env), other)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('owner-write failure leaves no published lock or temporary residue', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-owner-write-failure-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  const path = settingsPath(env)
  const directory = join(dir, '.config/dsh-linux')
  const failure = new Error('injected owner-write failure')
  let lockExistedDuringWrite
  try {
    mkdirSync(directory, { recursive: true })
    assert.throws(() => acquireSettingsLock(path, () => {
      lockExistedDuringWrite = existsSync(`${path}.lock`)
      throw failure
    }), (error) => error === failure)
    assert.equal(lockExistedDuringWrite, false, 'lock is not visible before its owner is complete')
    assert.deepEqual(readdirSync(directory), [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a malformed settings file is backed up before a valid write recovers it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-corrupt-recovery-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  const valid = { auto: false, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 }
  try {
    mkdirSync(join(dir, '.config/dsh-linux'), { recursive: true })
    writeFileSync(settingsPath(env), '{bad')
    const warnings = captureWarnings(() => { writeCompactionSettings(valid, env) })
    assert.deepEqual(compactionSettings(env), valid)
    assert.ok(readdirSync(join(dir, '.config/dsh-linux')).some((file) => file.startsWith('settings.json.corrupt-')))
    assert.ok(warnings.some((message) => message.includes('other settings were reset') && message.includes('settings.json.corrupt-')))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('corrupt settings recovery retains only the three newest backups', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-backup-retention-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  const valid = { auto: false, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 }
  try {
    mkdirSync(join(dir, '.config/dsh-linux'), { recursive: true })
    captureWarnings(() => {
      for (let index = 0; index < 5; index++) {
        writeFileSync(settingsPath(env), `{bad-${index}`)
        writeCompactionSettings(valid, env)
        const backups = readdirSync(join(dir, '.config/dsh-linux')).filter((file) => file.startsWith('settings.json.corrupt-'))
        for (const file of backups) {
          const content = readFileSync(join(dir, '.config/dsh-linux', file), 'utf8')
          const backupIndex = Number(content.match(/^\{bad-(\d)$/)[1])
          const mtime = new Date(Date.UTC(2020, 0, 1, 0, 0, backupIndex))
          utimesSync(join(dir, '.config/dsh-linux', file), mtime, mtime)
        }
      }
    })
    const backups = readdirSync(join(dir, '.config/dsh-linux')).filter((file) => file.startsWith('settings.json.corrupt-'))
    assert.equal(backups.length, 3)
    assert.deepEqual(backups.map((file) => readFileSync(join(dir, '.config/dsh-linux', file), 'utf8')).sort(), ['{bad-2', '{bad-3', '{bad-4'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('non-parse read failures are not backed up or replaced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-read-failure-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  const valid = { auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.16 }
  try {
    mkdirSync(settingsPath(env), { recursive: true })
    assert.throws(() => writeCompactionSettings(valid, env), /EISDIR/)
    assert.equal(readdirSync(join(dir, '.config/dsh-linux')).some((file) => file.startsWith('settings.json.corrupt-')), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('readSettings propagates non-parse filesystem errors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-read-failure-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  try {
    mkdirSync(settingsPath(env), { recursive: true })
    assert.throws(() => readSettings(env), (error) => error?.code === 'EISDIR')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('compactionSettingsStatus propagates non-parse filesystem errors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-status-failure-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  try {
    mkdirSync(settingsPath(env), { recursive: true })
    assert.throws(() => compactionSettingsStatus(env), (error) => error?.code === 'EISDIR')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('writes leave a stale process-scoped temporary file untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-temp-name-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  const stale = `${settingsPath(env)}.${process.pid}.tmp`
  try {
    mkdirSync(join(dir, '.config/dsh-linux'), { recursive: true })
    writeFileSync(stale, 'keep this orphaned file')
    writeSettings({ providers: ['deepseek'] }, env)
    assert.equal(readFileSync(stale, 'utf8'), 'keep this orphaned file')
    assert.deepEqual(readSettings(env).providers, ['deepseek'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('stale locks fail closed without reclaiming another writer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-stale-lock-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  const valid = { auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.16 }
  try {
    writeCompactionSettings(valid, env)
    const lock = `${settingsPath(env)}.lock`
    const owner = join(lock, 'owner')
    mkdirSync(lock)
    writeFileSync(owner, `${process.pid}:fresh-owner`)
    const old = new Date(Date.now() - 60_000)
    utimesSync(lock, old, old)
    assert.throws(() => writeCompactionSettings(valid, env), /settings\.json\.lock is held/)
    assert.equal(readFileSync(owner, 'utf8'), `${process.pid}:fresh-owner`)
    rmSync(lock, { recursive: true })
    assert.deepEqual(writeCompactionSettings(valid, env), valid)
    // A crashed writer's aged lock still fails closed: it is never reclaimed.
    mkdirSync(lock)
    writeFileSync(owner, '999999:dead-owner')
    utimesSync(lock, old, old)
    assert.throws(() => writeCompactionSettings(valid, env), /settings\.json\.lock is held/)
    assert.equal(readFileSync(owner, 'utf8'), '999999:dead-owner')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('lock release warns instead of throwing on a non-ENOENT cleanup failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-release-failure-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  try {
    mkdirSync(join(dir, '.config/dsh-linux'), { recursive: true })
    const release = acquireSettingsLock(settingsPath(env))
    const owner = join(`${settingsPath(env)}.lock`, 'owner')
    unlinkSync(owner)
    mkdirSync(owner)
    const warnings = captureWarnings(() => { assert.doesNotThrow(release) })
    assert.deepEqual(warnings, ['dsh-linux: settings lock cleanup failed'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('lock release stays silent when the owner has already disappeared', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-release-missing-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  try {
    mkdirSync(join(dir, '.config/dsh-linux'), { recursive: true })
    const release = acquireSettingsLock(settingsPath(env))
    unlinkSync(join(`${settingsPath(env)}.lock`, 'owner'))
    const warnings = captureWarnings(() => { assert.doesNotThrow(release) })
    assert.deepEqual(warnings, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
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

test('compaction settings default to the Linux policy and round-trip a custom policy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-settings-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  try {
    assert.deepEqual(compactionSettings(env), DEFAULT_COMPACTION_SETTINGS)
    assert.deepEqual(compactionSettings(env), { auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.16 })
    assert.notEqual(compactionSettings(env), compactionSettings(env))

    writeSettings({ providers: ['openrouter'], oncall: { hosts: [] } }, env)
    const custom = { auto: false, thresholdRatio: 0.6, headroomTokens: 32768, retainRatio: 0.1 }
    assert.deepEqual(writeCompactionSettings(custom, env), custom)
    assert.deepEqual(compactionSettings(env), custom)
    assert.deepEqual(readSettings(env).providers, ['openrouter'])
    assert.deepEqual(readSettings(env).oncall, { hosts: [] })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('compaction settings reject invalid candidates without changing the saved policy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-validation-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  const valid = { auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.16 }
  const invalid = [
    undefined, null, [], {}, { auto: true },
    { ...valid, auto: 'true' },
    { ...valid, thresholdRatio: 0 }, { ...valid, thresholdRatio: 1.01 },
    { ...valid, thresholdRatio: NaN }, { ...valid, thresholdRatio: Infinity }, { ...valid, thresholdRatio: '0.75' },
    { ...valid, headroomTokens: 0 }, { ...valid, headroomTokens: -1 },
    { ...valid, headroomTokens: 1.5 }, { ...valid, headroomTokens: '65536' },
    { ...valid, retainRatio: 0 }, { ...valid, retainRatio: 1.01 },
    { ...valid, retainRatio: NaN }, { ...valid, retainRatio: '0.16' },
    { ...valid, retainRatio: valid.thresholdRatio }, { ...valid, retainRatio: 0.8 },
    { ...valid, unknown: true },
  ]
  try {
    for (const candidate of invalid) assert.throws(() => validateCompactionSettings(candidate), TypeError, JSON.stringify(candidate))
    assert.deepEqual(writeCompactionSettings(valid, env), valid)
    const before = readSettings(env)
    for (const candidate of invalid) {
      assert.throws(() => writeCompactionSettings(candidate, env), TypeError, JSON.stringify(candidate))
      assert.deepEqual(readSettings(env), before, JSON.stringify(candidate))
    }

    for (const stored of invalid) {
      writeSettings({ compaction: stored }, env)
      const expected = stored === undefined ? DEFAULT_COMPACTION_SETTINGS : { ...DEFAULT_COMPACTION_SETTINGS, auto: false }
      assert.deepEqual(compactionSettings(env), expected, JSON.stringify(stored))
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('invalid stored compaction settings warn while falling back to defaults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-warning-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  try {
    writeSettings({ compaction: { auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.75, unexpected: 'not-logged' } }, env)
    const warnings = []
    const value = compactionSettings(env, { onInvalid: (message) => warnings.push(message) })
    assert.deepEqual(value, { ...DEFAULT_COMPACTION_SETTINGS, auto: false })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /invalid compaction settings/i)
    assert.doesNotMatch(warnings[0], /not-logged/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('null and array compaction policies use the invalid-warning path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-invalid-shape-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  try {
    for (const stored of [null, []]) {
      writeSettings({ compaction: stored }, env)
      const warnings = []
      const status = compactionSettingsStatus(env, { onInvalid: (message) => warnings.push(message) })
      assert.equal(status.invalid, true)
      assert.equal(status.auto, false)
      assert.equal(warnings.length, 1, JSON.stringify(stored))
      assert.match(warnings[0], /invalid compaction settings/i)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a valid policy resets console-warning dedupe for the same path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-warning-reset-'))
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
  const invalid = { auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.75 }
  try {
    writeSettings({ compaction: invalid }, env)
    const warnings = captureWarnings(() => {
      assert.equal(compactionSettingsStatus(env).invalid, true)
      writeCompactionSettings(DEFAULT_COMPACTION_SETTINGS, env)
      assert.equal(compactionSettingsStatus(env).invalid, false)
      writeSettings({ compaction: invalid }, env)
      assert.equal(compactionSettingsStatus(env).invalid, true)
      assert.equal(compactionSettingsStatus(env).invalid, true)
    })
    assert.deepEqual(warnings, [
      'dsh-linux: invalid compaction settings, using defaults',
      'dsh-linux: invalid compaction settings, using defaults',
    ])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('console-warning dedupe is independent for each settings path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'compaction-warning-paths-'))
  const first = { HOME: dir, XDG_CONFIG_HOME: join(dir, 'first') }
  const second = { HOME: dir, XDG_CONFIG_HOME: join(dir, 'second') }
  const invalid = { auto: true, thresholdRatio: 0.75, headroomTokens: 65536, retainRatio: 0.75 }
  try {
    writeSettings({ compaction: invalid }, first)
    writeSettings({ compaction: invalid }, second)
    const warnings = captureWarnings(() => {
      assert.equal(compactionSettingsStatus(first).invalid, true)
      assert.equal(compactionSettingsStatus(first).invalid, true)
      assert.equal(compactionSettingsStatus(second).invalid, true)
      assert.equal(compactionSettingsStatus(second).invalid, true)
    })
    assert.deepEqual(warnings, [
      'dsh-linux: invalid compaction settings, using defaults',
      'dsh-linux: invalid compaction settings, using defaults',
    ])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
