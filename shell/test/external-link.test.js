import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openInBrowser, opensInBrowser } from '../src/external-link.js'

test('web addresses open in the system browser, http as well as https', () => {
  assert.equal(opensInBrowser('https://example.com/a?b=1'), true)
  assert.equal(opensInBrowser('http://example.com/'), true)
  assert.equal(opensInBrowser('HTTP://EXAMPLE.COM/'), true)
})

test('every other scheme is refused, so a link cannot start a local program', () => {
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.c', 'ssh://host', 'vscode://file/x', 'data:text/html,x', 'not a url', '']) {
    assert.equal(opensInBrowser(url), false, url)
  }
})

test('the opener rejects non-web URLs without starting either opener', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-link-test-'))
  const marker = join(dir, 'called')
  writeFileSync(join(dir, 'busctl'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'called')\n`, { mode: 0o755 })
  let directCalls = 0
  try {
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.c', 'ssh://host', 'vscode://file/x', 'data:text/html,x', 'not a url', '']) {
      await assert.rejects(openInBrowser(url, { env: { ...process.env, PATH: dir }, openExternal: () => { directCalls++ } }), /unsupported URL scheme/)
    }
    assert.equal(existsSync(marker), false)
    assert.equal(directCalls, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function portalEnv(t, source) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-link-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  if (source) writeFileSync(join(dir, 'busctl'), `#!${process.execPath}\n${source}\n`, { mode: 0o755 })
  return { ...process.env, PATH: dir }
}

test('the portal receives the complete web URL without a direct retry', async (t) => {
  const env = portalEnv(t, `require('node:fs').writeFileSync(require('node:path').join(process.env.PATH, 'args.json'), JSON.stringify(process.argv.slice(2)))`)
  const url = 'https://example.com/path?q=1&x=a%20b#frag'
  let directCalls = 0
  await openInBrowser(url, { env, openExternal: () => { directCalls++ } })
  assert.deepEqual(JSON.parse(readFileSync(join(env.PATH, 'args.json'), 'utf8')), [
    '--user', 'call', 'org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop',
    'org.freedesktop.portal.OpenURI', 'OpenURI', 'ssa{sv}', '', url, '0',
  ])
  assert.equal(directCalls, 0)
})

for (const [name, source] of [['fails', 'process.exit(1)'], ['is missing', undefined]]) {
  test(`the direct opener is tried once when busctl ${name}`, async (t) => {
    const env = portalEnv(t, source)
    const calls = []
    const errors = []
    await openInBrowser('http://example.com/', { env, openExternal: (url) => { calls.push(url) }, onError: (message) => errors.push(message) })
    assert.deepEqual(calls, ['http://example.com/'])
    assert.deepEqual(errors, [])
  })
}

test('a failed fallback reports both failures and rejects with the direct error', async (t) => {
  const env = portalEnv(t, 'process.exit(1)')
  const failure = new Error('browser unavailable')
  const errors = []
  await assert.rejects(openInBrowser('https://example.com/', {
    env, openExternal: async () => { throw failure }, onError: (message) => errors.push(message),
  }), (error) => error === failure)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /portal failed \(1\).*direct open failed: browser unavailable/)
})

test('an ambiguous portal timeout rejects and logs without a direct retry', async (t) => {
  const env = portalEnv(t, 'setInterval(() => {}, 1000)')
  const errors = []
  let directCalls = 0
  await assert.rejects(openInBrowser('https://example.com/', {
    env, openExternal: () => { directCalls++ }, onError: (message) => errors.push(message),
  }), /Desktop portal timed out/)
  assert.equal(directCalls, 0)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /desktop portal timed out/)
})
