import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { patchWorkspaceActivityOrder } from '../../scripts/patch-workspace-activity-order.mjs'
import { patchSessionWorkspaceMove } from '../../scripts/patch-session-workspace-move.mjs'
import { patchWorkspaceFoldedPending } from '../../scripts/patch-workspace-folded-pending.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PINNED_DSH = JSON.parse(readFileSync(join(repo, 'runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']
const UI_PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-workspace'
const UI_FILES = [
  'src/client/tree.ts',
  'src/client/rows/WorkspaceBrowser.tsx',
  'src/client/rows/Rows.tsx',
  'lib/client.js',
  'lib/types/client/tree.d.ts',
]
let pristineRoot

const removePristine = () => {
  if (pristineRoot !== undefined) rmSync(pristineRoot, { recursive: true, force: true })
}
process.on('exit', removePristine)

function preparePristine() {
  if (pristineRoot !== undefined) return pristineRoot
  mkdirSync(join(repo, '.superpowers/sdd'), { recursive: true })
  pristineRoot = mkdtempSync(join(repo, '.superpowers/sdd/pristine-folded-'))
  const result = spawnSync('npm', ['pack', `@deepseek-ai/dsh-client-ui-workspace@${PINNED_DSH}`, '--pack-destination', pristineRoot], { encoding: 'utf8' })
  assert.equal(result.status, 0, `pristine pack: ${result.stderr}`)
  const filename = result.stdout.trim().split('\n').at(-1)
  const unpacked = join(pristineRoot, 'unpacked')
  mkdirSync(unpacked, { recursive: true })
  const extract = spawnSync('tar', ['-xzf', join(pristineRoot, filename), '-C', unpacked], { encoding: 'utf8' })
  assert.equal(extract.status, 0, extract.stderr)
  return pristineRoot
}

function stage(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.folded-pending-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  const pristine = preparePristine()
  const scope = join(runtime, 'node_modules/@deepseek-ai')
  mkdirSync(scope, { recursive: true })
  cpSync(join(pristine, 'unpacked/package'), join(runtime, UI_PACKAGE), { recursive: true })
  for (const dependency of ['dsh-workspace', 'dsh-api-workspace-controller', 'dsh-working-directory']) {
    cpSync(join(repo, 'runtime/node_modules/@deepseek-ai', dependency), join(scope, dependency), { recursive: true })
  }
  return runtime
}

function patchedThroughChain(t) {
  const runtime = stage(t)
  patchWorkspaceActivityOrder(runtime)
  patchSessionWorkspaceMove(runtime)
  patchWorkspaceFoldedPending(runtime)
  return runtime
}

const readUi = (runtime, file) => readFileSync(join(runtime, UI_PACKAGE, file), 'utf8')

test('folded Workspace pending patch updates source, bundle, and declarations', (t) => {
  const runtime = patchedThroughChain(t)
  const tree = readUi(runtime, 'src/client/tree.ts')
  assert.match(tree, /pendingInteraction\?: SessionPendingInteractionStatus/)
  assert.match(tree, /workspaceParents\?: ReadonlyMap<string, WorkspaceId \| undefined>/)
  assert.match(tree, /function groupPendingInteraction\(/)
  assert.match(tree, /function strongerPendingInteraction\(/)
  const browser = readUi(runtime, 'src/client/rows/WorkspaceBrowser.tsx')
  assert.match(browser, /workspaceParents: parents/)
  assert.match(browser, /expandedGroups, parents, ungroupedSessionIds/)
  const rows = readUi(runtime, 'src/client/rows/Rows.tsx')
  assert.match(rows, /!row\.expanded && row\.pendingInteraction !== undefined/)
  assert.match(rows, /css\.rowResting\} role="img" aria-label=\{pending\.label\}/)
  assert.match(rows, /pendingStatus\(row\.pendingInteraction, t\)/)
  const bundle = readUi(runtime, 'lib/client.js')
  for (const needle of [
    'groupPendingInteraction',
    'strongerPendingInteraction',
    'workspaceParents:parents',
    'workspaceParents!==void 0',
    'pendingStatus(row.pendingInteraction,t)',
  ]) assert.ok(bundle.includes(needle), `shipped client must contain ${needle}`)
  const types = readUi(runtime, 'lib/types/client/tree.d.ts')
  assert.match(types, /pendingInteraction\?: SessionPendingInteractionStatus;/)
  assert.match(types, /workspaceParents\?: ReadonlyMap<string, WorkspaceId \| undefined>;/)
  const syntax = spawnSync(process.execPath, ['--check', join(runtime, UI_PACKAGE, 'lib/client.js')], { encoding: 'utf8' })
  assert.equal(syntax.status, 0, syntax.stderr)
})

test('folded Workspace pending patch is idempotent through the whole Workspace UI chain', (t) => {
  const runtime = patchedThroughChain(t)
  const once = Object.fromEntries(UI_FILES.map(file => [file, readUi(runtime, file)]))
  patchWorkspaceActivityOrder(runtime)
  patchSessionWorkspaceMove(runtime)
  patchWorkspaceFoldedPending(runtime)
  for (const file of UI_FILES) assert.equal(readUi(runtime, file), once[file], `${file} changed on rerun`)
})

test('folded Workspace pending patch rejects drift without partial writes', (t) => {
  const runtime = stage(t)
  patchWorkspaceActivityOrder(runtime)
  patchSessionWorkspaceMove(runtime)
  const before = Object.fromEntries(UI_FILES.map(file => [file, readUi(runtime, file)]))
  const rowsPath = join(runtime, UI_PACKAGE, 'src/client/rows/Rows.tsx')
  writeFileSync(rowsPath, readFileSync(rowsPath, 'utf8').replace('const row = group', 'const row = changedGroup'))
  const drifted = Object.fromEntries(UI_FILES.map(file => [file, readUi(runtime, file)]))
  assert.throws(() => patchWorkspaceFoldedPending(runtime), /folded workspace pending content anchor is unrecognized/)
  for (const file of UI_FILES) {
    assert.equal(readUi(runtime, file), drifted[file], `${file} changed after rejected patch`)
    if (file !== 'src/client/rows/Rows.tsx') assert.equal(readUi(runtime, file), before[file], `${file} changed unexpectedly`)
  }
})
