import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { PROVIDER_ERROR_CLASSIFICATION_EDITS, patchProviderErrorClassification } from '../../scripts/patch-provider-error-classification.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PACKAGE = 'node_modules/@deepseek-ai/dsh-llm-pi-ai'
const files = Object.keys(PROVIDER_ERROR_CLASSIFICATION_EDITS)

function restorePristine(runtime) {
  for (const [relative, edits] of Object.entries(PROVIDER_ERROR_CLASSIFICATION_EDITS)) {
    const path = join(runtime, PACKAGE, relative)
    let text = readFileSync(path, 'utf8')
    for (const edit of edits) {
      if (text.includes(edit.after)) text = text.replace(edit.after, edit.before)
      else assert.ok(text.includes(edit.before), `${relative}: missing pristine ${edit.name} anchor`)
    }
    writeFileSync(path, text)
  }
}

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.provider-error-classification-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  cpSync(join(repo, 'runtime', PACKAGE), join(runtime, PACKAGE), { recursive: true })
  restorePristine(runtime)
  return runtime
}

function snapshot(runtime) {
  return Object.fromEntries(files.map((file) => [file, readFileSync(join(runtime, PACKAGE, file), 'utf8')]))
}

test('provider error patch classifies guardrails without hiding ordinary authentication failures', async (t) => {
  const runtime = stage(t)
  patchProviderErrorClassification(runtime)
  const path = join(runtime, PACKAGE, 'lib/classifier-test.mjs')
  writeFileSync(path, `${readFileSync(join(runtime, PACKAGE, 'lib/index.js'), 'utf8')}\nexport { classifyPiAiError };\n`)
  const { classifyPiAiError } = await import(pathToFileURL(path).href)
  const source = readFileSync(join(runtime, PACKAGE, 'src/stream.ts'), 'utf8')
  assert.ok(source.includes('/\\bOrg member budget limit exceeded\\b/i'))
  assert.ok(source.includes('/request blocked by content filter/i'))

  const contentFilter = '403: {"message":"Request blocked by content filter: Content filter redaction would produce invalid tool call arguments","code":403}'
  assert.equal(classifyPiAiError(contentFilter, 403), 'INVALID_REQUEST')
  assert.equal(classifyPiAiError(contentFilter), 'INVALID_REQUEST')
  assert.equal(classifyPiAiError('403: {"message":"Request blocked by content filter: invalid_api_key","code":403}', 403), 'INVALID_REQUEST')
  assert.equal(classifyPiAiError('403: {"message":"Org member budget limit exceeded: Request blocked by content filter","code":403}', 403), 'INVALID_REQUEST')

  const budget = '403: {"message":"Org member budget limit exceeded (daily limit). Contact your org admin. $1.01 of $1.00 used; resets 2030-01-01T00:00:00.000Z.","code":403}'
  assert.equal(classifyPiAiError(budget, 403), 'QUOTA')
  const workspaceBudget = '403: {"message":"Workspace monthly budget of $100.00 exceeded. Contact your org admin. $100.01 of $100.00 used; resets 2030-01-01T00:00:00.000Z.","code":403,"metadata":{"limit_source":"openrouter_workspace_budget","scope":"workspace"}}'
  assert.equal(classifyPiAiError(workspaceBudget, 403), 'QUOTA')
  assert.equal(classifyPiAiError(workspaceBudget), 'QUOTA')
  assert.equal(classifyPiAiError(workspaceBudget.replaceAll('403', '401'), 401), 'AUTH')
  assert.equal(classifyPiAiError('403: {"message":"Key disabled","code":403,"metadata":{"limit_source":"openrouter_key_policy"}}', 403), 'AUTH')
  assert.equal(classifyPiAiError('403: {"message":"Another service budget limit exceeded","code":403}', 403), 'AUTH')
  assert.equal(classifyPiAiError('request 403: Org member budget limit exceeded'), 'AUTH')
  assert.equal(classifyPiAiError('request 403: Request blocked by content filter'), 'AUTH')
  assert.equal(classifyPiAiError('{"message":"Org member budget limit exceeded","code":403}'), 'QUOTA')
  assert.equal(classifyPiAiError('{"message":"Request blocked by content filter","code":403}'), 'INVALID_REQUEST')
  assert.equal(classifyPiAiError('401: {"message":"Org member budget limit exceeded (daily limit).","code":401}', 401), 'AUTH')
  assert.equal(classifyPiAiError('403: invalid API key', 403), 'AUTH')
  assert.equal(classifyPiAiError('401: invalid API key', 401), 'AUTH')
})

