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
const read = rel => {
  const file = join(root, '@deepseek-ai', rel)
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`upstream source not found at ${file}; check DSH_NODE_MODULES`, { cause: error })
  }
}

test('DSH_NODE_MODULES is set for upstream contract checks', () => {
  assert.ok(root, 'DSH_NODE_MODULES must be set for history-nav contract tests')
})

test('uiWorkspace opens sessions and clears a global panel', { skip }, () => {
  const nav = read('dsh-client-ui-workspace/src/client/navigation.ts')
  assert.match(nav, /openSession\s*\(\s*target\s*:\s*SessionTarget\s*\)\s*:\s*void/)
  assert.match(nav, /this\.ctx\.layout\.selectPanel\s*\(\s*null\s*\)/)
})

test('layout exposes kept global-panel state and selection', { skip }, () => {
  const service = read('dsh-client-ui-layout/src/client/service.ts')
  assert.match(service, /readonly\s+panelInfo\s*:\s*HostObservable\s*<\s*PanelInfo\s*>/)
  assert.match(service, /selectPanel\s*\(\s*panelId\s*:\s*MainPanelId\s*\|\s*null\s*\)\s*:\s*void/)
})

test('the session list still reports the main view rank and notifies subscribers', { skip }, () => {
  const contract = read('dsh-api-session-controller/src/client/contract/sessions.ts')
  assert.match(contract, /readonly\s+list\s*:\s*ObservableSnapshot\s*<\s*SessionListState\s*>/)
  const service = read('dsh-api-session-controller/src/client/sessions/service.ts')
  assert.match(service, /readonly\s+retainedBy\s*:\s*SessionRetainInfo\s*\[\s*['"]retainedBy['"]\s*\]/)
})

test('slots still list keyed main panels', { skip }, () => {
  const client = read('dsh-client-ui-slots/src/client/index.ts')
  assert.match(client, /entries\s*\(\s*key\s*:\s*string\s*\)\s*:\s*readonly\s+StoredEntry\s*\[\s*\]\s*\{/)
})

// When this fails, upstream lets shortcuts use arrows and Backspace on Linux:
// add editable Back and Forward commands through ctx.shortcuts, show them in
// Settings, and handle the remaining keys with their bindings.
test('the shortcuts service still reserves arrows and Backspace', { skip }, () => {
  const config = read('dsh-client-shortcuts/src/configuration.ts')
  const reserved = config.match(/if\s*\(\s*\[([^\]]*)\]\s*\.includes\(\s*code\s*\)/)?.[1] ?? ''
  assert.ok(reserved, 'shortcut reserved-key `if ([...].includes(code))` shape changed; review history-nav/test/upstream.test.mjs')
  assert.match(reserved, /['"]Backspace['"]/)
  assert.match(reserved, /['"]ArrowLeft['"]/)
  assert.match(reserved, /['"]ArrowRight['"]/)
})

test('the E2E data attributes are still rendered by upstream', { skip }, () => {
  assert.match(read('dsh-client-ui-conversation/src/client/input/editor/ComposerContentEditable.tsx'), /\bdata-composer-input\b/)
  assert.match(read('dsh-client-ui-conversation/src/client/skeleton/ConversationContent.tsx'), /\bdata-conversation-content\b/)
  assert.match(read('dsh-client-ui-chat/src/client/chat/ChatView.tsx'), /\bdata-chat-flow\b/)
  assert.match(read('dsh-client-ui-layout/src/client/AppFrame.tsx'), /\bdata-global-panel\b/)
  assert.match(read('dsh-client-ui-settings-general/src/client/SettingsRoot.tsx'), /\bdata-shortcut-modal="settings"/)
})
