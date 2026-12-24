import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SKIPPED_PLUGINS_PATH, alignOfficialPlugins, apply, installExact } from '../src/official-plugins.js'

const NEW = '0.3.0-rc.5'
const incompatible = { code: 'incompatible-version' }
const official = (name, extra = {}) => ({
  name, version: '0.3.0-rc.4', source: `${name}@0.3.0-rc.4`, installed: true, enabled: true,
  installTarget: { spec: `${name}@${NEW}`, version: NEW }, error: incompatible, ...extra,
})
const profile = { name: 'linux', dir: '/p', installAnchor: '/rt/package.json', cwd: '/', home: '/h' }

// Stands in for dsh's plugin manager. A successful install clears the refusal, as listBundles would report it.
function fake(bundles, { onInstall = () => {}, enable = () => ({ application: 'applied' }) } = {}) {
  const calls = []
  return {
    calls,
    log: () => {},
    profile,
    manager: {
      listBundles: async ({ names } = {}) => bundles.filter(({ name }) => names?.includes(name) ?? true).map((bundle) => ({ ...bundle })),
      setBundleEnabled: async (name, enabled) => { calls.push(`enable ${name} ${enabled}`); return enable(name) },
    },
    install: async ({ name, spec, version, wanted }) => {
      if (!await wanted()) return false
      calls.push(`install ${spec} as ${version}`)
      await onInstall(name)
      const bundle = bundles.find((entry) => entry.name === name)
      Object.assign(bundle, { source: spec, version, error: undefined })
      return true
    },
  }
}
const names = ({ failed, restart }) => ({ failed: [...failed], restart: [...restart] })

test('an official plugin left on the previous release moves to the running one and loads', async () => {
  const f = fake([official('@deepseek-ai/codex')])
  assert.deepEqual(names(await alignOfficialPlugins(f)), { failed: [], restart: [] })
  assert.deepEqual(f.calls, [`install @deepseek-ai/codex@${NEW} as ${NEW}`, 'enable @deepseek-ai/codex true'])
})

test('files that an interrupted install left missing are installed again, whichever version was saved', async () => {
  for (const source of ['a@0.3.0-rc.4', `a@${NEW}`]) {
    const f = fake([official('a', { version: undefined, source, error: { code: 'operation-error' } })])
    await alignOfficialPlugins(f)
    assert.deepEqual(f.calls, [`install a@${NEW} as ${NEW}`, 'enable a true'], source)
  }
})

test('third-party, disabled, linked, Git and healthy plugins stay as they are', async () => {
  const f = fake([
    official('third-party', { installTarget: undefined }),
    official('off', { enabled: false }),
    official('linked', { source: 'link:/src/linked' }),
    official('aliased', { source: 'aliased@npm:other@1.0.0' }),
    official('git', { source: 'github:someone/git#0123456' }),
    official('healthy', { error: undefined }),
  ])
  await alignOfficialPlugins(f)
  assert.deepEqual(f.calls, [])
})

test('a failed update does not stop the next one', async () => {
  const f = fake([official('a'), official('b')], { onInstall: (name) => { if (name === 'a') throw new Error('offline') } })
  assert.deepEqual(names(await alignOfficialPlugins(f)), { failed: ['a'], restart: [] })
  assert.equal(f.calls.at(-1), 'enable b true')
})

test('a plugin that cannot load live waits for a restart, and one that does not start is a failure', async () => {
  const f = fake([official('later'), official('broken')], {
    enable: (name) => name === 'later' ? { application: 'restart-required' } : { application: 'failed', error: { code: 'operation-error', diagnostic: 'boom' } },
  })
  const logged = []
  assert.deepEqual(names(await alignOfficialPlugins({ ...f, log: (line) => logged.push(line) })), { failed: ['broken'], restart: ['later'] })
  assert.match(logged.at(-1), /could not update broken .*did not start: boom/)
})

test('a plugin the user turns off or removes meanwhile stays that way', async () => {
  const bundles = [official('a'), official('b'), official('c')]
  const f = fake(bundles, { onInstall: () => { bundles[0].enabled = false; bundles[1].enabled = false; bundles.splice(2) } })
  await alignOfficialPlugins(f)
  assert.deepEqual(f.calls, [`install a@${NEW} as ${NEW}`], 'a is not turned back on; b and c are not touched')
})

