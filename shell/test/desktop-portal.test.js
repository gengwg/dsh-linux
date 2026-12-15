import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { openInBrowser } from '../src/external-link.js'
import { requestPortalOpen } from '../src/desktop-portal.js'
import { startPortalFixture } from '../../test/support/desktop-portal.mjs'
import { assertProcessStopped } from '../../test/support/process.mjs'

const url = 'https://example.com/'
const budgets = { requestTimeoutMs: 1000, responseTimeoutMs: 1000 }

async function fixture(t, mode = 'manual', options = {}) {
  const portal = await startPortalFixture({ mode, ...options })
  t.after(() => portal.close())
  return portal
}

const open = (portal, options = {}) => requestPortalOpen(url, { env: portal.env, ...budgets, ...options })

test('a portal handle is not completion and the requesting connection stays alive', async (t) => {
  const portal = await startPortalFixture()
  t.after(() => portal.close())
  let settled = false
  let directCalls = 0
  const opening = openInBrowser('https://example.com/', {
    env: { ...process.env, ...portal.env }, openExternal: () => { directCalls++ },
  })
  opening.then(() => { settled = true }, () => { settled = true })
  const request = await portal.nextRequest()
  portal.reply(request)
  await delay(250)
  assert.equal(settled, false, 'the method reply must not report success')
  assert.equal(await portal.isConnected(request.sender), true, 'the portal request must retain its owner')
  portal.respond(request)
  await opening
  assert.equal(directCalls, 0)
  await portal.waitForDisconnect(request.sender)
})

for (const [mode, expected] of [
  ['success', { status: 'opened' }],
  ['cancel', { status: 'cancelled' }],
  ['failed', { status: 'failed', reason: 'portal' }],
  ['denied', { status: 'failed', reason: 'denied' }],
  ['unknown-method', { status: 'unavailable', reason: 'method' }],
]) {
  test(`the portal outcome is ${mode} and its client disconnects`, async (t) => {
    const portal = await fixture(t, mode)
    assert.deepEqual(await open(portal), expected)
    assert.equal(portal.requests.length, 1)
    await portal.waitForDisconnect(portal.requests[0].sender)
  })
}

test('a missing service is unavailable without activating a desktop portal', async (t) => {
  const portal = await fixture(t, 'unavailable')
  assert.deepEqual(await open(portal), { status: 'unavailable', reason: 'service' })
  assert.deepEqual(portal.requests, [])
})

for (const name of ['ServiceUnknown', 'NameHasNoOwner']) {
  test(`a portal-origin ${name} error does not prove non-delivery`, async (t) => {
    const portal = await fixture(t)
    const opening = open(portal)
    const request = await portal.nextRequest()
    portal.replyError(request, `org.freedesktop.DBus.Error.${name}`)
    assert.deepEqual(await opening, { status: 'failed', reason: 'portal' })
    await portal.waitForDisconnect(request.sender)
  })
}

test('an absent portal can be activated only from a fixture-owned service', async (t) => {
  const portal = await fixture(t, 'activate')
  const service = 'org.freedesktop.portal.Desktop'
  assert.equal(await portal.isConnected(service), false)
  assert.deepEqual(await open(portal), { status: 'opened' })
  const pid = await portal.peerPid(service)
  assert.ok(Number.isInteger(pid) && pid > 1)
  await portal.close()
  for (let i = 0; ; i++) {
    try { assertProcessStopped(pid); break } catch (error) {
      if (i === 100) throw error
      await delay(10)
    }
  }
})

test('an explicit environment without a bus does not inherit the desktop bus', async () => {
  assert.deepEqual(await requestPortalOpen(url, { env: {} }), { status: 'unavailable', reason: 'bus' })
})

