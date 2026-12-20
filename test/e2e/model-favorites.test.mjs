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
const FAVORITE = { provider: 'mock', model: 'mock-model' }
const PROVIDER_URL = 'http://127.0.0.1:9'

const settingsPath = (h) => join(h.home, '.config/dsh-linux/settings.json')
const trigger = `[...document.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') || '').includes('Select model'))`
const summary = '[data-model-menu] [data-dsh-linux-favorites-count]'
const pane = '[data-model-menu] [data-dsh-linux-favorites-view]'
const manage = '[data-model-menu] [data-dsh-linux-favorites-action="manage"]'
const modelCell = '[data-model-menu] [role="menuitem"]'
const favoriteAttrs = `[data-dsh-linux-favorite-provider="${FAVORITE.provider}"][data-dsh-linux-favorite-model="${FAVORITE.model}"]`
const favoriteRow = `[data-model-menu] button[role="menuitemradio"]${favoriteAttrs}`
const favoriteToggle = `[data-model-menu] [role="switch"]${favoriteAttrs}`
const favoriteMarker = '[data-model-menu] .dsh-linux-fav-marker'

const present = (selector) => `!!document.querySelector(${JSON.stringify(selector)})`
const attr = (selector, name) => `document.querySelector(${JSON.stringify(selector)})?.getAttribute(${JSON.stringify(name)})`
const click = (selector) => `(() => { const button = document.querySelector(${JSON.stringify(selector)}); if (!button) return false; button.click(); return true })()`
const paneView = (view) => `${attr(pane, 'data-dsh-linux-favorites-view')} === ${JSON.stringify(view)}`

function prepareEnv(h, settings) {
  writeFileSync(join(h.dir, 'cordis.patch.yml'), `${mockProviderPatch(PROVIDER_URL)}\n`)
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(settingsPath(h), JSON.stringify(settings))
  const env = { ...h.env(), LANG: 'en_US.UTF-8', LANGUAGE: 'en_US', PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  return env
}

async function openModelMenu(page) {
  await page.waitFor(`!!(${trigger})`, { what: 'the model trigger', timeoutMs: 30_000 })
  assert.ok(await page.evaluate(`(() => { const button = ${trigger}; if (!button) return false; button.click(); return true })()`))
  await page.waitFor(present('[data-model-menu]'), { what: 'the model menu' })
}

async function openFavoritesPane(page) {
  await page.waitFor(present(summary), { what: 'the Favorite models entry' })
  assert.ok(await page.evaluate(click(summary)))
  await page.waitFor(paneView('favorites'), { what: 'the Favorite models pane' })
}

async function openModelList(page) {
  await page.waitFor(present(modelCell), { what: 'the Model menu cell' })
  assert.ok(await page.evaluate(click(modelCell)))
  await page.waitFor(present(favoriteMarker), {
    what: 'the favorite star marker on the model row',
  })
}

async function waitForSaved(h, favorite, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  let saved
  let lastError
  while (Date.now() < deadline) {
    if (existsSync(settingsPath(h))) {
      try {
        saved = JSON.parse(readFileSync(settingsPath(h), 'utf8'))
        const entries = saved.modelFavorites?.favorites
        if (Array.isArray(entries) && entries.some((entry) => entry.provider === favorite.provider && entry.model === favorite.model)) return saved
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        lastError = error
      }
    }
    await sleep(100)
  }
  throw new Error(`settings file did not reach its expected state within ${timeoutMs}ms: ${JSON.stringify(saved)}${lastError ? ` (last parse error: ${lastError.message})` : ''}`)
}

test('app: favorite a model, see its star and reopen the pinned favorites list', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  let app
  try {
    app = await launchApp({ env: prepareEnv(h, { setupDone: true }), command: appCommand })
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await openModelMenu(page)
    await openFavoritesPane(page)
    await page.waitFor(present(manage), { what: 'the Manage favorites row' })
    assert.ok(await page.evaluate(click(manage)))
    await page.waitFor(paneView('manage'), { what: 'the manage favorites view' })
    await page.waitFor(present(favoriteToggle), { what: 'a favorite toggle in the manage view' })
    assert.equal(await page.evaluate(attr(favoriteToggle, 'aria-checked')), 'false')
    assert.ok(await page.evaluate(click(favoriteToggle)))
    await page.waitFor(`${attr(favoriteToggle, 'aria-checked')} === 'true'`, { what: 'the favorite toggle to turn on' })
    const saved = await waitForSaved(h, FAVORITE)
    assert.deepEqual(saved.modelFavorites?.favorites, [FAVORITE])

    await page.press('Escape')
    await page.waitFor(`${attr(summary, 'data-dsh-linux-favorites-count')} === '1'`, { what: 'the saved favorite count in the root menu' })
    await openModelList(page)
    await page.press('Escape')
    await page.press('Escape')
    await page.waitFor(`!document.querySelector('[data-model-menu]')`, { what: 'the model menu to close' })
    await openModelMenu(page)
    await page.waitFor(`${attr(summary, 'data-dsh-linux-favorites-count')} === '1'`, { what: 'the saved favorite count after reopening' })
    assert.ok(await page.evaluate(click(summary)))
    await page.waitFor(paneView('favorites'), { what: 'the reopened favorites pane' })
    await page.waitFor(`(() => { const row = document.querySelector(${JSON.stringify(favoriteRow)}); return !!row && row.getAttribute('aria-checked') === 'true' })()`, { what: 'the favorite model row in the favorites list' })
    const reopened = await page.evaluate(`(() => {
      const row = document.querySelector(${JSON.stringify(favoriteRow)})
      if (!row) return null
      return {
        text: row.innerText,
        marker: !!row.querySelector('.dsh-linux-fav-marker'),
        view: document.querySelector(${JSON.stringify(pane)})?.getAttribute('data-dsh-linux-favorites-view'),
      }
    })()`)
    assert.ok(reopened, 'the favorite row should be present')
    assert.match(reopened.text, /mock-model/)
    assert.equal(reopened.marker, true)
    assert.equal(reopened.view, 'favorites')
  } finally {
    await app?.kill()
    h.cleanup()
  }
})

test('app: saved favorites load with the menu and mark the model list', { skip }, async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/README.md': 'hello\n' } })
  let app
  try {
    app = await launchApp({
      env: prepareEnv(h, { setupDone: true, modelFavorites: { favorites: [FAVORITE] } }),
      command: appCommand,
    })
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await openModelMenu(page)
    await page.waitFor(`${attr(summary, 'data-dsh-linux-favorites-count')} === '1'`, { what: 'the loaded favorite count before opening the pane' })
    await openModelList(page)
  } finally {
    await app?.kill()
    h.cleanup()
  }
})
