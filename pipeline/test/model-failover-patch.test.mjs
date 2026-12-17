import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MODEL_FAILOVER_EDITS, patchModelFailover } from '../../scripts/patch-model-failover.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PACKAGE = 'node_modules/@deepseek-ai/dsh-agent-loop'
const files = Object.keys(MODEL_FAILOVER_EDITS)

function restorePristine(runtime) {
  for (const [relative, edits] of Object.entries(MODEL_FAILOVER_EDITS)) {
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
  const runtime = mkdtempSync(join(repo, 'runtime', '.model-failover-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  cpSync(join(repo, 'runtime', PACKAGE), join(runtime, PACKAGE), { recursive: true })
  restorePristine(runtime)
  return runtime
}

function snapshot(runtime) {
  return Object.fromEntries(files.map((file) => [file, readFileSync(join(runtime, PACKAGE, file), 'utf8')]))
}

test('model failover patch integrates schema, declarations, source, and shipped JavaScript', (t) => {
  const runtime = stage(t)
  patchModelFailover(runtime)
  const sourceConfig = readFileSync(join(runtime, PACKAGE, 'src/index.ts'), 'utf8')
  const sourceAgent = readFileSync(join(runtime, PACKAGE, 'src/agent.ts'), 'utf8')
  const bundle = readFileSync(join(runtime, PACKAGE, 'lib/index.js'), 'utf8')
  const declarations = readFileSync(join(runtime, PACKAGE, 'lib/types/index.d.ts'), 'utf8')
  assert.match(sourceConfig, /modelFallbacks/)
  assert.match(sourceAgent, /this\.model\.select\(fallback\)/)
  assert.match(sourceAgent, /!hasAttemptOutput\(live\)/)
  assert.match(bundle, /modelFallbacks/)
  assert.match(bundle, /this\.model\.select\(fallback\)/)
  assert.match(declarations, /modelFallbacks/)
})

test('model failover patch is idempotent', (t) => {
  const runtime = stage(t)
  patchModelFailover(runtime)
  const once = snapshot(runtime)
  patchModelFailover(runtime)
  assert.deepEqual(snapshot(runtime), once)
})

test('attempt output guard includes tool calls and fails closed on unknown blocks', async (t) => {
  const runtime = stage(t)
  patchModelFailover(runtime)
  const path = join(runtime, PACKAGE, 'lib/attempt-output-test.mjs')
  writeFileSync(path, `${readFileSync(join(runtime, PACKAGE, 'lib/index.js'), 'utf8')}\nexport { hasAttemptOutput };\n`)
  const { hasAttemptOutput } = await import(pathToFileURL(path).href)
  assert.equal(hasAttemptOutput({ blocks: () => [] }), false)
  assert.equal(hasAttemptOutput({ blocks: () => [{ type: 'tool-call' }] }), true)
  assert.equal(hasAttemptOutput({ blocks: () => { throw new Error('unknown open block') } }), true)
})

test('reasoning effort schema preserves open IDs without an unsafe cast', async (t) => {
  const patchSource = readFileSync(join(repo, 'scripts/patch-model-failover.mjs'), 'utf8')
  assert.doesNotMatch(patchSource, /as unknown as z<ReasoningEffortId>/)
  assert.match(patchSource, /z\.transform\(z\.string\(\)\.min\(1\), brandString<ReasoningEffortId>\)/)

  const runtime = stage(t)
  patchModelFailover(runtime)
  const { AgentLoop } = await import(pathToFileURL(join(runtime, PACKAGE, 'lib/index.js')).href)
  const config = AgentLoop.Config({ modelFallbacks: { primary: [{ provider: 'backup', model: 'backup-model', reasoningEffort: 'xhigh' }] } })
  assert.equal(config.modelFallbacks.primary[0].reasoningEffort, 'xhigh')
  assert.throws(() => AgentLoop.Config({ modelFallbacks: { primary: [{ provider: 'backup', model: 'backup-model', reasoningEffort: '' }] } }), /reasoningEffort/)
  assert.throws(() => AgentLoop.Config({ modelFallbacks: { primary: [{ provider: 'backup', model: 'backup-model', reasoningEffort: 42 }] } }), /reasoningEffort/)
})

test('model failover patch rejects upstream drift without partial writes', (t) => {
  const runtime = stage(t)
  const changed = join(runtime, PACKAGE, 'src/agent.ts')
  writeFileSync(changed, readFileSync(changed, 'utf8').replace('private async step(', 'private async changedStep('))
  const before = snapshot(runtime)
  assert.throws(() => patchModelFailover(runtime), /model failover content anchor is unrecognized/)
  assert.deepEqual(snapshot(runtime), before)
})

test('development installs and upgrades apply model failover after existing patches and before E2E', () => {
  const installer = readFileSync(join(repo, 'scripts/dev-install.sh'), 'utf8')
  const existingInstallPatch = installer.indexOf('node scripts/patch-workspace-activity-order.mjs runtime')
  const failoverInstallPatch = installer.indexOf('node scripts/patch-model-failover.mjs runtime')
  assert.ok(existingInstallPatch >= 0, 'existing install patch anchor is missing')
  assert.ok(failoverInstallPatch > existingInstallPatch, 'development installer must apply model failover after existing patches')

  const upgrade = readFileSync(join(repo, 'pipeline/upgrade.mjs'), 'utf8')
  const existingUpgradePatch = upgrade.indexOf("join(work, 'scripts/patch-workspace-activity-order.mjs')")
  const failoverUpgradePatch = upgrade.indexOf("join(work, 'scripts/patch-model-failover.mjs')")
  const e2e = upgrade.indexOf("check('end-to-end: headless")
  assert.ok(existingUpgradePatch >= 0, 'existing upgrade patch anchor is missing')
  assert.ok(failoverUpgradePatch > existingUpgradePatch, 'upgrade must apply model failover after existing patches')
  assert.ok(e2e > failoverUpgradePatch, 'upgrade must patch model failover before E2E')
})

test('README documents opt-in routes, safety behavior, and upstream removal', () => {
  const readme = readFileSync(join(repo, 'README.md'), 'utf8')
  assert.ok(readme.includes('modelFallbacks'), 'README must show the configuration key')
  assert.ok(readme.includes('retryableCodes'), 'README must explain eligible failures')
  assert.match(readme, /partial assistant output/i, 'README must state the partial-output boundary')
  assert.match(readme, /remove the model failover patch/i, 'README must state the upstream removal rule')
})
