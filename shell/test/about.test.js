import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { aboutPanelOptions } from '../src/about.js'

function runtimeWithDsh(version) {
  const runtime = mkdtempSync(join(tmpdir(), 'about-'))
  if (version) {
    mkdirSync(join(runtime, 'node_modules/@deepseek-ai/dsh'), { recursive: true })
    writeFileSync(join(runtime, 'node_modules/@deepseek-ai/dsh/package.json'), JSON.stringify({ version }))
  }
  return runtime
}

test('the version line names the app and the bundled dsh', () => {
  const options = aboutPanelOptions({ appVersion: '0.3.0-beta.4', runtime: runtimeWithDsh('0.2.2-rc.5'), icon: '/x/icon.png' })
  assert.equal(options.applicationName, 'DSH for Linux')
  assert.equal(options.applicationVersion, '0.3.0-beta.4 (dsh 0.2.2-rc.5)')
  assert.equal(options.iconPath, '/x/icon.png')
})

test('a missing dsh package still shows the app version', () => {
  const options = aboutPanelOptions({ appVersion: '0.3.0-beta.4', runtime: runtimeWithDsh(undefined) })
  assert.equal(options.applicationVersion, '0.3.0-beta.4 (dsh unknown)')
})
