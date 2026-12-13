import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'

const require = createRequire(import.meta.url)
const config = require('../electron-builder.config.cjs')
const base = require('../package.json').version
const debVersion = (v) => v.replace('-', '~')
const newer = (a, b) => { try { execFileSync('dpkg', ['--compare-versions', a, 'gt', b]); return true } catch { return false } }

test('every build is its own package version, newer than the last, and the file name stays put', () => {
  const v = config.extraMetadata.version
  assert.match(v, new RegExp(`^${base.replace(/\./g, '\\.')}\\+\\d{14}\\.g[0-9a-f]{7,}(\\.dirty)?$`))
  assert.ok(newer(debVersion(v), debVersion(base)), `${v} must install over ${base}`)
  const later = v.replace(/\+\d{14}/, '+99991231235959')
  assert.ok(newer(debVersion(later), debVersion(v)), 'a later build must install over an earlier one')
  assert.equal(config.artifactName, `\${productName}_${base}_\${arch}.\${ext}`)
})

test('the desktop entry offers "Start on-call shift"', () => {
  assert.equal(config.linux.desktop.entry.Actions, 'oncall;')
  assert.deepEqual(config.linux.desktop.desktopActions.oncall, { Name: 'Start on-call shift', Exec: '/opt/dsh-linux/dsh-linux --oncall' })
})

test('the plain-Node supervisor ships outside ASAR without weakening Electron fuses', () => {
  assert.equal(config.electronFuses.runAsNode, false)
  const resource = config.extraResources.find((entry) => entry.to === 'host-process.js')
  assert.ok(resource, 'host-process.js is a packaged resource')
  assert.ok(existsSync(resource.from), 'the packaged supervisor exists in the checkout')
})