test('a plugin removed while the install waits for the profile lock is not installed again', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-official-plugins-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const manifest = join(dir, 'package.json')
  writeFileSync(manifest, '{}\n')
  writeFileSync(`${manifest}.lock`, `${process.ppid}\n`)
  const bundles = [official('a')]
  const f = fake(bundles)
  const update = alignOfficialPlugins({ ...f, profile: { ...profile, dir }, install: installExact })
  // The Plugins page finishes removing it, then lets go of the lock.
  setTimeout(() => { bundles.splice(0); rmSync(`${manifest}.lock`) }, 100)
  assert.deepEqual(names(await update), { failed: [], restart: [] })
  assert.deepEqual(f.calls, [])
  assert.equal(readFileSync(manifest, 'utf8'), '{}\n')
})

test('quitting stops the remaining updates', async () => {
  const stop = new AbortController()
  const f = fake([official('a'), official('b')], { onInstall: () => { stop.abort(); throw stop.signal.reason } })
  assert.deepEqual(names(await alignOfficialPlugins({ ...f, signal: stop.signal })), { failed: [], restart: [] })
  assert.equal(f.calls.length, 1)
})

test('an app that quits while an install finishes does not turn the plugin on', async () => {
  const stop = new AbortController()
  const f = fake([official('a')], { onInstall: () => { stop.abort() } })
  await alignOfficialPlugins({ ...f, signal: stop.signal })
  assert.deepEqual(f.calls, [`install a@${NEW} as ${NEW}`])
})

test('quitting ends the wait for a profile another process has locked', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-official-plugins-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'package.json.lock'), `${process.ppid}\n`)
  const started = Date.now()
  await assert.rejects(installExact({ profile: { ...profile, dir }, name: 'a', version: '2.0.0', spec: 'a@2.0.0', signal: AbortSignal.timeout(200) }))
  assert.ok(Date.now() - started < 5_000)
})

test('an install that pnpm gives up on leaves the package files as they were', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-official-plugins-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  // Fails the way pnpm does after it has already saved the new version.
  writeFileSync(join(bin, 'pnpm'), '#!/bin/sh\n[ "$1" = add ] || exit 1\necho \'{"dependencies":{"a":"2.0.0"}}\' > package.json\necho changed > pnpm-lock.yaml\nexit 1\n')
  chmodSync(join(bin, 'pnpm'), 0o755)
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  t.after(() => { process.env.PATH = path })
  const manifest = '{"name":"dsh-profile-linux","private":true,"dependencies":{"a":"1.0.0"}}\n'
  writeFileSync(join(dir, 'package.json'), manifest)
  writeFileSync(join(dir, 'pnpm-lock.yaml'), 'before\n')
  const installAnchor = fileURLToPath(new URL('../node_modules/@deepseek-ai/dsh/package.json', import.meta.url))
  await assert.rejects(installExact({ profile: { ...profile, dir, cwd: dir, home: dir, installAnchor }, name: 'a', version: '2.0.0', spec: 'a@2.0.0' }), /pnpm failed, see .*pnpm\.log/)
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), manifest)
  assert.equal(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8'), 'before\n')
})

test('the route waits for the update, then reports the current state on every request', async () => {
  let route
  let release
  let bundles = new Promise((resolve) => { release = resolve })
  const dispose = apply({
    pluginManager: { listBundles: async () => await bundles },
    profileContext: profile,
    connection: { fetch: { register: (config) => { route = config; return () => {} } } },
    effect: (run) => run(),
  })
  assert.equal(route.path, SKIPPED_PLUGINS_PATH)
  const url = `http://localhost${SKIPPED_PLUGINS_PATH}`
  const get = async () => (await route.fetch(new Request(url))).json()
  let answered = false
  const first = get().finally(() => { answered = true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(answered, false)
  const gone = { name: 'gone', enabled: true, installed: true, error: { code: 'not-bundle' }, meta: { title: { en: 'Gone' } } }
  release([gone])
  assert.deepEqual(await first, { skipped: [{ name: 'gone', title: { en: 'Gone' } }], restart: [] })
  bundles = [{ ...gone, enabled: false }]
  assert.deepEqual(await get(), { skipped: [], restart: [] }, 'turning the plugin off ends the notice')
  assert.equal((await route.fetch(new Request(url, { method: 'POST' }))).status, 405)
  await dispose()
})