for (const rejectExternal of [false, true]) test(rejectExternal
  ? 'portal authentication never falls back to cookies or anonymous access'
  : 'a stalled bus handshake has a bounded deadline and releases its socket', async (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-portal-auth-'))
  const socketPath = join(dir, 'bus')
  const peers = new Set()
  const methods = []
  const server = createServer((socket) => {
    peers.add(socket)
    socket.on('close', () => peers.delete(socket))
    let received = ''
    let replied = false
    socket.on('data', (chunk) => {
      received += chunk.toString()
      for (let end; (end = received.indexOf('\r\n')) !== -1;) {
        const line = received.slice(0, end)
        received = received.slice(end + 2)
        const method = line.match(/AUTH ([A-Z0-9_]+)/)?.[1]
        if (method) methods.push(method)
        if (rejectExternal && method === 'EXTERNAL' && !replied) {
          replied = true
          socket.write('REJECTED DBUS_COOKIE_SHA1 ANONYMOUS\r\n')
        }
      }
    })
  })
  t.after(async () => {
    for (const peer of peers) peer.destroy()
    await new Promise((resolve) => server.close(resolve))
    assert.equal(realpathSync(dir), dir)
    rmSync(dir, { recursive: true, force: true })
  })
  await new Promise((resolve) => server.listen(socketPath, resolve))
  assert.deepEqual(await requestPortalOpen(url, { env: { XDG_RUNTIME_DIR: dir }, requestTimeoutMs: 100 }), { status: 'unavailable', reason: 'bus' })
  for (let i = 0; i < 100 && peers.size; i++) await delay(10)
  assert.equal(peers.size, 0)
  assert.deepEqual(methods, ['EXTERNAL'])
})

test('the supplied XDG runtime directory is used when its bus address is absent', async (t) => {
  const portal = await fixture(t, 'success')
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-portal-xdg-'))
  t.after(() => {
    assert.equal(realpathSync(dir), dir)
    rmSync(dir, { recursive: true, force: true })
  })
  const socket = decodeURIComponent(portal.env.DBUS_SESSION_BUS_ADDRESS.match(/^unix:path=([^,;]+)/)[1])
  symlinkSync(socket, join(dir, 'bus'))
  assert.deepEqual(await requestPortalOpen(url, { env: { XDG_RUNTIME_DIR: dir }, ...budgets }), { status: 'opened' })
  assert.equal(portal.requests.length, 1)
})

test('an early final response is retained when the returned handle differs', async (t) => {
  const portal = await fixture(t)
  const opening = open(portal)
  const request = await portal.nextRequest()
  const changed = `${request.handle}/alternate`
  portal.respond(request, { path: changed })
  portal.reply(request, changed)
  assert.deepEqual(await opening, { status: 'opened' })
  await portal.waitForDisconnect(request.sender)
})

test('the first early response wins over a contradictory duplicate', async (t) => {
  const portal = await fixture(t)
  const opening = open(portal)
  const request = await portal.nextRequest()
  portal.respond(request)
  portal.respond(request, { code: 1 })
  portal.reply(request)
  assert.deepEqual(await opening, { status: 'opened' })
  await portal.waitForDisconnect(request.sender)
})

test('signals from another sender or another request do not complete this request', async (t) => {
  const portal = await fixture(t)
  let settled = false
  const opening = open(portal)
  opening.then(() => { settled = true })
  const request = await portal.nextRequest()
  portal.respond(request, { source: 'other' })
  portal.respond(request, { path: `${request.handle}/unrelated` })
  portal.reply(request)
  await delay(100)
  assert.equal(settled, false)
  portal.respond(request, { code: 1 })
  assert.deepEqual(await opening, { status: 'cancelled' })
})

test('malformed method replies are rejected without claiming success', async (t) => {
  const portal = await fixture(t)
  const opening = open(portal)
  const request = await portal.nextRequest()
  portal.reply(request, '/not/a/request', 's')
  assert.deepEqual(await opening, { status: 'failed', reason: 'protocol' })
  await portal.waitForDisconnect(request.sender)
})

for (const errorReply of [false, true]) {
  test(`an unrelated sender cannot forge a ${errorReply ? 'missing-service error' : 'request handle'}`, async (t) => {
    const portal = await fixture(t, 'manual', { allowUnrequestedReplies: true })
    const opening = open(portal)
    const request = await portal.nextRequest()
    if (errorReply) portal.replyError(request, 'org.freedesktop.DBus.Error.ServiceUnknown', 'other')
    else portal.reply(request, request.handle, 'o', 'other')
    assert.deepEqual(await opening, { status: 'failed', reason: 'protocol' })
    await portal.waitForDisconnect(request.sender)
  })
}