test('provider error classification patch is idempotent', (t) => {
  const runtime = stage(t)
  patchProviderErrorClassification(runtime)
  const once = snapshot(runtime)
  patchProviderErrorClassification(runtime)
  assert.deepEqual(snapshot(runtime), once)
})

test('provider error classification patch completes a partially applied runtime', async (t) => {
  const runtime = stage(t)
  const [sourceEdit] = PROVIDER_ERROR_CLASSIFICATION_EDITS['src/stream.ts']
  const sourcePath = join(runtime, PACKAGE, 'src/stream.ts')
  writeFileSync(sourcePath, readFileSync(sourcePath, 'utf8').replace(sourceEdit.before, sourceEdit.after))

  patchProviderErrorClassification(runtime)
  const once = snapshot(runtime)
  patchProviderErrorClassification(runtime)
  assert.deepEqual(snapshot(runtime), once)

  const path = join(runtime, PACKAGE, 'lib/partial-classifier-test.mjs')
  writeFileSync(path, `${readFileSync(join(runtime, PACKAGE, 'lib/index.js'), 'utf8')}\nexport { classifyPiAiError };\n`)
  const { classifyPiAiError } = await import(pathToFileURL(path).href)
  assert.equal(classifyPiAiError('403: Request blocked by content filter', 403), 'INVALID_REQUEST')
})

test('provider error classification patch upgrades a runtime holding its previous version', (t) => {
  const runtime = stage(t)
  const pristine = snapshot(runtime)
  patchProviderErrorClassification(runtime)
  const current = snapshot(runtime)
  for (const [file, [edit]] of Object.entries(PROVIDER_ERROR_CLASSIFICATION_EDITS)) {
    assert.notEqual(edit.previous[0], edit.after)
    writeFileSync(join(runtime, PACKAGE, file), pristine[file].replace(edit.before, edit.previous[0]))
  }
  patchProviderErrorClassification(runtime)
  assert.deepEqual(snapshot(runtime), current)

  const [edit] = PROVIDER_ERROR_CLASSIFICATION_EDITS['src/stream.ts']
  writeFileSync(join(runtime, PACKAGE, 'src/stream.ts'), pristine['src/stream.ts'].replace(edit.before, `${edit.before}\n${edit.previous[0]}`))
  assert.throws(() => patchProviderErrorClassification(runtime), /anchor matched 2 times/)
})

test('provider error classification patch allows unrelated upstream drift when anchors match', (t) => {
  const runtime = stage(t)
  const changed = join(runtime, PACKAGE, 'src/stream.ts')
  writeFileSync(changed, `${readFileSync(changed, 'utf8')}\n// Upstream change outside the classifier.\n`)
  patchProviderErrorClassification(runtime)
  const patched = readFileSync(changed, 'utf8')
  assert.match(patched, /request blocked by content filter/)
  assert.match(patched, /Upstream change outside the classifier/)
})

test('provider error classification patch rejects duplicated patched text', (t) => {
  const runtime = stage(t)
  const [edit] = PROVIDER_ERROR_CLASSIFICATION_EDITS['src/stream.ts']
  const changed = join(runtime, PACKAGE, 'src/stream.ts')
  writeFileSync(changed, readFileSync(changed, 'utf8').replace(edit.before, `${edit.after}\n${edit.after}`))
  assert.throws(() => patchProviderErrorClassification(runtime), /replacement matched 2 times/)
})

test('provider error classification patch rejects upstream drift without partial writes', (t) => {
  const runtime = stage(t)
  const changed = join(runtime, PACKAGE, 'src/stream.ts')
  writeFileSync(changed, readFileSync(changed, 'utf8').replace('  const statusSource =', '  const changedStatusSource ='))
  const before = snapshot(runtime)
  assert.throws(() => patchProviderErrorClassification(runtime), /guardrail failure ordering anchor not found/)
  const version = JSON.parse(readFileSync(join(runtime, PACKAGE, 'package.json'), 'utf8')).version
  assert.throws(() => patchProviderErrorClassification(runtime), new RegExp(version.replace(/\./g, '\\.')))
  assert.deepEqual(snapshot(runtime), before)
})

