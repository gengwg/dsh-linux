// runtime/package.json overrides versions upstream pins that have known flaws.
// Connectors reach the client's and document previews fflate's; the server only
// speaks stdio here. Drop an override once upstream pins a fixed version: client
// and server 2.3.0, fflate 0.8.3.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const requireFrom = (name) => createRequire(realpathSync(fileURLToPath(new URL(`../node_modules/${name}/package.json`, import.meta.url))))

async function listen(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}/`
}

test('every installed copy of an overridden package is the one pinned version', () => {
  const read = (file) => JSON.parse(readFileSync(new URL(`../../runtime/${file}`, import.meta.url), 'utf8'))
  const { overrides } = read('package.json')
  const { packages } = read('package-lock.json')
  for (const name of ['@modelcontextprotocol/client', '@modelcontextprotocol/server', 'fflate']) {
    assert.match(overrides[name] ?? 'no override', /^\d+\.\d+\.\d+$/, name)
    const copies = Object.entries(packages).filter(([path]) => path.endsWith(`node_modules/${name}`)).map(([, { version }]) => version)
    assert.deepEqual([...new Set(copies)], [overrides[name]], name)
  }
})

test('an HTTP connector does not follow a redirect to another origin with its headers and body', async (t) => {
  const { StreamableHTTPClientTransport } = await import(requireFrom('@deepseek-ai/dsh-mcp-client').resolve('@modelcontextprotocol/client'))
  const leaked = []
  const other = await listen(t, (req, res) => { leaked.push(req.headers['x-api-key']); res.writeHead(202).end() })
  const connector = await listen(t, (_req, res) => { res.writeHead(307, { location: other }).end() })
  const transport = new StreamableHTTPClientTransport(new URL(connector), { requestInit: { headers: { 'X-API-Key': 'secret' } } })
  await transport.start()
  await assert.rejects(transport.send({ jsonrpc: '2.0', method: 'notifications/initialized' }))
  await transport.close()
  assert.deepEqual(leaked, [])
})

test('a malformed ZIP64 document throws instead of looping forever', () => {
  // One entry whose sizes point at a ZIP64 extra field that is not there.
  const zip = Buffer.alloc(47 + 56 + 20 + 22)
  zip.writeUInt32LE(0x02014b50, 0)
  zip.writeUInt32LE(0xffffffff, 20)
  zip.writeUInt32LE(0xffffffff, 24)
  zip.writeUInt16LE(1, 28)
  zip.write('a', 46)
  zip.writeUInt32LE(0x06064b50, 47)
  zip.writeUInt32LE(1, 47 + 32)
  zip.writeUInt32LE(0x07064b50, 103)
  zip.writeUInt32LE(47, 103 + 8)
  zip.writeUInt32LE(0x06054b50, 123)
  zip.writeUInt16LE(0xffff, 123 + 8)
  zip.writeUInt16LE(0xffff, 123 + 10)
  zip.writeUInt32LE(0xffffffff, 123 + 16)
  const script = 'try { require(process.argv[1]).unzipSync(Buffer.from(process.argv[2], "hex")) } catch { console.log("threw") }'
  const run = spawnSync(process.execPath, ['-e', script, requireFrom('@deepseek-ai/libreoffice-kit').resolve('fflate'), zip.toString('hex')], { encoding: 'utf8', timeout: 10_000 })
  assert.equal(run.stdout.trim(), 'threw', `signal ${run.signal}`)
})
