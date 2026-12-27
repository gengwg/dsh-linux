import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { migrateToDsh040 } from '../src/dsh-040-migration.js'

const runtimeDir = resolve(import.meta.dirname, '../../runtime')

const SAVED_MODE = `# Your patch layer for the DSH for Linux profile, applied after every bundle.
- id: preset-standard
  name: "@deepseek-ai/dsh-agent-preset"
  config:
    id: standard
    plugins:
      - id: tool-bash
        name: "@deepseek-ai/dsh-tool-bash"
        disabled: !!js process.platform === 'win32'
      - id: delegation
        name: cordis:group
        group: true
        isolate:
          workflowEngine: true
        config:
          - id: tool-subagent
            name: "@deepseek-ai/dsh-tool-subagent"
            config:
              provider: spawn
          - id: workflow-ptc
            name: "@deepseek-ai/dsh-workflow-ptc"
            config:
              provider: spawn
          - id: tool-workflow
            name: "@deepseek-ai/dsh-tool-workflow"
      - id: planning
        name: cordis:group
        group: true
        isolate:
          planMode: true
        config: []
`

const MIGRATED_MODE = `# Your patch layer for the DSH for Linux profile, applied after every bundle.
- id: preset-standard
  name: "@deepseek-ai/dsh-agent-preset"
  config:
    id: standard
    plugins:
      - id: tool-bash
        name: "@deepseek-ai/dsh-tool-bash"
        disabled: !!js process.platform === 'win32'
      - id: delegation
        name: cordis:group
        group: true
        config:
          - id: tool-subagent
            name: "@deepseek-ai/dsh-tool-subagent"
            config:
              provider: spawn
      - id: planning
        name: cordis:group
        group: true
        isolate:
          planMode: true
        config: []
`

function home(t, patch) {
  const dshHome = mkdtempSync(join(tmpdir(), 'dsh-040-migration-'))
  t.after(() => { rmSync(dshHome, { recursive: true, force: true }) })
  const profile = join(dshHome, 'profiles/linux')
  mkdirSync(profile, { recursive: true })
  mkdirSync(join(dshHome, 'storages'))
  const patchPath = join(profile, 'cordis.patch.yml')
  if (patch !== undefined) writeFileSync(patchPath, patch, { mode: 0o600 })
  return { dshHome, profile, patchPath, run: () => migrateToDsh040({ dshHome, runtimeDir }) }
}

test('a saved mode loses only the tools dsh 0.4.0 deleted, with the original kept', (t) => {
  const h = home(t, SAVED_MODE)
  assert.equal(h.run(), true)
  assert.equal(readFileSync(h.patchPath, 'utf8'), MIGRATED_MODE)
  assert.equal(readFileSync(`${h.patchPath}.pre-0.4.0.bak`, 'utf8'), SAVED_MODE)
})

test('the migration runs once per profile', (t) => {
  const h = home(t, SAVED_MODE)
  h.run()
  writeFileSync(h.patchPath, SAVED_MODE)
  assert.equal(h.run(), false)
  assert.equal(readFileSync(h.patchPath, 'utf8'), SAVED_MODE)
})

test('a patch layer without retired rows is left byte for byte', (t) => {
  const patch = '# mine\n- id:   ui-theme\n  config: { preference: dark }\n'
  const h = home(t, patch)
  assert.equal(h.run(), false)
  assert.equal(readFileSync(h.patchPath, 'utf8'), patch)
  assert.ok(!existsSync(`${h.patchPath}.pre-0.4.0.bak`))
})

test('the stores 0.4.0 rewrites are copied once, before the first start', (t) => {
  const h = home(t, '[]\n')
  const store = join(h.dshHome, 'storages/workspace.json')
  writeFileSync(store, '{"version":2}')
  h.run()
  writeFileSync(store, '{"version":3}')
  rmSync(join(h.profile, '.dsh-0.4.0-migrated'))
  h.run()
  assert.equal(readFileSync(`${store}.pre-0.4.0.bak`, 'utf8'), '{"version":2}')
  assert.ok(!existsSync(join(h.dshHome, 'storages/schedule.json.pre-0.4.0.bak')))
})

test('a store that cannot be copied does not stop the cleanup, and is not copied after 0.4 rewrote it', (t) => {
  const h = home(t, SAVED_MODE)
  const store = join(h.dshHome, 'storages/workspace.json')
  mkdirSync(store)
  assert.throws(h.run, /no downgrade copy was kept/)
  assert.equal(readFileSync(h.patchPath, 'utf8'), MIGRATED_MODE)
  rmSync(store, { recursive: true })
  writeFileSync(store, '{"version":3}')
  assert.equal(h.run(), false)
  assert.ok(!existsSync(`${store}.pre-0.4.0.bak`))
})

test('a malformed or symlinked patch layer is not rewritten', (t) => {
  const malformed = home(t, '- id: [\n')
  assert.equal(malformed.run(), false)
  assert.equal(readFileSync(malformed.patchPath, 'utf8'), '- id: [\n')
  const linked = home(t)
  const target = join(linked.dshHome, 'dotfiles.yml')
  writeFileSync(target, SAVED_MODE)
  symlinkSync(target, linked.patchPath)
  assert.equal(linked.run(), false)
  assert.equal(readFileSync(target, 'utf8'), SAVED_MODE)
})
