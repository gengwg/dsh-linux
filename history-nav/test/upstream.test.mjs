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
if (!root && process.env.CI) throw new Error('DSH_NODE_MODULES must be set in CI')
const skip = root ? false : 'set DSH_NODE_MODULES to an installed DSH node_modules'
const read = rel => readFileSync(join(root, '@deepseek-ai', rel), 'utf8')

test('uiWorkspace opens sessions and clears a global panel', { skip }, () => {
  const nav = read('dsh-client-ui-workspace/src/client/navigation.ts')
  assert.match(nav, /^\s+openSession\(target: SessionTarget\): void$/m)
  assert.match(nav, /this\.ctx\.layout\.selectPanel\(null\)/)
})

test('layout exposes kept global-panel state and selection', { skip }, () => {
  const service = read('dsh-client-ui-layout/src/client/service.ts')
  assert.match(service, /readonly panelInfo: HostObservable<PanelInfo>/)
  assert.match(service, /selectPanel\(panelId: MainPanelId \| null\): void/)
})

test('the session list still reports the main view rank and notifies subscribers', { skip }, () => {
  const contract = read('dsh-api-session-controller/src/client/contract/sessions.ts')
  assert.match(contract, /readonly list: ObservableSnapshot<SessionListState>/)
  const service = read('dsh-api-session-controller/src/client/sessions/service.ts')
  assert.match(service, /readonly retainedBy: SessionRetainInfo\['retainedBy'\]/)
})

test('slots still list keyed main panels', { skip }, () => {
  const client = read('dsh-client-ui-slots/src/client/index.ts')
  assert.match(client, /entries\(key: string\): readonly StoredEntry\[\]/)
})

// When this fails, upstream lets shortcuts use arrows and Backspace on Linux:
// add editable Back and Forward commands through ctx.shortcuts, show them in
// Settings, and handle the remaining keys with their bindings.
test('the shortcuts service still reserves arrows and Backspace', { skip }, () => {
  assert.match(read('dsh-client-shortcuts/src/configuration.ts'),
    /'Escape', 'Tab', 'Space', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'\]\.includes\(code\)/)
})
