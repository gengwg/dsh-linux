import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeChromeHostEnv, findClaudeChrome } from '../src/claude-chrome.js'

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'claude-chrome-discovery-'))
  const bin = join(home, '.local/bin')
  mkdirSync(bin, { recursive: true })
  const executable = join(bin, 'claude')
  writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  return { home, executable, env: { HOME: home, PATH: '/usr/bin' }, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

test('finds Claude in the user bin and only explicit opt-in reaches the Host', () => {
  const f = fixture()
  try {
    assert.equal(findClaudeChrome(f.env), f.executable)
    assert.deepEqual(claudeChromeHostEnv(f.env, true), { DSH_LINUX_CLAUDE_CHROME: f.executable })
    for (const enabled of [false, undefined, null, 0, 1, 'true', {}, []]) {
      assert.deepEqual(claudeChromeHostEnv({ ...f.env, DSH_LINUX_CLAUDE_CHROME: '/inherited' }, enabled), { DSH_LINUX_CLAUDE_CHROME: '' })
    }
    assert.deepEqual(claudeChromeHostEnv({ ...f.env, PATH: '/does-not-exist', HOME: '/does-not-exist' }, true), { DSH_LINUX_CLAUDE_CHROME: '' })
  } finally { f.cleanup() }
})

test('a non-executable claude file is not discovered', () => {
  const f = fixture()
  try {
    const plain = join(f.home, '.local/bin', 'claude')
    // writeFileSync's mode only applies at creation; the fixture already made
    // this file executable, so drop the bit explicitly.
    chmodSync(plain, 0o644)
    assert.equal(findClaudeChrome(f.env), undefined)
    assert.deepEqual(claudeChromeHostEnv(f.env, true), { DSH_LINUX_CLAUDE_CHROME: '' })
  } finally { f.cleanup() }
})

test('relative PATH directories are skipped so the command is always absolute', () => {
  const work = mkdtempSync(join(tmpdir(), 'claude-chrome-cwd-'))
  const home = mkdtempSync(join(tmpdir(), 'claude-chrome-home-'))
  try {
    mkdirSync(join(work, 'bin'))
    writeFileSync(join(work, 'bin', 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const cwd = process.cwd()
    process.chdir(work)
    try {
      assert.equal(findClaudeChrome({ HOME: home, PATH: 'bin' }), undefined)
    } finally { process.chdir(cwd) }
  } finally {
    rmSync(work, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
