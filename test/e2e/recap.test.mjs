// /recap summarizes the session through one auxiliary model request, and the
// automatic route adds the same recap from the live session log.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm, mainAgentRequests } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { clickExpr, fakeZenity, openWorkspace, sendMessage } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const have = (binary) => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron'))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'

test('app: /recap and the automatic route summarize without starting a model turn', { skip }, async () => {
  let h
  let llm
  let app
  try {
    h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': '# proj\n' } })
    const log = join(h.home, 'llm.jsonl')
    llm = await startMockLlm({ log, rules: [
      { when: 'Write a one-line recap', reply: { text: '**recap:** We are testing the session recap.' } },
      { when: 'first question', reply: { text: 'FIRST-ANSWER' } },
      { when: 'second question', reply: { text: 'SECOND-ANSWER' } },
      { when: 'third question', reply: { text: 'THIRD-ANSWER' } },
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

    await sendMessage(page, 'first question')
    await page.waitFor('document.body.innerText.includes("FIRST-ANSWER")', { what: 'the first answer' })
    const recapStrip = `document.querySelector('[data-dsh-linux-recap]')`
    await page.waitFor(`${recapStrip}?.innerText.includes("We are testing the session recap.")`, { what: 'the automatic recap line' })
    assert.match(await page.evaluate(`${recapStrip}.innerText`), /recap:/)
    const sessionId = await page.evaluate('document.querySelector("[data-conversation-content]")?.getAttribute("data-conversation-session")')
    assert.ok(sessionId, 'the open session identity is available')
    assert.ok(await page.evaluate(clickExpr('New session')))
    await page.waitFor(`!${recapStrip}`, { what: 'a fresh session without the previous recap' })
    await page.evaluate(`document.querySelector('[data-row-key="session:' + ${JSON.stringify(sessionId)} + '"]').click()`)
    await page.waitFor(`${recapStrip}?.innerText.includes("We are testing the session recap.")`, { what: 'the recap when revisiting an idle session' })
    assert.ok(await page.evaluate(clickExpr('Dismiss recap')))
    await page.waitFor(`!${recapStrip}`, { what: 'the dismissed recap' })
    assert.ok(await page.evaluate(clickExpr('New session')))
    await page.waitFor(`!${recapStrip}`, { what: 'another fresh session' })
    await page.evaluate(`document.querySelector('[data-row-key="session:' + ${JSON.stringify(sessionId)} + '"]').click()`)
    await page.waitFor(`document.querySelector('[data-conversation-content]')?.getAttribute('data-conversation-session') === ${JSON.stringify(sessionId)} && !${recapStrip}`, { what: 'the dismissed recap to stay hidden on revisit' })

    await sendMessage(page, '/recap')
    await page.waitFor('document.body.innerText.includes("We are testing the session recap.")', { what: 'the /recap result' })

    await sendMessage(page, 'second question')
    await page.waitFor('document.body.innerText.includes("SECOND-ANSWER")', { what: 'the second answer' })
    await sendMessage(page, 'third question')
    await page.waitFor('document.body.innerText.includes("THIRD-ANSWER")', { what: 'the third answer' })

    const automatic = await page.evaluate(`(async () => {
      const call = async (body) => {
        const response = await fetch('api/dsh-linux-recap', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        })
        return { status: response.status, body: response.status === 204 ? null : await response.json() }
      }
      const first = await call({ sessionId: ${JSON.stringify(sessionId)}, auto: true })
      const duplicate = await call({ sessionId: ${JSON.stringify(sessionId)}, auto: true, lastMarker: first.body?.marker })
      return { first, duplicate }
    })()`)
    assert.equal(automatic.first.status, 200)
    assert.deepEqual(automatic.first.body.recap, 'We are testing the session recap.')
    assert.ok(Number.isInteger(automatic.first.body.marker))
    assert.equal(automatic.duplicate.status, 204)

    const requests = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(mainAgentRequests(requests).length, 3, 'the main conversation ran once per prompt')
    const recapRequests = requests.filter((request) => JSON.stringify(request.messages ?? []).includes('Write a one-line recap'))
    assert.ok(recapRequests.length >= 3, 'automatic, command and direct route requests reached the model')
    for (const request of recapRequests) {
      assert.equal(request.tools, undefined, 'the recap request has no tools')
      assert.doesNotMatch(JSON.stringify(request.messages), /\/recap/)
    }
  } finally {
    if (app) await app.kill()
    if (llm) await llm.close()
    if (h) h.cleanup()
  }
})
