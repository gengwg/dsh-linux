import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import settings from '../src/settings.cjs'

const { browserUseEnabled, browserUseConfig } = settings

function withSettings(value, run) {
  const dir = mkdtempSync(join(tmpdir(), 'browser-use-settings-'))
  try {
    if (value !== undefined) {
      mkdirSync(join(dir, '.config/dsh-linux'), { recursive: true })
      writeFileSync(join(dir, '.config/dsh-linux/settings.json'), typeof value === 'string' ? value : JSON.stringify({ browserUse: value }))
    }
    return run({ HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('browser-use is off unless settings.json opts in', () => {
  for (const value of [undefined, false, null, 'yes', 1, []]) {
    withSettings(value, (env) => {
      assert.equal(browserUseEnabled(env), false, JSON.stringify(value))
      assert.deepEqual(browserUseConfig(env), { mode: 'launch', headless: true })
    })
  }
  // A malformed settings file reads as empty rather than throwing at boot.
  withSettings('{bad', (env) => {
    assert.equal(browserUseEnabled(env), false)
    assert.deepEqual(browserUseConfig(env), { mode: 'launch', headless: true })
  })
})

test('browserUse true enables an isolated headless launch by default', () => {
  withSettings(true, (env) => {
    assert.equal(browserUseEnabled(env), true)
    assert.deepEqual(browserUseConfig(env), { mode: 'launch', headless: true })
  })
})

test('browserUse object can show the browser and select a Chromium executable', () => {
  withSettings({ headless: false }, (env) => {
    assert.equal(browserUseEnabled(env), true)
    assert.deepEqual(browserUseConfig(env), { mode: 'launch', headless: false })
  })
  withSettings({ executablePath: `  ${process.execPath}  ` }, (env) => {
    assert.equal(browserUseEnabled(env), true)
    assert.deepEqual(browserUseConfig(env), { mode: 'launch', headless: true, executablePath: process.execPath })
  })
  for (const executablePath of ['relative/chromium', '/does/not/exist', '/etc/hosts']) {
    withSettings({ executablePath }, (env) => {
      assert.equal(browserUseEnabled(env), true)
      assert.deepEqual(browserUseConfig(env), { mode: 'launch', headless: true }, executablePath)
    })
  }
  withSettings({ enabled: false, headless: false }, (env) => {
    assert.equal(browserUseEnabled(env), false)
    assert.deepEqual(browserUseConfig(env), { mode: 'launch', headless: false })
  })
})

test('an unreadable settings file fails closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-use-settings-'))
  try {
    mkdirSync(join(dir, '.config/dsh-linux/settings.json'), { recursive: true })
    const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') }
    assert.equal(browserUseEnabled(env), false)
    assert.deepEqual(browserUseConfig(env), { mode: 'launch', headless: true })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
