// A folder Workspace row surfaces a pending approval hidden inside it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, makeHome, mockProviderPatch, approveImports } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace, sendMessage } from '../support/app-ui.mjs'

const fixture = resolve(import.meta.dirname, '../support/mcp-fixture.mjs')
const have = binary => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron')))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined

test('app: a folded Workspace shows its hidden Session waiting for approval', { skip }, async (t) => {
  const llm = await startMockLlm({ rules: [
    { when: 'please ask for approval', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'approval needed' } } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: {
    'proj/README.md': 'hello\n',
    '.claude.json': JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] } } }),
  } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({
    setupDone: true,
    mcpImports: await approveImports(h, ['fixture']),
  }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  let app
  t.after(async () => { if (app !== undefined) await app.kill() })
  t.after(async () => { await llm.close() })
  t.after(() => { h.cleanup() })
  app = await launchApp({ env, command: appCommand })
  const page = await app.attach(url => url.startsWith('http://127.0.0.1'))
  const workspaceRow = title => `[...document.querySelectorAll('[data-row-key^="workspace:"]')].find(row => row.innerText.trim().startsWith(${JSON.stringify(title)}))`
  const workspaceSection = title => `(${workspaceRow(title)})?.closest('[style*="--dsh-workspace-indent"]')`
  const sessionRowWithApproval = `[...document.querySelectorAll('[data-row-key^="session:"]')].find(row => row.innerText.includes('Approval'))`

  await openWorkspace(page)
  await page.typeInto('[contenteditable=true]', 'please ask for approval')
  assert.ok(await page.evaluate(clickExpr('Send message')))
  await page.waitFor('!!document.querySelector("[data-approval-key]")', { what: 'the approval card' })
  await page.waitFor(`!!(${sessionRowWithApproval})`, { what: 'the expanded Session row to show Approval' })

  assert.ok(await page.evaluate(`(() => { const row = ${workspaceRow('proj')}; if (!row) return false; row.click(); return true })()`))
  await page.waitFor(`(() => {
    const row = ${workspaceRow('proj')}
    if (!row || row.getAttribute('aria-expanded') !== 'false') return false
    const badge = row.querySelector('[role="img"]')
    return badge?.getAttribute('aria-label') === 'Waiting for approval' && row.innerText.includes('Approval')
  })()`, { what: 'the folded Workspace row approval badge', timeoutMs: 5_000 })
  assert.equal(await page.evaluate(`${workspaceSection('proj')}?.querySelectorAll('[data-row-key^="session:"]').length ?? -1`), 0,
    'folding hides the Session row whose approval the header badge summarizes')

  assert.ok(await page.evaluate(`(() => { const row = ${workspaceRow('proj')}; row.click(); return true })()`))
  await page.waitFor(`(() => {
    const row = ${workspaceRow('proj')}
    return !!row && row.getAttribute('aria-expanded') === 'true' && row.querySelector('[role="img"]') === null
  })()`, { what: 'the expanded Workspace row without a duplicate badge', timeoutMs: 5_000 })
  await page.waitFor(`!!(${sessionRowWithApproval})`, { what: 'the expanded Session row to show Approval again' })
})

