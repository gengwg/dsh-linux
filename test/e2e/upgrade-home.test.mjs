// A home last used with dsh 0.3 opens on 0.4: its workspace store is version 2
// and its saved modes still list the workflow tools dsh 0.4.0 deleted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, appCommand, makeHome, mockProviderPatch, skip } from '../support/dsh-env.mjs'
import { conversationShows, sendMessage } from '../support/app-ui.mjs'

const SAVED_BUILD_MODE = `
- id: preset-standard
  name: "@deepseek-ai/dsh-agent-preset"
  config:
    id: standard
    name: Build
    order: 1
    plugins:
      - id: persona
        name: "@deepseek-ai/dsh-persona"
        config:
          prefix: SAVED-MODE-CANARY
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
              toolName: subagent
          - id: workflow-ptc
            name: "@deepseek-ai/dsh-workflow-ptc"
            config:
              provider: spawn
          - id: tool-workflow
            name: "@deepseek-ai/dsh-tool-workflow"
`

const WORKSPACE_ID = '04002aa9-85e9-44e9-9950-8537f42b88ab'
const storeV2 = (path) => JSON.stringify({
  unit: { name: 'workspace', version: 2 },
  global: { initialized: true, workspaceIds: [WORKSPACE_ID], archivedSessionIds: [], pinnedSessionIds: [] },
  // movedSessionIds and movedAtPaths come from this app's earlier Session move patch.
  tables: { workspaces: { [WORKSPACE_ID]: {
    path, title: 'my old project', sessionIds: [], movedSessionIds: [], movedAtPaths: {},
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  } } },
})

test('app: a dsh 0.3 home keeps its workspaces and saved modes', { skip }, async (t) => {
  const llm = await startMockLlm({ rules: [{ when: 'hello again', reply: { text: 'UPGRADED-HOME-CANARY' } }] })
  const h = makeHome({ bundles: BUNDLES, patch: `${mockProviderPatch(llm.url)}${SAVED_BUILD_MODE}`, files: { 'proj/README.md': 'hello\n' } })
  h.markSetupDone()
  const store = join(h.dshHome, 'storages/workspace.json')
  const original = storeV2(join(h.home, 'proj'))
  mkdirSync(join(store, '..'), { recursive: true })
  writeFileSync(store, original)
  const env = h.env({ DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' })
  delete env.DISPLAY
  let app
  t.after(async () => {
    if (app !== undefined) await app.kill()
    await llm.close()
    h.cleanup()
  })
  app = await launchApp({ env, command: appCommand })
  const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
  const row = `[...document.querySelectorAll('[data-row-key^="workspace:"]')].find((r) => r.innerText.includes('my old project'))`
  await page.waitFor(`!!(${row})`, { what: 'the workspace saved by dsh 0.3', timeoutMs: 60_000 })
  await page.evaluate(`(() => { const r = ${row}; if (r.getAttribute('aria-expanded') === 'false') r.click() })()`)
  await page.waitFor(`!!document.querySelector('[contenteditable=true]')`, { what: 'an editable composer' })
  await sendMessage(page, 'hello again')
  await page.waitFor(conversationShows('UPGRADED-HOME-CANARY'), { what: 'a reply in the saved Build mode', timeoutMs: 60_000 })

  assert.equal(JSON.parse(readFileSync(store, 'utf8')).unit.version, 3)
  assert.equal(readFileSync(`${store}.pre-0.4.0.bak`, 'utf8'), original, 'a downgrade needs the version 2 store')
  const patch = readFileSync(join(h.dir, 'cordis.patch.yml'), 'utf8')
  assert.ok(patch.includes('SAVED-MODE-CANARY') && !patch.includes('workflow'))
  assert.ok(existsSync(join(h.dir, 'cordis.patch.yml.pre-0.4.0.bak')))
})