test('provider error classification patch rejects mixed pristine and replacement blocks', (t) => {
  const runtime = stage(t)
  const [edit] = PROVIDER_ERROR_CLASSIFICATION_EDITS['src/stream.ts']
  const changed = join(runtime, PACKAGE, 'src/stream.ts')
  writeFileSync(changed, readFileSync(changed, 'utf8').replace(edit.before, `${edit.before}\n${edit.after}`))
  assert.throws(() => patchProviderErrorClassification(runtime), /mixed pristine and replacement blocks/)
})

test('provider error classification patch rolls back earlier writes when a later write fails', (t) => {
  const runtime = stage(t)
  const before = snapshot(runtime)
  let failed = false
  assert.throws(() => patchProviderErrorClassification(runtime, (path, text) => {
    if (path.endsWith('lib/index.js') && !failed) {
      failed = true
      throw new Error('simulated later write failure')
    }
    writeFileSync(path, text)
  }), /simulated later write failure/)
  assert.deepEqual(snapshot(runtime), before)
})

test('provider error classification patch restores a file whose write fails mid-write', (t) => {
  const runtime = stage(t)
  const before = snapshot(runtime)
  let failed = false
  assert.throws(() => patchProviderErrorClassification(runtime, (path, text) => {
    if (path.endsWith('src/stream.ts')) {
      writeFileSync(path, text)
      if (!failed) {
        failed = true
        throw new Error('simulated mid-write failure')
      }
      return
    }
    writeFileSync(path, text)
  }), /simulated mid-write failure/)
  assert.deepEqual(snapshot(runtime), before)
})

test('provider error classification patch preserves the original error when rollback also fails', (t) => {
  const runtime = stage(t)
  const originalSource = readFileSync(join(runtime, PACKAGE, 'src/stream.ts'), 'utf8')
  let thrown
  try {
    patchProviderErrorClassification(runtime, (path, text) => {
      if (path.endsWith('lib/index.js')) throw new Error('simulated later write failure')
      if (path.endsWith('src/stream.ts') && text === originalSource) throw new Error('simulated rollback failure')
      writeFileSync(path, text)
    })
  } catch (error) { thrown = error }
  assert.ok(thrown instanceof AggregateError)
  assert.match(thrown.message, /src\/stream.ts/)
  assert.match(thrown.message, /dev-install\.sh/)
  assert.match(thrown.message, /reinstall the pinned upstream package/)
  assert.deepEqual(thrown.errors.map((error) => error.message), ['simulated later write failure', 'simulated rollback failure', 'simulated later write failure'])
})

test('provider error classification CLI patches when invoked through a symlink', (t) => {
  const runtime = stage(t)
  const link = join(runtime, 'patch-provider-error-classification.mjs')
  symlinkSync(join(repo, 'scripts/patch-provider-error-classification.mjs'), link)
  const result = spawnSync(process.execPath, [link, runtime], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(readFileSync(join(runtime, PACKAGE, 'src/stream.ts'), 'utf8'), /request blocked by content filter/)
})

test('development installs and upgrades apply provider error classification before E2E', () => {
  const installer = readFileSync(join(repo, 'scripts/dev-install.sh'), 'utf8')
  const failoverInstall = installer.indexOf('node scripts/patch-model-failover.mjs runtime')
  const classifierInstall = installer.indexOf('node scripts/patch-provider-error-classification.mjs runtime')
  assert.ok(failoverInstall >= 0, 'model failover install anchor is missing')
  assert.ok(classifierInstall > failoverInstall, 'development installer must apply provider error classification after model failover')

  const upgrade = readFileSync(join(repo, 'pipeline/upgrade.mjs'), 'utf8')
  const failoverUpgrade = upgrade.indexOf("join(work, 'scripts/patch-model-failover.mjs')")
  const classifierUpgrade = upgrade.indexOf("join(work, 'scripts/patch-provider-error-classification.mjs')")
  const e2e = upgrade.indexOf("check('end-to-end: headless")
  assert.ok(failoverUpgrade >= 0, 'model failover upgrade anchor is missing')
  assert.ok(classifierUpgrade > failoverUpgrade, 'upgrade must apply provider error classification after model failover')
  assert.ok(e2e > classifierUpgrade, 'upgrade must patch provider error classification before E2E')
})
