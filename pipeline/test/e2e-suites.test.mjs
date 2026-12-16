import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { e2eSuites } from '../e2e-suites.mjs'

const repo = resolve(import.meta.dirname, '../..')

test('a suite added under test/e2e runs on the next upgrade without being listed', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-e2e-suites-'))
  try {
    mkdirSync(join(root, 'test/e2e'), { recursive: true })
    writeFileSync(join(root, 'test/e2e/new-window.test.mjs'), "import { openWorkspace } from '../support/app-ui.mjs'\n")
    writeFileSync(join(root, 'test/e2e/new-cli.test.mjs'), "import { makeHome } from '../support/dsh-env.mjs'\n")
    writeFileSync(join(root, 'test/e2e/notes.md'), 'not a suite\n')
    assert.deepEqual(e2eSuites(root), { headless: ['test/e2e/new-cli.test.mjs'], app: ['test/e2e/new-window.test.mjs'] })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the desktop suites in this checkout go with the desktop check', () => {
  const { headless, app } = e2eSuites(repo)
  for (const f of ['app', 'document-copy', 'workspace-order', 'plugin-install']) assert.ok(app.includes(`test/e2e/${f}.test.mjs`), f)
  for (const f of ['headless', 'cross-harness', 'mock-llm']) assert.ok(headless.includes(`test/e2e/${f}.test.mjs`), f)
})
