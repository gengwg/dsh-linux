import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import launcher from '../src/launcher-env.cjs'
import settings from '../src/settings.cjs'

function setup(t, values = {}) {
  const home = mkdtempSync(join(tmpdir(), 'launcher-env-')), bin = join(home, '.local/bin'), path = join(home, 'path')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const dir of [bin, path]) mkdirSync(dir, { recursive: true })
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), PATH: `${path}:relative` }
  if (Object.keys(values).length > 0) settings.writeSettings(values, env)
  const program = (dir, name, mode = 0o755) => { const file = join(dir, name); writeFileSync(file, ''); chmodSync(file, mode); return file }
  const adopt = (options) => launcher.adoptLauncherEnv(env, { electron: '44', hasKeyring: () => true, ...options })
  return { env, bin, path, program, adopt }
}

test('in the official app the helpers and the keyring are found', (t) => {
  const s = setup(t, { cursorDelegation: true, claudeChrome: true })
  const engram = s.program(s.bin, 'engram'), claude = s.program(s.path, 'claude'), cursor = s.program(s.bin, 'cursor-agent')
  s.program(s.path, 'engram'); s.program(s.path, 'mcp-grafana', 0o644)
  const env = s.adopt()
  assert.equal(env.DSH_LINUX_CREDENTIALS, 'keyring')
  assert.equal(env.DSH_LINUX_ENGRAM, engram, 'the user\'s own copy wins')
  assert.equal(env.DSH_LINUX_CLAUDE_CHROME, claude)
  assert.equal(env.DSH_LINUX_CURSOR_AGENT, cursor)
  assert.equal(env.DSH_LINUX_MCP_GRAFANA, '', 'not executable')
})

test('opt-in features stay off, and without a keyring keys go to the file', (t) => {
  const s = setup(t)
  s.program(s.bin, 'claude'); s.program(s.bin, 'cursor-agent')
  const env = s.adopt({ hasKeyring: () => false })
  assert.deepEqual([env.DSH_LINUX_CLAUDE_CHROME, env.DSH_LINUX_CURSOR_AGENT, env.DSH_LINUX_CREDENTIALS], ['', '', 'file'])
})

test('what a launcher set wins, also when it is empty, and other hosts are left alone', (t) => {
  const s = setup(t)
  s.program(s.bin, 'engram')
  Object.assign(s.env, { DSH_LINUX_ENGRAM: '', DSH_LINUX_CREDENTIALS: 'file' })
  assert.equal(s.adopt().DSH_LINUX_ENGRAM, '')
  assert.equal(s.env.DSH_LINUX_CREDENTIALS, 'file')
  const other = setup(t), before = { ...other.env }
  other.program(other.bin, 'engram')
  assert.deepEqual(other.adopt({ electron: undefined }), before)
})
