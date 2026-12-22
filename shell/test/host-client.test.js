import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

const TOKEN = 'process-token-0123456789abcdefghijklmnopqrstuvwxyz'

async function server(t, { malformed = false, hang = false } = {}) {
  let cookie = 'session=one'
  let expired = false
  let exchanges = 0
  let queries = 0
  const origins = []
  const listener = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/') {
      exchanges++
      if (url.searchParams.get('token') !== TOKEN) { res.writeHead(401); res.end(); return }
      res.writeHead(303, { 'set-cookie': `${cookie}; Path=/; HttpOnly`, location: './' })
      res.end()
      return
    }
    if (url.pathname === '/api/session/list') {
      queries++
      origins.push(req.headers.origin)
      if (hang) return
      if (expired || req.headers.cookie !== cookie) { res.writeHead(401); res.end(); return }
      let text = ''
      for await (const chunk of req) text += chunk
      const body = JSON.parse(text)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ rpcId: malformed ? 'wrong' : body.rpcId, result: { ok: true, value: { items: [
        { sessionId: 's1', running: true, cwd: '/work/one', projections: { values: { title: 'Busy' } } },
        { sessionId: 's2', running: false, cwd: '/work/two' },
      ] } } }))
      return
    }
    res.writeHead(404); res.end()
  })
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve))
  t.after(() => { listener.closeAllConnections(); listener.close() })
  return {
    url: `http://127.0.0.1:${listener.address().port}/?token=${TOKEN}`,
    exchanges: () => exchanges, queries: () => queries, origins,
    expire() { expired = true; cookie = 'session=two'; listener.once('request', () => { expired = false }) },
  }
}

async function client(url, options) {
  const { createHostClient } = await import('../src/host-client.js')
  return createHostClient(url, options)
}

test('HostClient exchanges the process token once and reuses its Cookie for session/list', async (t) => {
  const fake = await server(t)
  const c = await client(fake.url)
  assert.deepEqual(await c.listRunning(), ['Busy'])
  assert.deepEqual(await c.listRunning(), ['Busy'])
  assert.equal(fake.exchanges(), 1)
  assert.equal(fake.queries(), 2)
  assert.deepEqual(fake.origins, [new URL(fake.url).origin, new URL(fake.url).origin])
})

test('HostClient lists unique project directories from session history', async (t) => {
  const fake = await server(t)
  const c = await client(fake.url)
  assert.deepEqual(await c.listProjectDirs(), ['/work/one', '/work/two'])
})

test('project directory cache retries a failed lookup and caches only success', async () => {
  const { createProjectDirCache } = await import('../src/host-client.js')
  let calls = 0
  const read = createProjectDirCache(async () => {
    calls++
    if (calls === 1) throw new Error('session/list unavailable')
    return ['/work/one']
  })
  await assert.rejects(read(), /unavailable/)
  assert.deepEqual(await read(), ['/work/one'])
  assert.deepEqual(await read(), ['/work/one'])
  assert.equal(calls, 2)
})

test('project directory cache shares one in-flight request', async () => {
  const { createProjectDirCache } = await import('../src/host-client.js')
  let calls = 0
  let release
  const read = createProjectDirCache(() => {
    calls++
    return new Promise((resolve) => { release = resolve })
  })
  const first = read()
  const second = read()
  await Promise.resolve()
  assert.equal(calls, 1)
  release(['/work/one'])
  assert.deepEqual(await first, ['/work/one'])
  assert.deepEqual(await second, ['/work/one'])
  assert.equal(calls, 1)
})

test('HostClient renews an expired Cookie and retries the RPC once', async (t) => {
  const fake = await server(t)
  const c = await client(fake.url)
  await c.listRunning()
  fake.expire()
  assert.deepEqual(await c.listRunning(), ['Busy'])
  assert.equal(fake.exchanges(), 2)
  assert.equal(fake.queries(), 3)
})

test('HostClient rejects malformed RPC envelopes', async (t) => {
  const fake = await server(t, { malformed: true })
  const c = await client(fake.url)
  await assert.rejects(c.listRunning(), /rpcId/)
})

test('HostClient bounds token exchange and RPC waits', async (t) => {
  const fake = await server(t, { hang: true })
  const c = await client(fake.url, { timeoutMs: 50 })
  await assert.rejects(c.listRunning(), /timed out|Timeout/)
})
