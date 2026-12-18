// Real Session moves through the Electron UI, Host registry, and working directory.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const have = binary => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron')))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined

test('app: drag reorders a Session and moves it plus future tool access to another Workspace', { skip }, async () => {
  const llm = await startMockLlm({ rules: [
    { when: 'first activity', reply: { text: 'FIRST-ACTIVITY-DONE' } },
    { when: 'second activity', reply: { text: 'SECOND-ACTIVITY-DONE' } },
    { when: 'write moved marker', reply: { tool: 'bash', args: { description: 'write in moved Workspace', command: 'printf moved > moved.txt && printf MOVED-WRITTEN' } } },
    { when: 'MOVED-WRITTEN', reply: { text: 'MOVE-COMMAND-DONE' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files: {
    'proj/README.md': 'source workspace\n',
    'other/README.md': 'target workspace\n',
  } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const chooser = join(h.home, 'chooser-path')
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  writeFileSync(join(h.home, 'bin/zenity'), `#!/bin/sh\ncat "${chooser}"\n`)
  writeFileSync(chooser, `${join(h.home, 'proj')}\n`)
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  let page
  const visible = marker => `[...document.querySelectorAll('[data-conversation-content] [data-chat-flow]')].some(root => root.getClientRects().length > 0 && root.innerText.includes(${JSON.stringify(marker)}))`
  const section = title => `[...document.querySelectorAll('[data-row-key^="workspace:"]')].find(row => row.innerText.trim() === ${JSON.stringify(title)})?.closest('[style*="--dsh-workspace-indent"]')`
  const sessionRows = title => `JSON.stringify((() => { const section = ${section(title)}; return section ? [...section.querySelectorAll('[data-row-key^="session:"]')].map(row => row.getAttribute('data-row-key')) : [] })())`
  const send = async (text, marker) => {
    await page.typeInto('[contenteditable=true]', text)
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(visible(marker), { what: marker })
  }
  const drag = async (from, to, beforeRelease) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button: 'left', buttons: 1, clickCount: 1 })
    for (let step = 1; step <= 12; step++) {
      const x = from.x + (to.x - from.x) * step / 12
      const y = from.y + (to.y - from.y) * step / 12
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 })
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    await beforeRelease?.()
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', buttons: 0, clickCount: 1 })
  }
  const pointsFor = async (sourceKey, targetKey, top = false) => JSON.parse(await page.evaluate(`(() => {
    const source = document.querySelector('[data-row-key=' + CSS.escape(${JSON.stringify(sourceKey)}) + ']')
    const target = document.querySelector('[data-row-key=' + CSS.escape(${JSON.stringify(targetKey)}) + ']')
    if (!source || !target) return null
    source.scrollIntoView({ block: 'nearest' })
    target.scrollIntoView({ block: 'nearest' })
    const s = source.getBoundingClientRect()
    const t = target.getBoundingClientRect()
    return JSON.stringify({
      from: { x: s.left + 48, y: s.top + s.height / 2 },
      to: { x: t.left + 48, y: ${top ? 't.top + 4' : 't.top + t.height / 2'} },
    })
  })()`))

  try {
    page = await app.attach(url => url.startsWith('http://127.0.0.1'))
    await page.send('Runtime.enable')
    await openWorkspace(page)
    await send('first activity', 'FIRST-ACTIVITY-DONE')
    await page.evaluate(`document.querySelector('[contenteditable=true]').focus()`)
    await page.press('n', { code: 'KeyN', keyCode: 78, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${visible('FIRST-ACTIVITY-DONE')}`, { what: 'a second blank Session in proj' })
    await send('second activity', 'SECOND-ACTIVITY-DONE')

    writeFileSync(chooser, `${join(h.home, 'other')}\n`)
    await page.evaluate(`document.querySelector('[contenteditable=true]').focus()`)
    await page.press('o', { code: 'KeyO', keyCode: 79, modifiers: MODIFIERS.CTRL })
    await page.waitFor(`!${visible('SECOND-ACTIVITY-DONE')}`, { what: 'a blank Session in other' })
    await page.waitFor(`JSON.parse(${sessionRows('proj')}).length === 2`, { what: 'two Sessions in proj' })
    const initial = JSON.parse(await page.evaluate(sessionRows('proj')))
    const older = initial[1]
    const newer = initial[0]

    // New Sessions already lead: move the older Session before the newer one for a real reorder.
    const reorder = await pointsFor(older, newer, true)
    await drag(reorder.from, reorder.to)
    await page.waitFor(`${sessionRows('proj')} === ${JSON.stringify(JSON.stringify([older, newer]))}`, { what: 'same-Workspace Session reorder' })

    const target = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('[data-row-key^="workspace:"]')].find(row => row.innerText.trim() === 'other')
      return row?.getAttribute('data-row-key')
    })()`)
    await page.evaluate(`(() => {
      window.__sessionDropEvents = []
      document.addEventListener('drop', event => {
        window.__sessionDropEvents.push({
          target: event.target?.closest('[data-row-key]')?.getAttribute('data-row-key') ?? event.target?.tagName,
          effect: event.dataTransfer?.dropEffect,
          types: [...(event.dataTransfer?.types ?? [])],
        })
      }, true)
    })()`)
    const move = await pointsFor(older, target)
    await drag(move.from, move.to, async () => {
      await page.waitFor(`!!document.querySelector('[class*="sessionMoveTarget"]')`, { what: 'the Workspace drop highlight', timeoutMs: 5_000 })
    })
    await page.waitFor(`!${sessionRows('proj')}.includes(${JSON.stringify(older)}) && ${sessionRows('other')}.includes(${JSON.stringify(older)})`, {
      what: 'the Session moved to the other Workspace', timeoutMs: 15_000,
    })

    await page.send('Page.reload', { ignoreCache: true })
    await page.waitFor(`!!document.querySelector('[contenteditable=true]')`, { what: 'the composer after reload' })
    await page.waitFor(`!${sessionRows('proj')}.includes(${JSON.stringify(older)}) && ${sessionRows('other')}.includes(${JSON.stringify(older)})`, {
      what: 'durable moved membership after reload', timeoutMs: 15_000,
    })
    assert.ok(await page.evaluate(`(() => {
      const row = document.querySelector('[data-row-key=' + CSS.escape(${JSON.stringify(older)}) + ']')
      if (!row) return false
      row.click()
      return true
    })()`))
    await page.waitFor(visible('FIRST-ACTIVITY-DONE'), { what: 'the moved conversation' })
    await send('write moved marker', 'MOVE-COMMAND-DONE')
    assert.ok(existsSync(join(h.home, 'other/moved.txt')), 'the command wrote in the target Workspace')
    assert.ok(!existsSync(join(h.home, 'proj/moved.txt')), 'the command did not write in the original Workspace')
  } catch (error) {
    const body = page === undefined ? 'no page' : await page.evaluate('document.body.innerText')
    const drops = page === undefined ? [] : await page.evaluate('window.__sessionDropEvents ?? []')
    const consoleEvents = page.events.filter(event => event.method === 'Runtime.exceptionThrown'
      || event.params?.type === 'error').map(event => ({
      method: event.method,
      args: event.params?.args?.map(arg => arg.value ?? arg.description),
      exception: event.params?.exceptionDetails?.exception?.description,
    }))
    const hostPath = join(h.home, '.local/state/dsh-linux/dsh.log')
    const host = existsSync(hostPath) ? readFileSync(hostPath, 'utf8').slice(-5000) : 'no host log'
    const output = app.output().slice(-8000)
    throw new Error(`${error.message}\nUI:\n${body.slice(-2000)}\nDROPS:\n${JSON.stringify(drops)}\nCONSOLE:\n${JSON.stringify(consoleEvents).slice(0, 4000)}\nHOST:\n${host}\nOUTPUT:\n${output}`, { cause: error })
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
})
