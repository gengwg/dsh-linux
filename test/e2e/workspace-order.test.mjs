// End-to-end Workspace recency ordering through the real Electron app and web UI.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const have = (binary) => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron')))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined
const workspaceTitles = `[...document.querySelectorAll('[data-row-key^="workspace:"]')].map(row => row.innerText.trim())`

test('app: Last updated promotes Workspaces, tree keeps nesting, and drag selects durable Manual order', { skip }, async () => {
  const llm = await startMockLlm({ rules: [
    { when: 'project initial activity', reply: { text: 'PROJECT-INITIAL-DONE' } },
    { when: 'child A initial activity', reply: { text: 'CHILD-A-INITIAL-DONE' } },
    { when: 'child B initial activity', reply: { text: 'CHILD-B-INITIAL-DONE' } },
    { when: 'other initial activity', reply: { text: 'OTHER-INITIAL-DONE' } },
    { when: 'project latest activity', reply: { text: 'PROJECT-LATEST-DONE' } },
    { when: 'other later activity', reply: { text: 'OTHER-LATER-DONE' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: {
    'proj/README.md': 'root workspace\n',
    'proj/childA/README.md': 'first child workspace\n',
    'proj/childB/README.md': 'second child workspace\n',
    'other/README.md': 'other root workspace\n',
  } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const chooser = join(h.home, 'chooser-path')
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  writeFileSync(join(h.home, 'bin/zenity'), `#!/bin/sh\ncat "${chooser}"\n`)
  writeFileSync(chooser, `${join(h.home, 'proj')}\n`)
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  const composer = `document.querySelector('[contenteditable=true]')`
  let page

  const visible = (marker) => `[...document.querySelectorAll('[data-conversation-content] [data-chat-flow]')].some((root) => root.getClientRects().length > 0 && root.innerText.includes(${JSON.stringify(marker)}))`
  const send = async (text, marker) => {
    await page.typeInto('[contenteditable=true]', text)
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(visible(marker), { what: marker })
  }
  const expectOrder = async (expected) => {
    try {
      await page.waitFor(`JSON.stringify(${workspaceTitles}) === ${JSON.stringify(JSON.stringify(expected))}`, {
        what: `Workspace order ${expected.join(', ')}`,
        timeoutMs: 10_000,
      })
    } catch (error) {
      const actual = await page.evaluate(`JSON.stringify(${workspaceTitles})`)
      const view = await page.evaluate(`localStorage.getItem('dsh.workspace.view.v5')`)
      throw new Error(`${error.message}; actual=${actual}; view=${view}`)
    }
  }
  const rows = async () => JSON.parse(await page.evaluate(`JSON.stringify([...document.querySelectorAll('[data-row-key^="workspace:"]')].map(row => ({
    title: row.innerText.trim(),
    indent: row.closest('[style*="--dsh-workspace-indent"]')?.style.getPropertyValue('--dsh-workspace-indent') ?? '',
  })))`))
  const openSessionIn = async (title, previousMarker) => {
    const expanded = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('[data-row-key^="workspace:"]')].find(row => row.innerText.trim() === ${JSON.stringify(title)})
      if (!row) return false
      if (row.getAttribute('aria-expanded') === 'false') row.click()
      return true
    })()`)
    assert.ok(expanded, `Workspace ${title} must have a row`)
    const sessionSelector = `(() => {
      const row = [...document.querySelectorAll('[data-row-key^="workspace:"]')].find(row => row.innerText.trim() === ${JSON.stringify(title)})
      const section = row?.closest('[style*="--dsh-workspace-indent"]')
      const session = section?.querySelector('[data-row-key^="session:"]')
      if (!session) return false
      session.click()
      return true
    })()`
    await page.waitFor(sessionSelector, { what: `open a Session in ${title}` })
    await page.waitFor(visible(previousMarker), { what: `${title} conversation` })
  }
  const addWorkspace = async (path, previousMarker) => {
    writeFileSync(chooser, `${path}\n`)
    await page.evaluate(`${composer}.focus()`)
    await page.press('o', { code: 'KeyO', keyCode: 79, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${visible(previousMarker)}`, { what: `a blank Session in ${path}` })
  }

  try {
    page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await send('project initial activity', 'PROJECT-INITIAL-DONE')

    await addWorkspace(join(h.home, 'proj/childA'), 'PROJECT-INITIAL-DONE')
    await send('child A initial activity', 'CHILD-A-INITIAL-DONE')
    await addWorkspace(join(h.home, 'proj/childB'), 'CHILD-A-INITIAL-DONE')
    await send('child B initial activity', 'CHILD-B-INITIAL-DONE')
    await addWorkspace(join(h.home, 'other'), 'CHILD-B-INITIAL-DONE')
    await send('other initial activity', 'OTHER-INITIAL-DONE')
    await expectOrder(['other', 'childB', 'childA', 'proj'])

    // A blank Session is not a prompt and must not move its Workspace.
    await openSessionIn('childA', 'CHILD-A-INITIAL-DONE')
    await page.evaluate(`${composer}.focus()`)
    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${visible('CHILD-A-INITIAL-DONE')}`, { what: 'a blank childA Session' })
    await expectOrder(['other', 'childB', 'childA', 'proj'])

    // A prompt in the oldest Workspace must promote it ahead of every newer-created Workspace.
    await openSessionIn('proj', 'PROJECT-INITIAL-DONE')
    await send('project latest activity', 'PROJECT-LATEST-DONE')
    await expectOrder(['proj', 'other', 'childB', 'childA'])

    assert.ok(await page.evaluate(clickExpr('View options')))
    assert.ok(await page.evaluate(clickExpr('Workspace Tree')))
    await expectOrder(['proj', 'childB', 'childA', 'other'])
    const treeRows = await rows()
    assert.deepEqual(treeRows.map(row => [row.title, row.indent]), [
      ['proj', '0px'], ['childB', '12px'], ['childA', '12px'], ['other', '0px'],
    ])

    // Drag childA before childB. This differs from both the previous Host order and recency order.
    const points = await page.evaluate(`(() => {
      const find = title => [...document.querySelectorAll('[data-row-key^="workspace:"]')].find(row => row.innerText.trim() === title)
      const target = find('childB')
      const source = find('childA')
      target.scrollIntoView({ block: 'nearest' })
      source.scrollIntoView({ block: 'nearest' })
      const t = target.getBoundingClientRect()
      const s = source.getBoundingClientRect()
      return { from: { x: s.left + 48, y: s.top + s.height / 2 }, to: { x: t.left + 48, y: t.top + 4 } }
    })()`)
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...points.from, button: 'left', buttons: 1, clickCount: 1 })
    for (let step = 1; step <= 12; step++) {
      const x = points.from.x + (points.to.x - points.from.x) * step / 12
      const y = points.from.y + (points.to.y - points.from.y) * step / 12
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 })
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...points.to, button: 'left', buttons: 0, clickCount: 1 })
    await expectOrder(['proj', 'childA', 'childB', 'other'])

    // Reload to prove both the Host order and the shared Manual preference persisted.
    await page.send('Page.reload', { ignoreCache: true })
    await page.waitFor(`!!${composer}`, { what: 'the composer after reload' })
    await expectOrder(['proj', 'childA', 'childB', 'other'])
    const orderMode = await page.evaluate(`JSON.parse(localStorage.getItem('dsh.workspace.view.v5')).orderBy`)
    assert.equal(orderMode, 'manual')

    // Later activity must not undo the explicit Manual arrangement.
    await openSessionIn('other', 'OTHER-INITIAL-DONE')
    await send('other later activity', 'OTHER-LATER-DONE')
    await expectOrder(['proj', 'childA', 'childB', 'other'])
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})
