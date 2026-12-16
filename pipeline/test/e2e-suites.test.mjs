import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { E2E_REPORTERS, e2eCheck, e2eResult, e2eSuites } from '../e2e-suites.mjs'

const repo = resolve(import.meta.dirname, '../..')

test('a suite added under test/e2e runs on the next upgrade without being listed', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-e2e-suites-'))
  try {
    mkdirSync(join(root, 'test/e2e'), { recursive: true })
    writeFileSync(join(root, 'test/e2e/new-window.test.mjs'), "import { openWorkspace } from '../support/app-ui.mjs'\n")
    writeFileSync(join(root, 'test/e2e/new-cli.test.mjs'), "import { makeHome } from '../support/dsh-env.mjs'\n")
    writeFileSync(join(root, 'test/e2e/new-launch.test.mjs'), 'import { launchApp } from "../support/cdp.mjs"\n')
    writeFileSync(join(root, 'test/e2e/notes.md'), 'not a suite\n')
    assert.deepEqual(e2eSuites(root), { headless: ['test/e2e/new-cli.test.mjs'], app: ['test/e2e/new-launch.test.mjs', 'test/e2e/new-window.test.mjs'] })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the desktop suites in this checkout go with the desktop check', () => {
  const { headless, app } = e2eSuites(repo)
  for (const f of ['app', 'document-copy', 'message-actions', 'workspace-order', 'plugin-install']) assert.ok(app.includes(`test/e2e/${f}.test.mjs`), f)
  for (const f of ['headless', 'cross-harness', 'mock-llm']) assert.ok(headless.includes(`test/e2e/${f}.test.mjs`), f)
})

// Real `node --test` runs over throwaway suites, read the way the pipeline reads them.
function runSuites(sources) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-e2e-result-'))
  try {
    const files = Object.entries(sources).map(([name, body]) => {
      writeFileSync(join(root, name), `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\n${body}\n`)
      return name
    })
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const r = spawnSync(process.execPath, ['--test', ...E2E_REPORTERS, ...files], { cwd: root, encoding: 'utf8', env })
    return e2eResult(r, files)
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test('a pass counts passed and skipped tests across suites', () => {
  const result = runSuites({ 'a.test.mjs': "test('ok', () => {})", 'b.test.mjs': "test('later', { skip: 'opt-in' }, () => {})" })
  assert.deepEqual(result, { ok: true, detail: '1 passed, 1 skipped (a.test.mjs, b.test.mjs)' })
})

test('a run where every test skipped fails and says so', () => {
  const result = runSuites({ 'a.test.mjs': "test('needs xvfb', { skip: 'no xvfb-run' }, () => {})" })
  assert.deepEqual(result, { ok: false, detail: 'no test passed (1 skipped)' })
})

test('a failure keeps the assertion message', () => {
  const result = runSuites({ 'a.test.mjs': "test('panel', () => { assert.ok(false, 'the panel never asked gh') })" })
  assert.equal(result.ok, false)
  assert.match(result.detail, /the panel never asked gh/)
})

test('a failure reports the failing test, not a passing one whose title says fail', () => {
  const result = runSuites({ 'a.test.mjs': "test('restart fails gracefully', () => {})\ntest('panel', () => { assert.ok(false, 'the panel never asked gh') })" })
  assert.equal(result.ok, false)
  assert.doesNotMatch(result.detail, /restart fails gracefully/)
  assert.match(result.detail, /panel/)
  assert.match(result.detail, /the panel never asked gh/)
})

test('a group with no suites fails without running anything', () => {
  let ran = false
  const result = e2eCheck(() => { ran = true; return { status: 0, stdout: '# pass 1\n', stderr: '' } }, [])
  assert.equal(ran, false, 'node --test with no files would run its default discovery')
  assert.deepEqual(result, { ok: false, detail: 'no suites to run' })
})

test('a group that hit its timeout says so', () => {
  const r = spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { encoding: 'utf8', timeout: 100 })
  const result = e2eResult(r, ['a.test.mjs'])
  assert.equal(result.ok, false)
  assert.match(result.detail, /timed out/)
})
