// Model picker favorites through the real desktop UI and shared settings file.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from '../support/cdp.mjs'
import { skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, openWorkspace } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const settingsPath = (h) => join(h.home, '.config/dsh-linux/settings.json')
const summaryRow = `[...document.querySelectorAll('[data-model-menu] [role=menuitem]')].find((row) => row.innerText.includes('Favorite models'))`
const paneOpen = `document.querySelector('[data-model-menu]')?.getAttribute('aria-label') === 'Favorite models'`

async function waitForSaved(h, predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  let saved
  while (Date.now() < deadline) {
    if (existsSync(settingsPath(h))) {
      try {
        saved = JSON.parse(readFileSync(settingsPath(h), 'utf8'))
        if (predicate(saved)) return saved
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    await sleep(100)
  }
  throw new Error(`settings file did not reach its expected state within ${timeoutMs}ms: ${JSON.stringify(saved)}`)
}

test('app: favorite a model, see its star and reopen the pinned favorites list', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch('http://127.0.0.1:9')}\n`)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(settingsPath(h), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), LANG: 'en_US.UTF-8', LANGUAGE: 'en_US', PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    const trigger = `[...document.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') || '').includes('Select model'))`
    await page.waitFor(`!!(${trigger})`, { what: 'the model trigger', timeoutMs: 30_000 })
    await page.evaluate(`(${trigger}).click()`)
    await page.waitFor(`!!document.querySelector('[data-model-menu]')`, { what: 'the model menu' })
    await page.waitFor(`!!(${summaryRow})`, { what: 'the Favorite models entry' })
    await page.evaluate(`(${summaryRow}).click()`)
    await page.waitFor(paneOpen, { what: 'the Favorite models pane' })
    const manage = `[...document.querySelectorAll('[data-model-menu] [role=menuitem]')].find((row) => row.innerText.includes('Manage favorites'))`
    await page.waitFor(`!!(${manage})`, { what: 'the Manage favorites row' })
    await page.evaluate(`(${manage}).click()`)
    const toggle = `document.querySelector('[data-model-menu] [role=switch]')`
    await page.waitFor(`!!(${toggle})`, { what: 'a favorite toggle in the manage view' })
    assert.equal(await page.evaluate(`(${toggle}).getAttribute('aria-checked')`), 'false')
    await page.evaluate(`(${toggle}).click()`)
    await page.waitFor(`(${toggle})?.getAttribute('aria-checked') === 'true'`, { what: 'the favorite toggle to turn on' })
    const saved = await waitForSaved(h, (value) => value.modelFavorites?.favorites?.length === 1)
    assert.deepEqual(saved.modelFavorites, { favorites: [{ provider: 'mock', model: 'mock-model' }] })

    await page.press('Escape')
    await page.waitFor(`(${summaryRow})?.innerText.includes('1 favorites')`, { what: 'the saved favorite count in the root menu' })
    const modelCell = `[...document.querySelectorAll('[data-model-menu] [role=menuitem]')].find((row) => row.innerText.trim().startsWith('Model'))`
    await page.waitFor(`!!(${modelCell})`, { what: 'the Model menu cell' })
    await page.evaluate(`(${modelCell}).click()`)
    await page.waitFor(`document.querySelector('[data-model-menu] [data-model-id="mock-model"]')?.textContent.includes('*') === true`, {
      what: 'the favorite star marker on the model row',
    })
    await page.press('Escape')
    await page.press('Escape')
    await page.waitFor(`!document.querySelector('[data-model-menu]')`, { what: 'the model menu to close' })
    await page.evaluate(`(${trigger}).click()`)
    await page.waitFor(`!!(${summaryRow})`, { what: 'the reopened model menu' })
    await page.evaluate(`(${summaryRow}).click()`)
    await page.waitFor(paneOpen, { what: 'the reopened favorites pane' })
    await page.waitFor(`!!document.querySelector('[data-model-menu] button[role="menuitemradio"][aria-checked="true"]')`, {
      what: 'the favorite model row in the favorites list',
    })
    const reopened = await page.evaluate(`(() => {
      const row = document.querySelector('[data-model-menu] button[role="menuitemradio"][aria-checked="true"]')
      return { text: row.innerText, menu: document.querySelector('[data-model-menu]').innerText }
    })()`)
    assert.match(reopened.text, /mock-model/)
    assert.match(reopened.text, /\*/)
    assert.match(reopened.menu, /Favorites/)
  } finally {
    await app.kill()
    h.cleanup()
  }
})

test('app: saved favorites load with the menu and mark the model list', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch('http://127.0.0.1:9')}\n`)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(settingsPath(h), JSON.stringify({
    setupDone: true,
    modelFavorites: { favorites: [{ provider: 'mock', model: 'mock-model' }] },
  }))
  const env = { ...h.env(), LANG: 'en_US.UTF-8', LANGUAGE: 'en_US', PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    const trigger = `[...document.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') || '').includes('Select model'))`
    await page.waitFor(`!!(${trigger})`, { what: 'the model trigger', timeoutMs: 30_000 })
    await page.evaluate(`(${trigger}).click()`)
    await page.waitFor(`(${summaryRow})?.innerText.includes('1 favorites') === true`, { what: 'the loaded favorite count before opening the pane' })
    const modelCell = `[...document.querySelectorAll('[data-model-menu] [role=menuitem]')].find((row) => row.innerText.trim().startsWith('Model'))`
    await page.waitFor(`!!(${modelCell})`, { what: 'the Model menu cell' })
    await page.evaluate(`(${modelCell}).click()`)
    await page.waitFor(`document.querySelector('[data-model-menu] [data-model-id="mock-model"]')?.textContent.includes('*') === true`, {
      what: 'the saved favorite star on the model row',
    })
  } finally {
    await app.kill()
    h.cleanup()
  }
})
