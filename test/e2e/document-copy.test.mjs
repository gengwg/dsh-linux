// Rendered Markdown copy through the real Electron UI and system clipboard.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const have = (binary) => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron'))) && (!process.env.DSH_LINUX_APP || have('xclip'))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined
const MARKDOWN_PREVIEW = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown'

test('app: rendered Markdown copies exact source without changing other viewers', { skip }, async () => {
  const source = '# Summary\r\n\r\n- **bold** and `code`\r\n- [link](https://example.com)\r\n'
  const large = `${Array.from({ length: 6000 }, (_, index) => `Line ${index + 1} with **Markdown**`).join('\n')}\n`
  let h
  let llm
  let app
  try {
    h = makeHome({ bundles: BUNDLES, files: {
      'proj/README.md': source,
      'proj/LARGE.md': large,
    } })
    llm = await startMockLlm({ log: join(h.home, 'llm.jsonl'), rules: [
      { when: 'show the markdown file', reply: { text: `[README.md](${join(h.home, 'proj/README.md')})` } },
      { when: 'show the large file', reply: { text: `[LARGE.md](${join(h.home, 'proj/LARGE.md')})` } },
    ] })
    writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch(llm.url)}\n`)
    mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
    const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
    delete env.DISPLAY
    app = await launchApp({ env, command: appCommand, inspect: !appCommand, persistentDisplay: !!appCommand })
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    const inspector = appCommand ? undefined : await app.attachInspector()
    const readClipboard = async () => appCommand
      ? execFileSync('xclip', ['-selection', 'clipboard', '-o'], { env: { ...process.env, DISPLAY: app.display }, encoding: 'utf8' })
      : inspector.evaluate(`require('electron').clipboard.readText()`)
    await page.send('Runtime.enable')
    await page.send('Page.reload')
    await openWorkspace(page)
    await page.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
    const readLink = `document.querySelector('button[title="${join(h.home, 'proj/README.md')}"]')`
    const largeLink = `document.querySelector('button[title="${join(h.home, 'proj/LARGE.md')}"]')`

    await page.typeInto('[contenteditable=true]', 'show the markdown file')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(`!!${readLink}`, { what: 'the README file link' })
    assert.ok(await page.evaluate(`(() => { const link = ${readLink}; if (!link) return false; link.click(); return true })()`))
    await page.waitFor(`!!document.querySelector('[data-document-preview="${MARKDOWN_PREVIEW}"]')`, { what: 'the rendered Markdown preview' })
    try {
      await page.waitFor(`!!document.querySelector('button[aria-label="Copy Markdown source"]')`, { what: 'the Markdown source copy action', timeoutMs: 15_000 })
    } catch (error) {
      const slot = await page.evaluate(`document.querySelector('[data-slot="sidebar.right.tab.document.action"]')?.outerHTML ?? 'missing slot'`)
      const logPath = join(h.home, '.local/state/dsh-linux/dsh.log')
      const log = existsSync(logPath) ? readFileSync(logPath, 'utf8').slice(-3000) : 'no log'
      const clientErrors = page.events.filter((event) => ['Runtime.consoleAPICalled', 'Runtime.exceptionThrown'].includes(event.method)).slice(-20)
      throw new Error(`${error.message}\nslot: ${slot}\nclient errors: ${JSON.stringify(clientErrors)}\napp: ${app.output().slice(-3000)}\nlog: ${log}`)
    }
    assert.ok(await page.evaluate(`(() => { const button = document.querySelector('button[aria-label="Copy Markdown source"]'); if (!button) return false; button.click(); return true })()`))
    try {
      await page.waitFor(`!!document.querySelector('button[aria-label="Markdown source copied"]')`, { what: 'copy success feedback', timeoutMs: 10_000 })
    } catch (error) {
      const slot = await page.evaluate(`document.querySelector('[data-slot="sidebar.right.tab.document.action"]')?.outerHTML ?? 'missing slot'`)
      const clientErrors = page.events.filter((event) => ['Runtime.consoleAPICalled', 'Runtime.exceptionThrown'].includes(event.method)).slice(-20)
      const clipboard = await readClipboard()
      throw new Error(`${error.message}\nslot: ${slot}\nclient errors: ${JSON.stringify(clientErrors)}\nclipboard: ${JSON.stringify(clipboard)}`)
    }
    assert.equal(await readClipboard(), source)

    await page.waitFor(`!!document.querySelector('button[aria-label="Copy Markdown source"]')`, { what: 'copy feedback to reset' })
    const normalColor = await page.evaluate(`getComputedStyle(document.querySelector('button[aria-label="Copy Markdown source"]')).color`)
    await page.evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async () => { throw new Error('denied') } }); document.execCommand = () => false`)
    assert.ok(await page.evaluate(`(() => { const button = document.querySelector('button[aria-label="Copy Markdown source"]'); if (!button) return false; button.click(); return true })()`))
    await page.waitFor(`!!document.querySelector('button[aria-label="Copy failed"]')`, { what: 'the failed copy to settle' })
    assert.ok(await page.evaluate(`[...document.querySelectorAll('[role=status]')].some((element) => element.innerText === 'Copy failed')`), 'failure is announced')
    const failureColor = await page.evaluate(`getComputedStyle(document.querySelector('button[aria-label="Copy failed"]')).color`)
    const expectedErrorColor = await page.evaluate(`(() => { const reference = document.createElement('span'); reference.style.color = 'var(--dsw-alias-state-error-primary)'; document.body.append(reference); const color = getComputedStyle(reference).color; reference.remove(); return color })()`)
    assert.equal(failureColor, expectedErrorColor, 'failure uses the theme error color')
    assert.notEqual(failureColor, normalColor, 'failure has a visible computed-color change')

    const chooseViewer = async (label) => {
      assert.ok(await page.evaluate(`(() => { const menu = document.querySelector('[data-document-viewer-menu]'); if (!menu) return false; menu.click(); return true })()`))
      const choice = `(() => { const item = [...document.querySelectorAll('[role=menuitem],[role=option]')].find((element) => element.innerText.trim() === ${JSON.stringify(label)}); if (!item) return false; item.click(); return true })()`
      const present = `[...document.querySelectorAll('[role=menuitem],[role=option]')].some((element) => element.innerText.trim() === ${JSON.stringify(label)})`
      await page.waitFor(present, { what: `the ${label} viewer choice` })
      assert.ok(await page.evaluate(choice))
    }
    await chooseViewer('Plain text')
    await page.waitFor(`document.querySelector('[data-document-preview]')?.getAttribute('data-document-preview') === '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/text'`, { what: 'the Plain text viewer' })
    assert.equal(await page.evaluate(`!!document.querySelector('button[aria-label="Copy Markdown source"]')`), false)
    await chooseViewer('Code')
    await page.waitFor(`!!document.querySelector('[data-code-viewer]')`, { what: 'the Code viewer' })
    assert.ok(await page.evaluate(`[...document.querySelectorAll('button')].some((button) => button.getAttribute('aria-label') === 'Copy')`))
    assert.equal(await page.evaluate(`!!document.querySelector('button[aria-label="Copy Markdown source"]')`), false)

    const sendReady = `[...document.querySelectorAll('button')].some((button) => !button.disabled && (button.getAttribute('aria-label') || button.innerText).includes('Send message'))`
    await page.typeInto('[contenteditable=true]', 'show the large file')
    await page.waitFor(sendReady, { what: 'the idle Send message action before the second send' })
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(`!!${largeLink}`, { what: 'the large file link' })
    assert.ok(await page.evaluate(`(() => { const link = ${largeLink}; if (!link) return false; link.click(); return true })()`))
    await page.waitFor(`!!document.querySelector('button[aria-label="Copy available after the full file loads"][disabled]')`, { what: 'disabled copy for a partial file' })
    assert.equal(await readClipboard(), source)
  } finally {
    if (app) await app.kill()
    if (llm) await llm.close()
    if (h) h.cleanup()
  }
})
