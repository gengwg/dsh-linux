// Message action rows (copy, rate, read aloud) stay visible on earlier turns in the real UI.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const have = (binary) => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron'))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'

// Opacity of every action row: the earlier turn's reply, then each user message.
const OPACITIES = `(() => {
  const rows = (selector) => [...document.querySelectorAll(selector)].map((row) => getComputedStyle(row).opacity)
  return {
    reply: rows('[data-actions-reveal="hover"] [data-clock]'),
    user: rows('[data-chat-flow-kind="user"] [data-clock]'),
  }
})()`

test('app: earlier message action rows are visible without hovering', { skip }, async () => {
  let h
  let llm
  let app
  try {
    h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': '# proj\n' } })
    llm = await startMockLlm({ log: join(h.home, 'llm.jsonl'), rules: [
      { when: 'first question', reply: { text: 'FIRST-ANSWER' } },
      { when: 'second question', reply: { text: 'SECOND-ANSWER' } },
    ] })
    writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch(llm.url)}\n`)
    mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
    const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
    delete env.DISPLAY
    app = await launchApp({ env })
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await page.send('Runtime.enable')
    await page.send('Page.reload')
    await openWorkspace(page)

    for (const [question, answer] of [['first question', 'FIRST-ANSWER'], ['second question', 'SECOND-ANSWER']]) {
      await page.typeInto('[contenteditable=true]', question)
      assert.ok(await page.evaluate(clickExpr('Send message')))
      await page.waitFor(`document.body.innerText.includes(${JSON.stringify(answer)})`, { what: answer })
    }
    // Upstream hides rows only where the screen reports hover; without it this test proves nothing.
    assert.equal(await page.evaluate(`matchMedia('(hover: hover)').matches`), true)
    await page.waitFor(`(${OPACITIES}).reply.length >= 1 && (${OPACITIES}).user.length >= 2`, { what: 'action rows for both turns' })

    const visible = await page.evaluate(OPACITIES)
    assert.ok(visible.reply.every((opacity) => opacity === '1'), `earlier reply rows: ${JSON.stringify(visible)}`)
    assert.ok(visible.user.every((opacity) => opacity === '1'), `user rows: ${JSON.stringify(visible)}`)

    // Control: without the override, upstream hides the same rows.
    assert.ok(await page.evaluate(`(() => { const style = document.querySelector('style[data-dsh-linux="message-actions"]'); if (!style) return false; style.disabled = true; return true })()`))
    // Upstream fades rows over 80ms; wait for the transition to settle.
    await page.waitFor(`(() => { const o = ${OPACITIES}; return o.reply.every((v) => v === '0') && o.user[0] === '0' })()`, { what: 'upstream to hide earlier rows', timeoutMs: 5_000 })
  } finally {
    if (app) await app.kill()
    if (llm) await llm.close()
    if (h) h.cleanup()
  }
})
