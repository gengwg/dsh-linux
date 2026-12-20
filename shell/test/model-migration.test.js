import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { migrateImportedModelList } from '../src/model-migration.js'

const runtimeDir = resolve(import.meta.dirname, '../../runtime')
const marker = '.legacy-openrouter-models-migrated'

const PROFILE = `# Your patch layer for the DSH for Linux profile, applied after every bundle.
- id: auto-review
  config:
    allow: !!js "JSON.parse('[]')"
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      openrouter:
        apiKeyEnv: OPENROUTER_API_KEY
        api: openai-completions
        models:
          - id: moonshotai/kimi-k2
          - id: openrouter/free
            name: OpenRouter Free
            compat:
              supportsDeveloperRole: false
      ollama:
        api: openai-completions
        baseURL: http://127.0.0.1:11434/v1
        models:
          - id: local-only
`

const PROFILE_MIGRATED = `# Your patch layer for the DSH for Linux profile, applied after every bundle.
- id: auto-review
  config:
    allow: !!js "JSON.parse('[]')"
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      openrouter:
        apiKeyEnv: OPENROUTER_API_KEY
        api: openai-completions
      ollama:
        api: openai-completions
        baseURL: http://127.0.0.1:11434/v1
        models:
          - id: local-only
`

const LEGACY = `ui-onboarding:
  welcomeNoticeVersion: 2026-08-13.1
llm-pi-ai:
  providers:
    openrouter:
      apiKeyEnv: OPENROUTER_API_KEY
      api: openai-completions
      models:
        - id: moonshotai/kimi-k2
        - id: openrouter/free
          name: OpenRouter Free
          compat:
            supportsDeveloperRole: false
    ollama:
      api: openai-completions
      models:
        - id: local-only
`

const LEGACY_MIGRATED = `ui-onboarding:
  welcomeNoticeVersion: 2026-08-13.1
llm-pi-ai:
  providers:
    openrouter:
      apiKeyEnv: OPENROUTER_API_KEY
      api: openai-completions
    ollama:
      api: openai-completions
      models:
        - id: local-only
`

function stage(t, files = {}) {
  const dshHome = mkdtempSync(join(tmpdir(), 'model-migration-'))
  t.after(() => { rmSync(dshHome, { recursive: true, force: true }) })
  mkdirSync(join(dshHome, 'profiles/linux'), { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    const path = join(dshHome, name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, content)
  }
  return dshHome
}

test('an exact imported OpenRouter list is removed while YAML comments and expressions survive', (t) => {
  const dshHome = stage(t, {
    'profiles/linux/cordis.patch.yml': PROFILE,
    'settings.yaml.imported': LEGACY,
  })
  const patch = join(dshHome, 'profiles/linux/cordis.patch.yml')
  const importedBefore = readFileSync(join(dshHome, 'settings.yaml.imported'), 'utf8')
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), true)
  assert.equal(readFileSync(patch, 'utf8'), PROFILE_MIGRATED)
  assert.equal(readFileSync(`${patch}.bak`, 'utf8'), PROFILE)
  assert.equal(statSync(`${patch}.bak`).mode & 0o777, 0o600)
  assert.equal(existsSync(join(dshHome, 'profiles/linux', marker)), true)
  assert.equal(readFileSync(join(dshHome, 'settings.yaml.imported'), 'utf8'), importedBefore)
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), false)
  assert.equal(readFileSync(`${patch}.bak`, 'utf8'), PROFILE)
  // The migration runs once: a user who re-enters the same list keeps it.
  writeFileSync(patch, PROFILE)
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), false)
  assert.equal(readFileSync(patch, 'utf8'), PROFILE)
})

test('a model list edited in the profile layer is left alone', (t) => {
  const edited = PROFILE.replace('          - id: openrouter/free\n', '')
  const dshHome = stage(t, {
    'profiles/linux/cordis.patch.yml': edited,
    'settings.yaml.imported': LEGACY,
  })
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), false)
  assert.equal(readFileSync(join(dshHome, 'profiles/linux/cordis.patch.yml'), 'utf8'), edited)
  assert.equal(existsSync(join(dshHome, 'profiles/linux', marker)), true)
})

test('a regular legacy settings.yaml loses only its OpenRouter pin before import', (t) => {
  const dshHome = stage(t, { 'settings.yaml': LEGACY })
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), true)
  assert.equal(readFileSync(join(dshHome, 'settings.yaml'), 'utf8'), LEGACY_MIGRATED)
  assert.equal(readFileSync(join(dshHome, 'settings.yaml.bak'), 'utf8'), LEGACY)
  assert.equal(statSync(join(dshHome, 'settings.yaml.bak')).mode & 0o777, 0o600)
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), false)
})

test('a malformed profile patch is left untouched and not re-checked', (t) => {
  const broken = '- id: llm-pi-ai\n  config: [\n'
  const dshHome = stage(t, {
    'profiles/linux/cordis.patch.yml': broken,
    'settings.yaml.imported': LEGACY,
  })
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), false)
  assert.equal(readFileSync(join(dshHome, 'profiles/linux/cordis.patch.yml'), 'utf8'), broken)
  assert.equal(existsSync(join(dshHome, 'profiles/linux', marker)), true)
})

test('symlinked settings files are not rewritten', (t) => {
  const dshHome = stage(t, { 'profiles/linux/cordis.patch.yml': PROFILE })
  const target = join(dshHome, 'dotfiles/settings.yaml')
  mkdirSync(join(target, '..'), { recursive: true })
  writeFileSync(target, LEGACY)
  symlinkSync(target, join(dshHome, 'settings.yaml'))
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), false)
  assert.equal(readFileSync(target, 'utf8'), LEGACY)
  assert.equal(lstatSync(join(dshHome, 'settings.yaml')).isSymbolicLink(), true)
  assert.equal(existsSync(join(dshHome, 'settings.yaml.bak')), false)
})

test('a restored settings.yaml is left alone once the import marker exists', (t) => {
  const dshHome = stage(t, {
    'settings.yaml': LEGACY,
    'settings.yaml.imported': LEGACY,
  })
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), false)
  assert.equal(readFileSync(join(dshHome, 'settings.yaml'), 'utf8'), LEGACY)
  assert.equal(existsSync(join(dshHome, 'settings.yaml.bak')), false)
})

test('a missing legacy file or a non-patching profile is a quiet no-op', (t) => {
  const dshHome = stage(t, { 'profiles/linux/cordis.patch.yml': PROFILE })
  assert.equal(migrateImportedModelList({ dshHome, runtimeDir }), false)
  const second = stage(t, { 'settings.yaml': LEGACY })
  assert.equal(existsSync(join(second, 'profiles/linux/cordis.patch.yml')), false)
  assert.equal(migrateImportedModelList({ dshHome: second, runtimeDir }), true)
})
