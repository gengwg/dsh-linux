// Model-provider settings through the real desktop Models page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp, MODIFIERS } from '../support/cdp.mjs'
import { makeHome } from '../support/dsh-env.mjs'
import { fakeZenity, openWorkspace } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const have = (binary) => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron')))
const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined

// Only the built-in catalog is under test: scripts/patch-openrouter-models.mjs adds this model
// (display name 'DeepSeek: DeepSeek V4.1 Flash 1214'); without the patch the picker never lists it.
const modelId = 'deepseek/deepseek-v4.1-flash-1214'

// Add the page text to a failure so a missing control is diagnosable.
async function withVisibleText(page, run) {
  try {
    await run()
  } catch (error) {
    const visible = await page.evaluate('document.body.innerText')
    throw new Error(`${error.message}\nvisible:\n${visible.slice(-4000)}`)
  }
}

function clickDialogButton(label) {
  return `(() => {
    const dialogs = [...document.querySelectorAll('[role=dialog]')].filter((d) => d.getClientRects().length)
    const button = dialogs.flatMap((d) => [...d.querySelectorAll('button')]).find((b) => b.getClientRects().length && b.innerText.trim() === ${JSON.stringify(label)})
    if (!button) return false
    button.click()
    return true
  })()`
}

test('app: OpenRouter 1214 is available and model edits Apply', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, providers: ['openrouter'] }))
  const env = {
    ...h.env(),
    PATH: fakeZenity(h),
    DSH_LINUX_CREDENTIALS_OVERRIDE: 'file',
    OPENROUTER_API_KEY: 'mock',
  }
  // xvfb-run's DISPLAY would be inherited via h.env(); let launchApp's wrapper own it.
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.press(',', { code: 'Comma', keyCode: 188, modifiers: MODIFIERS.CTRL })
    await page.waitFor(clickDialogButton('Models'), { what: 'the Models settings page' })
    await withVisibleText(page, async () => {
      await page.waitFor(`(() => {
        const button = document.querySelector('button[aria-label="Edit openrouter"]')
        if (!button) return false
        button.click()
        return true
      })()`, { what: 'the OpenRouter editor', timeoutMs: 15_000 })
    })
    await withVisibleText(page, async () => {
      await page.waitFor(clickDialogButton('Fetch available models'), { what: 'the model catalog fetch button' })
      await page.waitFor(`!!document.querySelector('input[aria-label="Search models"]')`, { what: 'the model catalog picker', timeoutMs: 15_000 })
      await page.typeInto('input[aria-label="Search models"]', modelId)
      await page.waitFor(`document.body.innerText.includes(${JSON.stringify(modelId)})`, { what: 'DeepSeek 1214 in the built-in catalog', timeoutMs: 15_000 })
      assert.ok(await page.evaluate(clickDialogButton('Update list')))
      await page.waitFor(`(() => {
        const row = [...document.querySelectorAll('[data-row-key]')].find((r) => r.innerText.includes(${JSON.stringify(modelId)}))
        const button = row?.querySelector('button[aria-label^="Model options"]')
        if (!button) return false
        button.click()
        return true
      })()`, { what: 'the built-in DeepSeek 1214 model row', timeoutMs: 15_000 })
    })
    await page.typeInto('input[aria-label^="Display name"][value^="DeepSeek: DeepSeek V4.1 Flash 1214"]', ' (pinned)')
    assert.ok(await page.evaluate(clickDialogButton('Apply')))
    await withVisibleText(page, async () => {
      await page.waitFor(`document.body.innerText.includes('Saved openrouter.')`, { what: 'the OpenRouter save to complete', timeoutMs: 15_000 })
    })
    // The UI notice can precede the file write, so poll for the content.
    let saved = ''
    for (let i = 0; i < 150 && !saved.includes('(pinned)'); i++) {
      saved = existsSync(join(h.dir, 'cordis.patch.yml')) ? readFileSync(join(h.dir, 'cordis.patch.yml'), 'utf8') : ''
      if (!saved.includes('(pinned)')) await new Promise((r) => setTimeout(r, 100))
    }
    assert.ok(saved.includes('(pinned)'), `cordis.patch.yml never received the saved model within 15s:\n${saved.slice(-1000)}`)
    assert.match(saved, /deepseek\/deepseek-v4\.1-flash-1214/)
    assert.match(saved, /DeepSeek: DeepSeek V4\.1 Flash 1214 \(pinned\)/)
    assert.match(saved, /~deepseek\/deepseek-flash-latest/)
    assert.doesNotMatch(saved, /__jsExpr|defaultContextWindow|defaultMaxTokens|defaultInput/)
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: a legacy settings.yaml model pin is migrated before the catalog loads', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, providers: ['openrouter'] }))
  writeFileSync(join(h.dshHome, 'settings.yaml'), [
    'ui-onboarding:',
    '  welcomeNoticeVersion: 2026-08-13.1',
    'llm-pi-ai:',
    '  providers:',
    '    openrouter:',
    '      apiKeyEnv: OPENROUTER_API_KEY',
    '      api: openai-completions',
    '      models:',
    '        - id: moonshotai/kimi-k2',
    '',
  ].join('\n'))
  const env = {
    ...h.env(),
    PATH: fakeZenity(h),
    DSH_LINUX_CREDENTIALS_OVERRIDE: 'file',
    OPENROUTER_API_KEY: 'mock',
  }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    let imported = ''
    for (let i = 0; i < 100 && !imported; i++) {
      const path = join(h.dshHome, 'settings.yaml.imported')
      if (existsSync(path)) imported = readFileSync(path, 'utf8')
      else await new Promise((r) => setTimeout(r, 100))
    }
    assert.ok(imported, 'dsh never imported the legacy settings.yaml')
    assert.doesNotMatch(imported, /models:/)
    assert.match(readFileSync(join(h.dshHome, 'settings.yaml.bak'), 'utf8'), /models:/)
    let saved = ''
    for (let i = 0; i < 100 && !saved.includes('llm-pi-ai'); i++) {
      saved = readFileSync(join(h.dir, 'cordis.patch.yml'), 'utf8')
      if (!saved.includes('llm-pi-ai')) await new Promise((r) => setTimeout(r, 100))
    }
    assert.match(saved, /llm-pi-ai/)
    assert.doesNotMatch(saved, /models:/)
    let response
    let ids = new Set()
    for (let i = 0; i < 50; i++) {
      response = await page.evaluate(`(async () => {
        const response = await fetch('api/llm/discoverModels', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            type: 'client-request',
            rpcId: 'legacy-model-check',
            method: 'llm/discoverModels',
            payload: { args: { settingsNs: 'llm-pi-ai', request: { provider: 'openrouter' } } },
          }),
        })
        return await response.json()
      })()`)
      ids = new Set(response.result?.ok ? response.result.value.map((model) => model.id) : [])
      if (ids.has('moonshotai/kimi-k3.1-pro') && ids.has('deepseek/deepseek-v4.1-flash-1214')) break
      await new Promise((r) => setTimeout(r, 200))
    }
    assert.equal(response.result?.ok, true, JSON.stringify(response).slice(0, 500))
    for (const id of ['moonshotai/kimi-k3.1-pro', '~moonshotai/kimi-pro-latest', 'deepseek/deepseek-v4.1-flash-1214']) {
      assert.ok(ids.has(id), `${id} missing from the migrated OpenRouter catalog`)
    }
  } finally {
    await app.kill()
    h.cleanup()
  }
})
