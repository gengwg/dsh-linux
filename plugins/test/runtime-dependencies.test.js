// runtime/package.json overrides two versions upstream pins, because connectors
// and document previews reach the flaws below. These fail if an override is lost.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const requireFrom = (name) => createRequire(realpathSync(fileURLToPath(new URL(`../node_modules/${name}/package.json`, import.meta.url))))

async function listen(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}/`
}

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
