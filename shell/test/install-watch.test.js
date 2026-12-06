import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { watchInstall } from '../src/install-watch.js'

test('a package upgrade (new file renamed into place) is noticed, even with identical content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'install-watch-'))
  try {
    const asar = join(dir, 'app.asar')
    writeFileSync(asar, 'v1')
    const watch = watchInstall([asar])
    assert.equal(watch.changed(), false)
    // dpkg unpacks to a temporary name and renames it over the old file.
    writeFileSync(join(dir, 'app.asar.dpkg-new'), 'v1')
    renameSync(join(dir, 'app.asar.dpkg-new'), asar)
    assert.equal(watch.changed(), true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('nothing to watch, or a file that disappears, never throws', () => {
  assert.equal(watchInstall([]).changed(), false)
  const dir = mkdtempSync(join(tmpdir(), 'install-watch-'))
  try {
    const asar = join(dir, 'app.asar')
    writeFileSync(asar, 'v1')
    const watch = watchInstall([asar, join(dir, 'missing')])
    assert.equal(watch.changed(), false)
    rmSync(asar)
    assert.equal(watch.changed(), true, 'removed mid-upgrade counts as changed')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
