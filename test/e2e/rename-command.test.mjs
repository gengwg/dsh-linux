// /rename names the open session from the composer without a model turn.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle', '@deepseek-ai/dsh-experimental-session-titles-bundle']
const have = (binary) => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron'))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'

// True when some element shows exactly this text on its own, as the header and
// sidebar row do; the command's result line embeds the title in a sentence.
const showsTitle = (title) => `[...document.querySelectorAll('body *')].some((el) => el.children.length === 0 && el.textContent.trim() === ${JSON.stringify(title)})`

test('app: /rename sets the session title, and a bare /rename regenerates it', { skip }, async () => {
  let h
  let llm
  let app
  try {
    h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': '# proj\n' } })
    const log = join(h.home, 'llm.jsonl')
    llm = await startMockLlm({ log, rules: [
      { when: 'Update the session title', reply: { text: '{"currentTitle":"Generated title"}' } },
      { when: 'Generate the session title', reply: { text: 'Generated title' } },
      { when: 'first question', reply: { text: 'FIRST-ANSWER' } },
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

    const send = async (text) => {
      await page.typeInto('[contenteditable=true]', text)
      assert.ok(await page.evaluate(clickExpr('Send message')), `send ${text}`)
    }
    await send('first question')
    await page.waitFor('document.body.innerText.includes("FIRST-ANSWER")', { what: 'the first answer' })
    await page.waitFor(showsTitle('Generated title'), { what: 'the automatic title' })

    await send('/rename  Release checklist ')
    await page.waitFor(showsTitle('Release checklist'), { what: 'the renamed title' })
    await page.waitFor(`!${showsTitle('Generated title')}`, { what: 'the old title to go' })

    await send('/rename')
    await page.waitFor(showsTitle('Generated title'), { what: 'the regenerated title' })
    await page.waitFor(`!${showsTitle('Release checklist')}`, { what: 'the user title to go' })

    // Neither command reached the model as a user message (skill listings in
    // the context may mention /rename, so only user text counts).
    const userTexts = readFileSync(log, 'utf8').trim().split('\n').flatMap((line) => JSON.parse(line).messages
      .filter((message) => message.role === 'user')
      .flatMap((message) => typeof message.content === 'string' ? [message.content] : message.content.map((block) => block.text ?? '')))
    assert.ok(userTexts.some((text) => text.includes('first question')), 'the mock logged no prompt')
    assert.deepEqual(userTexts.filter((text) => text.trim().startsWith('/rename')), [])
  } finally {
    if (app) await app.kill()
    if (llm) await llm.close()
    if (h) h.cleanup()
  }
})
