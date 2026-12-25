// Plugins installed for an earlier dsh, after the app has moved to a newer one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, appCommand, makeHome, mockProviderPatch, runtimeDir, skip } from '../support/dsh-env.mjs'
import { fakeZenity, openWorkspace, readJsonl, sendMessage } from '../support/app-ui.mjs'

const DSH = JSON.parse(readFileSync(join(runtimeDir, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8')).version
const live = process.env.DSH_LINUX_REAL_PLUGIN_INSTALL === '1'
const notice = `[...document.querySelectorAll('[role=alert]')].map((e) => e.innerText).join(' ')`

function prepare({ bundles, dependencies = {} }) {
  const h = makeHome({ bundles: [...BUNDLES, ...bundles], files: { 'proj/README.md': 'hello\n' } })
  h.markSetupDone()
  const manifest = join(h.dir, 'package.json')
  const read = () => JSON.parse(readFileSync(manifest, 'utf8'))
  writeFileSync(manifest, JSON.stringify({ ...read(), dependencies }, null, 2))
  const env = { ...h.env(), LANG: 'en_US.UTF-8', LANGUAGE: 'en_US', PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  return { h, env, read }
}

test('app: a plugin that did not load is named on screen', { skip }, async (t) => {
  const { h, env } = prepare({ bundles: ['old-plugin'], dependencies: { 'old-plugin': '1.0.0' } })
  let app
  t.after(async () => { await app?.kill(); h.cleanup() })
  const dir = join(h.dir, 'node_modules/old-plugin')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'old-plugin', version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } }, peerDependencies: { '@deepseek-ai/dsh-tools': '0.0.1' },
  }))
  writeFileSync(join(dir, 'cordis.patch.yml'), '[]\n')
  app = await launchApp({ env, command: appCommand })
  const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
  await page.waitFor(`(${notice}).includes('Not loaded: old-plugin.')`, { what: 'the notice naming the plugin', timeoutMs: 90_000 })
})

// Deliberately opt-in, like plugin-install.test.mjs: it downloads published packages.
test('app: official plugins from the previous dsh release are updated and load without a restart', {
  skip: skip || (live ? false : 'set DSH_LINUX_REAL_PLUGIN_INSTALL=1 for the live package smoke'),
}, async (t) => {
  const old = '0.3.0-rc.4'
  const plugins = ['@deepseek-ai/dsh-subagent-claude-code', '@deepseek-ai/dsh-subagent-codex']
  assert.notEqual(DSH, old, 'seed a release older than the pinned dsh')
  const { h, env, read } = prepare({ bundles: plugins })
  const requests = join(h.home, 'llm.jsonl')
  const llm = await startMockLlm({ log: requests, rules: [{ when: 'which tools', reply: { text: 'TOOLS-LISTED' } }] })
  let app
  t.after(async () => { await app?.kill(); await llm.close(); h.cleanup() })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), mockProviderPatch(llm.url))
  // pnpm itself, because `dsh plugin add` refuses what this dsh cannot run.
  // h.env() has the bundled pnpm on PATH; `env` leaves that to the app.
  const seeded = spawnSync('pnpm', ['add', '--save-exact', ...plugins.map((name) => `${name}@${old}`)], { cwd: h.dir, env: h.env(), encoding: 'utf8' })
  assert.equal(seeded.status, 0, `${seeded.error ?? ''}${seeded.stdout}${seeded.stderr}`)

  app = await launchApp({ env, command: appCommand })
  const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
  const hostLog = () => readFileSync(join(h.home, '.local/state/dsh-linux/dsh.log'), 'utf8')
  const deadline = Date.now() + 180_000
  while (!plugins.every((name) => hostLog().includes(`dsh-linux: updated ${name}`))) {
    assert.ok(Date.now() < deadline, `the plugins were not updated\n${hostLog().slice(-3000)}`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  for (const name of plugins) {
    assert.match(hostLog(), new RegExp(`skipping profile bundle "${name}"`), 'dsh refused the old release at start')
    assert.match(hostLog(), new RegExp(`updated ${name} from ${old} to ${DSH} \\(applied\\)`))
    assert.equal(read().dependencies[name], DSH)
  }
  await openWorkspace(page)
  assert.equal(await page.evaluate(notice), '', 'nothing is left to report')
  await sendMessage(page, 'which tools do you have')
  await page.waitFor('document.body.innerText.includes("TOOLS-LISTED")', { what: 'the reply' })
  const offered = readJsonl(requests).flatMap(({ tools = [] }) => tools.map((tool) => tool.function.name))
  assert.ok(offered.includes('subagent_codex') && offered.includes('subagent_claude_code'), `the plugins' tools reach the model: ${[...new Set(offered)].join(', ')}`)
})
