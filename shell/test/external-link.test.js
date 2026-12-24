import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isSetupLink, openInBrowser, opensInBrowser, PORTAL_TIMEOUT_MESSAGE } from '../src/external-link.js'
import { startPortalFixture } from '../../test/support/desktop-portal.mjs'

const url = 'https://example.com/path?q=1&x=a%20b#frag'
const refused = ['file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.c', 'ssh://host', 'vscode://file/x', 'data:text/html,x', 'not a url', '']

async function fixture(t, mode) {
  const portal = await startPortalFixture({ mode })
  t.after(() => portal.close())
  return portal
}

function options(portal) {
  const calls = []
  const errors = []
  return {
    calls, errors,
    env: { ...process.env, ...portal.env },
    openExternal: (url) => { calls.push(url) },
    onError: (message) => errors.push(message),
  }
}

test('web addresses open in the system browser, http as well as https', () => {
  assert.equal(opensInBrowser('https://example.com/a?b=1'), true)
  assert.equal(opensInBrowser('http://example.com/'), true)
  assert.equal(opensInBrowser('HTTP://EXAMPLE.COM/'), true)
})

test('every other scheme is refused, so a link cannot start a local program', () => {
  for (const value of refused) assert.equal(opensInBrowser(value), false, value)
})

test('every link on the setup page opens, and nothing else does', () => {
  const html = readFileSync(new URL('../ui/setup.html', import.meta.url), 'utf8')
  const links = [...html.matchAll(/data-url="([^"]+)"/g)].map((m) => m[1])
  assert.ok(links.length >= 3)
  assert.deepEqual(links.filter((link) => !isSetupLink(link)), [])
  for (const value of [...refused, url, 'http://platform.openai.com/', 'https://platform.openai.com.example.com/', 'https://platformXopenai.com/']) {
    assert.equal(isSetupLink(value), false, value)
  }
})

test('the opener rejects non-web URLs without contacting the portal or direct opener', async (t) => {
  const portal = await fixture(t, 'success')
  const opts = options(portal)
  for (const value of refused) await assert.rejects(openInBrowser(value, opts), /unsupported URL scheme/)
  assert.deepEqual(portal.requests, [])
  assert.deepEqual(opts.calls, [])
})

test('the portal receives the complete web URL and confirms success without a direct retry', async (t) => {
  const portal = await fixture(t, 'success')
  const opts = options(portal)
  await openInBrowser(url, opts)
  assert.equal(portal.requests.length, 1)
  const request = portal.requests[0]
  assert.equal(request.uri, url)
  assert.equal(request.parentWindow, '')
  assert.equal(request.signature, 'ssa{sv}')
  assert.match(request.options.handle_token, /^dsh_[a-f0-9]+$/)
  assert.deepEqual(opts.calls, [])
  assert.deepEqual(opts.errors, [])
  await portal.waitForDisconnect(request.sender)
})

for (const mode of ['unavailable', 'unknown-method']) {
  test(`the direct opener is tried once when the portal is ${mode}`, async (t) => {
    const portal = await fixture(t, mode)
    const opts = options(portal)
    await openInBrowser(url, opts)
    assert.deepEqual(opts.calls, [url])
    assert.deepEqual(opts.errors, [])
  })
}

test('a missing session bus allows one direct fallback', async () => {
  const calls = []
  await openInBrowser(url, { env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/dsh-portal-test-bus' }, openExternal: (value) => calls.push(value) })
  assert.deepEqual(calls, [url])
})

test('a failed fallback reports both failures without logging a URL and preserves the rejection', async (t) => {
  const portal = await fixture(t, 'unavailable')
  const privateUrl = 'https://example.com/?secret=DO-NOT-LOG'
  const failure = new Error(`Could not open ${privateUrl}`)
  const opts = options(portal)
  await assert.rejects(openInBrowser(privateUrl, { ...opts, openExternal: async () => { throw failure } }), (error) => error === failure)
  assert.equal(opts.errors.length, 1)
  assert.match(opts.errors[0], /portal.*direct open failed/)
  assert.doesNotMatch(opts.errors[0], /DO-NOT-LOG|https:/)
})

for (const [mode, message] of [['cancel', /cancelled/], ['failed', /did not open/], ['denied', /refused/]]) {
  test(`a ${mode} portal interaction rejects, logs once, and never falls back`, async (t) => {
    const portal = await fixture(t, mode)
    const opts = options(portal)
    await assert.rejects(openInBrowser(url, opts), message)
    assert.deepEqual(opts.calls, [])
    assert.equal(opts.errors.length, 1)
    await portal.waitForDisconnect(portal.requests[0].sender)
  })
}

test('an ambiguous portal timeout rejects and logs without a direct retry', async (t) => {
  const portal = await fixture(t, 'no-reply')
  const opts = options(portal)
  await assert.rejects(openInBrowser(url, opts), /Desktop portal timed out/)
  assert.deepEqual(opts.calls, [])
  assert.deepEqual(opts.errors, [PORTAL_TIMEOUT_MESSAGE])
  await portal.waitForDisconnect(portal.requests[0].sender)
})