test('app: a folded parent Workspace summarizes a waiting Session in a nested Workspace', { skip }, async (t) => {
  const llm = await startMockLlm({ rules: [
    { when: 'please ask from the child workspace', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'child approval needed' } } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: {
    'proj/README.md': 'parent\n',
    'proj/child/README.md': 'child\n',
    '.claude.json': JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] } } }),
  } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({
    setupDone: true,
    mcpImports: await approveImports(h, ['fixture']),
  }))
  mkdirSync(join(h.home, 'bin'), { recursive: true })
  const chooser = join(h.home, 'chooser-path')
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  writeFileSync(join(h.home, 'bin/zenity'), `#!/bin/sh\ncat "${chooser}"\n`, { mode: 0o755 })
  writeFileSync(chooser, `${join(h.home, 'proj')}\n`)
  delete env.DISPLAY
  let app
  t.after(async () => { if (app !== undefined) await app.kill() })
  t.after(async () => { await llm.close() })
  t.after(() => { h.cleanup() })
  app = await launchApp({ env, command: appCommand })
  const page = await app.attach(url => url.startsWith('http://127.0.0.1'))
  const workspaceRow = title => `[...document.querySelectorAll('[data-row-key^="workspace:"]')].find(row => row.innerText.trim().startsWith(${JSON.stringify(title)}))`
  const badgeLabel = title => `(${workspaceRow(title)})?.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null`
  const workspaceSection = title => `(${workspaceRow(title)})?.closest('[style*="--dsh-workspace-indent"]')`
  const composer = `document.querySelector('[contenteditable=true]')`

  await openWorkspace(page)
  writeFileSync(chooser, `${join(h.home, 'proj/child')}\n`)
  await page.evaluate(`${composer}.focus()`)
  await page.press('o', { code: 'KeyO', keyCode: 79, modifiers: MODIFIERS.CTRL })
  await page.waitFor(`!document.body.innerText.includes('Choose workspace') && !!(${workspaceRow('child')})`, { what: 'the nested child Workspace' })
  // The row appears before the view switches; until then the composer is still the parent's.
  await page.waitFor(`!!(${workspaceSection('child')})?.querySelector('[data-row-key^="session:"]')`, { what: 'the blank Session in the child Workspace' })
  await sendMessage(page, 'please ask from the child workspace')
  await page.waitFor('!!document.querySelector("[data-approval-key]")', { what: 'the approval card' })
  assert.ok(await page.evaluate(clickExpr('View options')))
  assert.ok(await page.evaluate(clickExpr('Workspace Tree')))
  await page.waitFor(`!!(${workspaceRow('proj')}) && !!(${workspaceRow('child')})`, { what: 'the Workspace Tree rows' })

  // Fold only the child: its badge is on the child row, not on the expanded parent.
  assert.ok(await page.evaluate(`(() => { const row = ${workspaceRow('child')}; row.click(); return true })()`))
  await page.waitFor(`(${badgeLabel('child')}) === 'Waiting for approval'`, { what: 'the folded child Workspace badge', timeoutMs: 5_000 })
  assert.equal(await page.evaluate(badgeLabel('proj')), null, 'the expanded parent must not duplicate the child badge')

  // Fold the parent: the child row disappears and the parent summarizes it.
  assert.ok(await page.evaluate(`(() => { const row = ${workspaceRow('proj')}; row.click(); return true })()`))
  await page.waitFor(`(() => {
    const row = ${workspaceRow('proj')}
    return row?.getAttribute('aria-expanded') === 'false'
      && (${badgeLabel('proj')}) === 'Waiting for approval'
      && (${workspaceSection('proj')}?.querySelectorAll('[data-row-key^="workspace:"]').length ?? -1) === 1
  })()`, { what: 'the folded parent Workspace badge summarizing its nested child', timeoutMs: 5_000 })

  // Expanding the parent keeps the child's folded badge; expanding the child restores the Session row.
  assert.ok(await page.evaluate(`(() => { const row = ${workspaceRow('proj')}; row.click(); return true })()`))
  await page.waitFor(`(${badgeLabel('proj')}) === null && (${badgeLabel('child')}) === 'Waiting for approval'`, { what: 'the child badge without parent duplication', timeoutMs: 5_000 })
  assert.ok(await page.evaluate(`(() => { const row = ${workspaceRow('child')}; row.click(); return true })()`))
  await page.waitFor(`(${badgeLabel('child')}) === null && [...document.querySelectorAll('[data-row-key^="session:"]')].some(row => row.innerText.includes('Approval'))`, { what: 'the Session row under the expanded child', timeoutMs: 5_000 })
})
