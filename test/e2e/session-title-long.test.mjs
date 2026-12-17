// Conversation-following titles keep working once a session's prompts pass the
// title model's 4 KB input limit: each request carries only the newest prompts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, mockProviderPatch, runtimeDir } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle', '@deepseek-ai/dsh-experimental-session-titles-bundle']
const YAML = createRequire(join(runtimeDir, 'package.json'))('yaml')
const titleBundle = YAML.parse(readFileSync(join(runtimeDir, 'node_modules/@deepseek-ai/dsh-experimental-session-titles-bundle/cordis.patch.yml'), 'utf8'))
const titleConfig = titleBundle.flatMap((row) => row.insert ?? []).find((row) => row.name === '@deepseek-ai/dsh-session-title-all-prompts-llm')?.config
const MAX_INPUT_BYTES = titleConfig?.maxInputBytes
assert.ok(Number.isSafeInteger(MAX_INPUT_BYTES) && MAX_INPUT_BYTES > 0, 'the all-prompts bundle has no valid maxInputBytes')
const providerSource = readFileSync(join(runtimeDir, 'node_modules/@deepseek-ai/dsh-session-title-all-prompts-llm/src/index.ts'), 'utf8')
const TITLE_PROMPT_PREFIXES = [...providerSource.matchAll(/return `((?:Generate|Update) the session title[^`]*?):\\n\$\{JSON\.stringify/g)].map((match) => match[1])
assert.equal(TITLE_PROMPT_PREFIXES.length, 2, 'could not read both title prompt prefixes from the provider')
for (const kind of ['Generate', 'Update']) assert.ok(TITLE_PROMPT_PREFIXES.some((prefix) => prefix.startsWith(`${kind} `)), `missing ${kind} title prompt prefix`)
const have = (binary) => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron'))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'

const showsTitle = (title) => `[...document.querySelectorAll('body *')].some((el) => el.children.length === 0 && el.textContent.trim() === ${JSON.stringify(title)})`
const isTitleRequest = (text) => TITLE_PROMPT_PREFIXES.some((prefix) => text.startsWith(prefix))
const contentText = (content) => typeof content === 'string' ? content : Array.isArray(content) ? content.map((block) => block?.text ?? '').join('\n') : ''

test('app: titles follow a session whose prompts outgrow the title input limit', { skip }, async () => {
  let h
  let llm
  let app
  try {
    h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': '# proj\n' } })
    const log = join(h.home, 'llm.jsonl')
    llm = await startMockLlm({ log, rules: [
      { when: isTitleRequest, reply: (text) => ({ text: text.includes('now clean the disk') ? 'Disk cleanup' : 'Kernel log triage' }) },
      { when: 'triage this kernel log', reply: { text: 'FIRST-ANSWER' } },
      { when: 'now clean the disk', reply: { text: 'SECOND-ANSWER' } },
    ] })
    writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch(llm.url)}\n`)
    mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
    // CI has no display or keyring: use fake Zenity and file-backed credentials.
    const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
    delete env.DISPLAY
    app = await launchApp({ env })
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await page.send('Runtime.enable')
    await page.send('Page.reload')
    await openWorkspace(page)

    const send = async (text) => {
      await page.typeInto('[contenteditable=true]', text)
      assert.ok(await page.evaluate(clickExpr('Send message')), `send ${text.slice(0, 40)}`)
    }
    // A first prompt over the limit on its own: upstream refuses it and keeps the fallback title.
    const kernelEntry = (i) => `[${i}.000] usb 1-1: device descriptor read/64, error -71`
    const kernelLog = Array.from({ length: Math.ceil(MAX_INPUT_BYTES * 2 / Buffer.byteLength(kernelEntry(0), 'utf8')) }, (_, i) => kernelEntry(i)).join(' ')
    await send(`triage this kernel log: ${kernelLog} END-OF-LOG`)
    await page.waitFor('document.body.innerText.includes("FIRST-ANSWER")', { what: 'the first answer' })
    await page.waitFor(showsTitle('Kernel log triage'), { what: 'a model title for the oversized first prompt' })

    await send('now clean the disk')
    await page.waitFor('document.body.innerText.includes("SECOND-ANSWER")', { what: 'the second answer' })
    await page.waitFor(showsTitle('Disk cleanup'), { what: 'the title to follow the new topic' })

    const titleInputs = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      .map((request, index) => {
        assert.ok(Array.isArray(request.messages) && request.messages.length > 0, `logged request ${index} has no messages`)
        return contentText(request.messages.at(-1)?.content)
      })
      .filter(isTitleRequest)
    assert.ok(titleInputs.length >= 2, `saw ${titleInputs.length} title requests`)
    for (const input of titleInputs) {
      assert.ok(Buffer.byteLength(input, 'utf8') <= MAX_INPUT_BYTES, `title input is ${Buffer.byteLength(input, 'utf8')} bytes`)
    }
    assert.ok(titleInputs[0].includes('triage this kernel log') && !titleInputs[0].includes('END-OF-LOG'), 'the first prompt was not cut from its end')
    const last = titleInputs.at(-1)
    assert.ok(last.includes('now clean the disk') && !last.includes('triage this kernel log'), 'the last title request did not carry only the newest prompt')
  } finally {
    if (app) await app.kill()
    if (llm) await llm.close()
    if (h) h.cleanup()
  }
})
