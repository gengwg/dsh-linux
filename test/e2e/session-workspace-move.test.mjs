// Real Session moves through the Electron UI, Host registry, and working directory.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { clickExpr, openWorkspace } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const have = binary => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron')))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined

test('app: drag reorders a Session and moves it plus future tool access to another Workspace', { skip }, async (t) => {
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
  mkdirSync(join(h.home, 'bin'), { recursive: true })
  const env = { ...h.env(), PATH: `${join(h.home, 'bin')}:${process.env.PATH}`, DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  writeFileSync(join(h.home, 'bin/zenity'), `#!/bin/sh\ncat "${chooser}"\n`)
  chmodSync(join(h.home, 'bin/zenity'), 0o755)
  writeFileSync(chooser, `${join(h.home, 'proj')}\n`)
  // launchApp selects its own Xvfb display when the ambient display is absent.
  delete env.DISPLAY
  let app
  t.after(async () => { if (app !== undefined) await app.kill() })
  t.after(async () => { await llm.close() })
  t.after(() => { h.cleanup() })
  app = await launchApp({ env, command: appCommand })
  let page
  const visible = marker => `[...document.querySelectorAll('[data-conversation-content] [data-chat-flow]')].some(root => root.getClientRects().length > 0 && root.innerText.includes(${JSON.stringify(marker)}))`
  // A Workspace row's text may carry a trailing badge; match the title alone or
  // as a prefix, and fail loudly when none or several rows match.
  const workspaceRow = title => `(() => {
    const rows = [...document.querySelectorAll('[data-row-key^="workspace:"]')].filter(row => {
      const text = row.innerText.trim()
      return text === ${JSON.stringify(title)} || text.startsWith(${JSON.stringify(title)} + ' ')
    })
    if (rows.length === 0) throw new Error('no Workspace row matches ' + ${JSON.stringify(title)})
    if (rows.length > 1) throw new Error('Workspace row ' + ${JSON.stringify(title)} + ' is ambiguous')
    return rows[0]
  })()`
  const section = title => `(${workspaceRow(title)}).closest('[style*="--dsh-workspace-indent"]')`
  const workspaceRowExists = title => `[...document.querySelectorAll('[data-row-key^="workspace:"]')].some(row => {
    const text = row.innerText.trim()
    return text === ${JSON.stringify(title)} || text.startsWith(${JSON.stringify(title)} + ' ')
  })`
  const sessionRows = title => `JSON.stringify((() => { const section = ${section(title)}; return section ? [...section.querySelectorAll('[data-row-key^="session:"]')].map(row => row.getAttribute('data-row-key')) : [] })())`
  const send = async (text, marker) => {
    await page.typeInto('[data-composer-input=true]', text)
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor(visible(marker), { what: marker })
  }
  const drag = async (from, to, beforeRelease) => {
    let pressed = false
    try {
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button: 'left', buttons: 1, clickCount: 1 })
      pressed = true
      for (let step = 1; step <= 12; step++) {
        const x = from.x + (to.x - from.x) * step / 12
        const y = from.y + (to.y - from.y) * step / 12
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 })
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      await beforeRelease?.()
    } catch (error) {
      // A failed pre-release check must not complete the drag: release at the
      // origin so the failing run cannot mutate Session membership.
      if (pressed) await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...from, button: 'left', buttons: 0, clickCount: 1 }).catch(() => {})
      throw error
    }
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', buttons: 0, clickCount: 1 })
  }
  const pointsFor = async (sourceKey, targetKey) => JSON.parse(await page.evaluate(`(() => {
    const source = document.querySelector('[data-row-key=' + CSS.escape(${JSON.stringify(sourceKey)}) + ']')
    const target = document.querySelector('[data-row-key=' + CSS.escape(${JSON.stringify(targetKey)}) + ']')
    if (!source || !target) return null
    source.scrollIntoView({ block: 'nearest' })
    target.scrollIntoView({ block: 'nearest' })
    const s = source.getBoundingClientRect()
    const t = target.getBoundingClientRect()
    return JSON.stringify({
      from: { x: s.left + s.width / 2, y: s.top + s.height / 2 },
      to: { x: t.left + t.width / 2, y: t.top + t.height / 2 },
    })
  })()`))

  try {
    page = await app.attach(url => url.startsWith('http://127.0.0.1'))
    await page.send('Runtime.enable')
    await openWorkspace(page)
    await page.evaluate(`(() => { const row = ${workspaceRow('proj')}; if (row.getAttribute('aria-expanded') === 'false') row.click() })()`)
    await send('first activity', 'FIRST-ACTIVITY-DONE')
    const firstSessionId = JSON.parse(await page.evaluate(sessionRows('proj')))[0]
    assert.ok(firstSessionId, 'proj must have a Session before the drag')
    assert.ok(await page.evaluate(clickExpr('New Session')))
    await page.evaluate(`[...document.querySelectorAll('[data-row-key^="session:"]')].at(-1).click()`)
    await send('second activity', 'SECOND-ACTIVITY-DONE')

    const beforeRestart = await page.evaluate(`[...document.querySelectorAll('[data-row-key^="session:"]')].map(row => row.getAttribute('data-row-key'))`)
    await app.kill()
    app = await launchApp({ env, command: appCommand })
    page = await app.attach(url => url.startsWith('http://127.0.0.1'))
    await page.send('Runtime.enable')
    await page.waitFor('!!document.body', { what: 'the restarted page body' })
    await page.waitFor(`(() => { const keys = [...document.querySelectorAll('[data-row-key^="session:"]')].map(row => row.getAttribute('data-row-key')); return ${JSON.stringify(beforeRestart)}.every(id => keys.includes(id)) })()`, { what: 'all restored Session rows' })
    const afterRestart = await page.evaluate(`[...document.querySelectorAll('[data-row-key^="session:"]')].map(row => row.getAttribute('data-row-key'))`)
    for (const id of beforeRestart) assert.ok(afterRestart.includes(id), `Session ${id} must remain after restart`)
    await page.waitFor(`JSON.parse(${sessionRows('proj')}).length === 2`, { what: 'two Sessions in proj after restart' })

    writeFileSync(chooser, `${join(h.home, 'other')}\n`)
    assert.ok(await page.evaluate(clickExpr('Add workspace')))
    await page.waitFor(workspaceRowExists('other'), { what: 'the other Workspace row' })
    await page.waitFor(`!${visible('SECOND-ACTIVITY-DONE')}`, { what: 'a blank Session in other' })
    const older = firstSessionId

    const target = await page.evaluate(`${workspaceRow('other')}.getAttribute('data-row-key')`)
    await page.evaluate(`(() => {
      window.__sessionDropEvents = []
      window.__sessionDropHandler = event => {
        window.__sessionDropEvents.push({
          target: event.target?.closest('[data-row-key]')?.getAttribute('data-row-key') ?? event.target?.tagName,
          effect: event.dataTransfer?.dropEffect,
          types: [...(event.dataTransfer?.types ?? [])],
        })
      }
      document.addEventListener('drop', window.__sessionDropHandler, true)
    })()`)
    try {
      assert.ok(target, 'the other Workspace row must have a data-row-key')
      const move = await pointsFor(older, target)
      assert.ok(move, 'the moved Session row and the target Workspace row must both be present')
      await drag(move.from, move.to, async () => {
        await page.waitFor(`!!document.querySelector('[data-session-move-target="true"]')`, { what: 'the Workspace drop highlight', timeoutMs: 5_000 })
      })
      await page.waitFor(`!${sessionRows('proj')}.includes(${JSON.stringify(older)}) && ${sessionRows('other')}.includes(${JSON.stringify(older)})`, {
        what: 'the Session moved to the other Workspace', timeoutMs: 15_000,
      })
    } finally {
      await page.evaluate(`document.removeEventListener('drop', window.__sessionDropHandler, true)`).catch(() => {})
    }

    await page.send('Page.reload', { ignoreCache: true })
    await page.waitFor(`!!document.querySelector('[data-composer-input=true]')`, { what: 'the composer after reload' })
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
    assert.equal(readFileSync(join(h.home, 'other/moved.txt'), 'utf8'), 'moved')
    assert.ok(!existsSync(join(h.home, 'proj/moved.txt')), 'the command did not write in the original Workspace')
  } catch (error) {
    const safeEvaluate = async (expression, fallback) => {
      try { return await page.evaluate(expression) } catch { return fallback }
    }
    const body = page === undefined ? 'no page' : await safeEvaluate('document.body.innerText', 'unavailable')
    const drops = page === undefined ? [] : await safeEvaluate('window.__sessionDropEvents ?? []', [])
    const consoleEvents = (page?.events ?? []).filter(event => event.method === 'Runtime.exceptionThrown'
      || event.params?.type === 'error').map(event => ({
      method: event.method,
      args: event.params?.args?.map(arg => arg.value ?? arg.description),
      exception: event.params?.exceptionDetails?.exception?.description,
    }))
    const hostPath = join(h.home, '.local/state/dsh-linux/dsh.log')
    const host = existsSync(hostPath) ? readFileSync(hostPath, 'utf8').slice(-5000) : 'no host log'
    const output = app === undefined ? 'no app' : app.output().slice(-8000)
    throw new Error(`${error.message}\nUI:\n${body.slice(-2000)}\nDROPS:\n${JSON.stringify(drops)}\nCONSOLE:\n${JSON.stringify(consoleEvents).slice(0, 4000)}\nHOST:\n${host}\nOUTPUT:\n${output}`, { cause: error })
  }
})
