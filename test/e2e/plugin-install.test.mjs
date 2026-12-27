// Live production-index smoke. Routine npm test skips this file; release package
// verification opts in so the real npm and Git install paths are exercised.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchApp } from '../support/cdp.mjs'
import { makeHome, runtimeDir } from '../support/dsh-env.mjs'
import { fakeZenity, dismissNotice } from '../support/app-ui.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const PRODUCTION_INDEX = 'DSH Linux Curated'
const GUARD_SPEC = 'github:gengwg/dsh-kubectl-guard#6aa1c248f9b6e85d121d399b07bb8a6b65a3a9b0'
const PINNED_DSH_VERSION = JSON.parse(readFileSync(join(runtimeDir, 'package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']
const PLUGINS = [
  { name: '@deepseek-ai/dsh-notion', title: '@deepseek-ai/dsh-notion', installedTitle: 'Notion', version: PINNED_DSH_VERSION, defaultRegistry: true, dependency: PINNED_DSH_VERSION, directory: '@deepseek-ai/dsh-notion' },
  { name: 'dsh-kubectl-guard', title: 'Kubectl Guard', installedTitle: 'dsh-kubectl-guard', version: '0.4.2', source: 'https://github.com/gengwg/dsh-kubectl-guard', dependency: GUARD_SPEC, directory: 'dsh-kubectl-guard' },
]
const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined
const have = (binary) => spawnSync('sh', ['-c', `command -v ${binary}`]).status === 0
const canRun = have('xvfb-run') && (!!appCommand || existsSync(resolve(import.meta.dirname, '../../shell/node_modules/electron/dist/electron')))
const unavailable = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
const live = process.env.DSH_LINUX_REAL_PLUGIN_INSTALL === '1'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const clickExact = (label) => `(() => { const b = [...document.querySelectorAll('button,[role=tab],[role=menuitem],[role=option]')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.innerText.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true })()`
const dialog = (title) => `[...document.querySelectorAll('[role=dialog]')].find((d) => d.innerText.includes(${JSON.stringify(title)}))`
const viewInstalled = (title) => `document.querySelectorAll(${JSON.stringify(`[aria-label="View ${title} in Installed"]`)}).length`
const viewDetails = (title) => `document.querySelectorAll(${JSON.stringify(`button[aria-label="${title}"]`)}).length`

// The sidebar has a "More" button too; only the plugin page's follows the plugin's heading.
const clickPluginMenu = `(() => { const b = [...document.querySelectorAll('button[aria-label="More"][aria-haspopup="menu"]')].at(-1); if (!b) return false; if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true })()`

// This test is deliberately opt-in: it downloads the real published packages.
test('app: Discover really installs Notion and Kubectl Guard, preserves them on restart, and removes them', { skip: live ? false : 'set DSH_LINUX_REAL_PLUGIN_INSTALL=1 for the live package smoke' }, async () => {
  assert.ok(canRun, unavailable || 'live install smoke requires its desktop prerequisites')
  let h
  let app
  let page
  try {
    h = makeHome({ bundles: [...BUNDLES, '@deepseek-ai/dsh-experimental-plugin-market-bundle'], files: { 'proj/README.md': 'hello\n' } })
    mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
    const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
    delete env.DISPLAY
    delete env.DSH_LINUX_PLUGIN_INDEX_URL
    const dependencies = () => JSON.parse(readFileSync(join(h.dir, 'package.json'), 'utf8')).dependencies ?? {}
    const expectedDependencies = new Set(Object.keys(dependencies()))
    const assertDependencySet = () => assert.deepEqual(Object.keys(dependencies()).sort(), [...expectedDependencies].sort())
    const packagePath = (plugin) => join(h.dir, 'node_modules', plugin.directory)
    const waitFiles = async (plugin, installed) => {
      for (let i = 0; i < 600; i++) {
        const hasDependency = Object.hasOwn(dependencies(), plugin.name)
        if (hasDependency === installed && existsSync(packagePath(plugin)) === installed) return
        await sleep(250)
      }
      throw new Error(`${plugin.name} did not reach ${installed ? 'installed' : 'removed'} file state; dependencies: ${JSON.stringify(dependencies())}`)
    }
    const launch = async (tab) => {
      app = await launchApp({ env, command: appCommand })
      page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
      await page.waitFor(clickExact('Plugins'), { what: 'the Plugins panel' })
      await dismissNotice(page)
      await page.waitFor(clickExact(tab), { what: `the ${tab} tab` })
      if (tab === 'Discover') {
        await page.waitFor(`document.body.innerText.includes(${JSON.stringify(PRODUCTION_INDEX)}) && !!document.querySelector('[data-market-entry="@deepseek-ai/dsh-notion"]')`, { what: 'the production index and plugin cards' })
      }
    }
    const assertInstalled = async (plugin, tab = 'Discover') => {
      assertDependencySet()
      assert.equal(dependencies()[plugin.name], plugin.dependency)
      assert.ok(existsSync(packagePath(plugin)), `${plugin.name} package directory exists`)
      const installedPackage = JSON.parse(readFileSync(join(packagePath(plugin), 'package.json'), 'utf8'))
      assert.equal(installedPackage.name, plugin.name)
      assert.equal(installedPackage.version, plugin.version)
      const count = tab === 'My plugins' ? viewDetails(plugin.installedTitle) : viewInstalled(plugin.title)
      await page.waitFor(`${count} === 1`, { what: `${plugin.title} shown exactly once as installed` })
      await sleep(500)
      assert.equal(await page.evaluate(count), 1, `${plugin.title} remains listed exactly once`)
    }
    const install = async (plugin) => {
      await page.waitFor(clickExact(`Install ${plugin.title}`), { what: `Install action for ${plugin.title}` })
      const title = `Install "${plugin.title}"?`
      await page.waitFor(`!!${dialog(title)}`, { what: `confirmation for ${plugin.title}` })
      const confirmation = await page.evaluate(`${dialog(title)}.innerText`)
      assert.ok(confirmation.includes(plugin.name), `confirmation names ${plugin.name}: ${confirmation}`)
      if (plugin.source) assert.ok(confirmation.includes(plugin.source), `confirmation names ${plugin.source}: ${confirmation}`)
      if (plugin.defaultRegistry) assert.equal(await page.evaluate(`[...${dialog(title)}.querySelectorAll('dt')].filter((d) => d.innerText.trim() === 'Registry').length`), 0, 'Notion has no registry override before approval')
      assert.ok(confirmation.includes(plugin.dependency.includes('#') ? plugin.dependency.split('#')[1] : plugin.dependency), `confirmation names the exact source: ${confirmation}`)
      assert.ok(await page.evaluate(`(() => { const b = [...${dialog(title)}.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Install'); if (!b) return false; b.click(); return true })()`))
      await waitFiles(plugin, true)
      expectedDependencies.add(plugin.name)
      assertDependencySet()
      await page.waitFor(`${viewInstalled(plugin.title)} === 1`, { what: `${plugin.title} installed in Discover before restart` })
    }
    const uninstall = async (plugin) => {
      await page.waitFor(clickExact(plugin.installedTitle), { what: `details for ${plugin.installedTitle}` })
      await page.waitFor(clickPluginMenu, { what: `the actions menu of ${plugin.installedTitle}` })
      await page.waitFor(clickExact('Uninstall'), { what: `Uninstall action for ${plugin.installedTitle}` })
      const title = `Uninstall "${plugin.installedTitle}"?`
      await page.waitFor(`!!${dialog(title)}`, { what: `uninstall confirmation for ${plugin.title}` })
      assert.ok(await page.evaluate(`(() => { const b = [...${dialog(title)}.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Uninstall'); if (!b) return false; b.click(); return true })()`))
      await waitFiles(plugin, false)
      expectedDependencies.delete(plugin.name)
      assertDependencySet()
    }

    for (const [index, plugin] of PLUGINS.entries()) {
      await launch('Discover')
      await install(plugin)
      await app.kill()
      await launch('Discover')
      for (const installed of PLUGINS.slice(0, index + 1)) await assertInstalled(installed)
      await app.kill()
    }

    for (const [index, plugin] of PLUGINS.entries()) {
      await launch('My plugins')
      await assertInstalled(plugin, 'My plugins')
      await uninstall(plugin)
      await app.kill()
      await launch('My plugins')
      const remaining = PLUGINS[index + 1]
      if (remaining) {
        await page.waitFor(`${viewDetails(remaining.installedTitle)} > 0`, { what: `${remaining.installedTitle} still present as the positive removal anchor` })
      } else {
        await page.waitFor(`[...document.querySelectorAll('h2')].some((h) => h.innerText.trim() === 'Built-in')`, { what: 'the settled My plugins page after the last removal' })
      }
      await sleep(500)
      assert.ok(!Object.hasOwn(dependencies(), plugin.name), `${plugin.name} dependency stays removed`)
      assert.ok(!existsSync(packagePath(plugin)), `${plugin.name} package directory stays removed`)
      await page.waitFor(`${viewDetails(plugin.installedTitle)} === 0`, { what: `${plugin.installedTitle} absent after removal` })
      await app.kill()
    }
  } catch (error) {
    const visible = page ? (await page.evaluate('document.body.innerText').catch(() => '')).slice(-3000) : 'no page'
    throw new Error(`${error.message}\nvisible: ${visible}\napp: ${app?.output().slice(-4000)}`)
  } finally {
    await app?.kill()
    h?.cleanup()
  }
})
