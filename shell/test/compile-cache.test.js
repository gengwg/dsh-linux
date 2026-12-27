import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareCompileCache } from '../src/compile-cache.js'

test('the compile cache is private, per version, and drops other versions', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'compile-cache-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const first = prepareCompileCache({ env: {}, home, version: '1' })
  assert.equal(first, join(home, '.cache/dsh-linux/compile-cache/1'))
  assert.equal(statSync(first).mode & 0o777, 0o700)
  writeFileSync(join(first, 'entry'), '')
  for (const dir of [first, join(first, '..')]) chmodSync(dir, 0o777)
  assert.equal(prepareCompileCache({ env: {}, home, version: '1' }), first)
  for (const dir of [first, join(first, '..')]) assert.equal(statSync(dir).mode & 0o777, 0o700, 'an existing folder is made private')
  assert.ok(existsSync(join(first, 'entry')), 'the same version keeps its entries')
  const second = prepareCompileCache({ env: {}, home, version: '2' })
  assert.ok(existsSync(second) && !existsSync(first))
})

test('a cache folder that cannot be made is skipped, not an error', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'compile-cache-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const file = join(home, 'file')
  writeFileSync(file, '')
  assert.equal(prepareCompileCache({ env: { XDG_CACHE_HOME: file }, home, version: '1' }), undefined)
})
