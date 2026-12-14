import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, lstatSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { copyRuntime } = require('../runtime-assets.cjs')
const required = [
  '@deepseek-ai/dsh/lib/bin.js',
  'dsh-linux-plugins/src/settings.js',
  'dsh-linux-bundle/cordis.patch.yml',
]

function fixture(files = required) {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-assets-'))
  const src = join(dir, 'src')
  for (const file of files) {
    mkdirSync(dirname(join(src, file)), { recursive: true })
    writeFileSync(join(src, file), 'test')
  }
  return { dir, src, dest: join(dir, 'dest') }
}

test('packaging copies every required runtime module', () => {
  const { dir, src, dest } = fixture()
  try {
    copyRuntime(src, dest)
    for (const file of required) assert.ok(lstatSync(join(dest, file)).isFile(), file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('packaging rejects every missing required runtime module', () => {
  for (const missing of required) {
    const { dir, src, dest } = fixture(required.filter((file) => file !== missing))
    try {
      assert.throws(() => copyRuntime(src, dest), new RegExp(`missing ${missing.replace(/[.*]/g, '\\$&')}`))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('packaging resolves a symlinked runtime root without deleting source files', () => {
  const { dir, src, dest } = fixture()
  try {
    const sourceLink = join(dir, 'source-link')
    symlinkSync(src, sourceLink, 'dir')
    copyRuntime(sourceLink, dest)
    for (const file of required) {
      assert.ok(lstatSync(join(src, file)).isFile(), `source ${file}`)
      assert.ok(lstatSync(join(dest, file)).isFile(), `destination ${file}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('packaging materializes first-party package symlinks', () => {
  const { dir, src, dest } = fixture()
  try {
    const linked = join(dir, 'linked-plugins')
    mkdirSync(join(linked, 'src'), { recursive: true })
    writeFileSync(join(linked, 'src/settings.js'), 'test')
    rmSync(join(src, 'dsh-linux-plugins'), { recursive: true, force: true })
    symlinkSync(linked, join(src, 'dsh-linux-plugins'), 'dir')
    copyRuntime(src, dest)
    assert.equal(lstatSync(join(dest, 'dsh-linux-plugins')).isSymbolicLink(), false)
    assert.ok(lstatSync(join(dest, 'dsh-linux-plugins/src/settings.js')).isFile())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
