// Checks against an installed DSH (DSH_NODE_MODULES=<dsh>/node_modules) that the
// upstream behavior this plugin relies on still holds. The root suite checks the
// pinned release; the upgrade pipeline checks each candidate before it ships.
// These are intentional source-contract guards: an upstream formatting change may
// require updating a pattern, but a failure must be reviewed before the candidate ships.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.DSH_NODE_MODULES
const skip = root ? false : 'set DSH_NODE_MODULES to an installed DSH node_modules'
const read = rel => readFileSync(join(root, '@deepseek-ai', rel), 'utf8')

test('sidebar rows carry the keys this plugin reads the order from', { skip }, () => {
  const rows = read('dsh-client-ui-workspace/src/client/rows/Rows.tsx')
  assert.match(rows, /data-row-key=\{`session:\$\{node\.id\}`\}/)
  assert.match(rows, /data-row-key=\{`workspace:\$\{group\.key\}`\}/)
})

test('uiWorkspace still opens sessions and workspaces', { skip }, () => {
  const nav = read('dsh-client-ui-workspace/src/client/navigation.ts')
  assert.match(nav, /super\(ctx, 'uiWorkspace'\)/)
  assert.match(nav, /^\s+openSession\(target: SessionTarget\): void$/m)
  assert.match(nav, /^\s+openWorkspace\(\s*workspaceId: WorkspaceId,/m)
})

test('the session list still has the fields the fallback order uses', { skip }, () => {
  const service = read('dsh-api-session-controller/src/client/sessions/service.ts')
  assert.match(service, /export interface SessionListState \{\s+\/\*\*[^*]*\*\/\s+ids: SessionId\[\]/)
  assert.match(service, /readonly retainedBy: /)
  const types = read('dsh-api-session-controller/src/types.ts')
  for (const field of [/readonly updatedAt: number/, /readonly blank: boolean/, /readonly origin\?: /]) assert.match(types, field)
})

// When this fails, upstream lets shortcuts use arrow keys on Linux: move the
// keys onto ctx.shortcuts so they show, and can be changed, in Settings.
test('the shortcuts service still reserves arrow keys', { skip }, () => {
  assert.match(read('dsh-client-shortcuts/src/configuration.ts'), /'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'\]\.includes\(code\)/)
})