test('unexpected pre-reply response paths are bounded and fail closed', async (t) => {
  const portal = await fixture(t)
  const opening = open(portal)
  const request = await portal.nextRequest()
  for (let i = 0; i < 17; i++) portal.respond(request, { path: `${request.handle}/unexpected_${i}` })
  assert.deepEqual(await opening, { status: 'failed', reason: 'protocol' })
  await portal.waitForDisconnect(request.sender)
})

for (const response of [{ code: 3 }, { signature: 's' }]) {
  test(`malformed Response ${JSON.stringify(response)} is rejected`, async (t) => {
    const portal = await fixture(t)
    const opening = open(portal)
    const request = await portal.nextRequest()
    portal.reply(request)
    portal.respond(request, response)
    assert.deepEqual(await opening, { status: 'failed', reason: 'protocol' })
    await portal.waitForDisconnect(request.sender)
  })
}

for (const mode of ['no-reply', 'no-response']) {
  test(`${mode} times out as unconfirmed and closes the connection`, async (t) => {
    const portal = await fixture(t, mode)
    assert.deepEqual(await open(portal, { requestTimeoutMs: 300, responseTimeoutMs: 50 }), { status: 'unconfirmed', reason: 'timeout' })
    await portal.waitForDisconnect(portal.requests[0].sender)
  })
}

test('a slow interactive response gets its own deadline after setup', async (t) => {
  const portal = await fixture(t)
  const opening = open(portal, { requestTimeoutMs: 200, responseTimeoutMs: 1000 })
  const request = await portal.nextRequest()
  portal.reply(request)
  await delay(250)
  assert.equal(await portal.isConnected(request.sender), true)
  portal.respond(request)
  assert.deepEqual(await opening, { status: 'opened' })
})

test('portal loss after a handle is unconfirmed rather than a new direct attempt', async (t) => {
  const portal = await fixture(t)
  const opening = open(portal)
  const request = await portal.nextRequest()
  portal.reply(request)
  await delay(20)
  await portal.dropPortal()
  assert.deepEqual(await opening, { status: 'unconfirmed', reason: 'disconnect' })
  await portal.waitForDisconnect(request.sender)
})

test('bus loss after sending is unconfirmed', async (t) => {
  const portal = await fixture(t)
  const opening = open(portal)
  await portal.nextRequest()
  await portal.dropBus()
  assert.deepEqual(await opening, { status: 'unconfirmed', reason: 'disconnect' })
})

test('concurrent openings retain independent handles and outcomes', async (t) => {
  const portal = await fixture(t)
  const first = requestPortalOpen('https://example.com/first', { env: portal.env, ...budgets })
  const second = requestPortalOpen('https://example.com/second', { env: portal.env, ...budgets })
  const requests = await Promise.all([portal.nextRequest(), portal.nextRequest()])
  assert.equal(new Set(requests.map((request) => request.options.handle_token)).size, 2)
  const a = requests.find((request) => request.uri.endsWith('/first'))
  const b = requests.find((request) => request.uri.endsWith('/second'))
  portal.reply(a)
  portal.reply(b)
  portal.respond(b)
  portal.respond(a, { code: 1 })
  assert.deepEqual(await Promise.all([first, second]), [{ status: 'cancelled' }, { status: 'opened' }])
  await Promise.all(requests.map((request) => portal.waitForDisconnect(request.sender)))
})

test('a late signal cannot change an already settled outcome', async (t) => {
  const portal = await fixture(t)
  const opening = open(portal)
  const request = await portal.nextRequest()
  portal.reply(request)
  portal.respond(request)
  assert.deepEqual(await opening, { status: 'opened' })
  await portal.waitForDisconnect(request.sender)
  portal.respond(request, { code: 1 })
  assert.deepEqual(await opening, { status: 'opened' })
})
