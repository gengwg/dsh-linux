// A loopback stand-in for the DSH Linux Curated index: one minimal format-1
// document on 127.0.0.1, so Discover tests never reach the public host.
import { createServer } from 'node:http'

export const FIXTURE_INDEX_TITLE = 'DSH Linux Curated (test fixture)'
export const FIXTURE_PLUGIN = Object.freeze({
  name: 'dsh-linux-e2e-fixture-plugin',
  title: 'E2E Fixture Plugin',
  version: '0.0.1',
  // .invalid never resolves; Discover lists and confirms without reading it.
  repository: 'https://example.invalid/dsh-linux/e2e-fixture-plugin',
  commit: '0123456789abcdef0123456789abcdef01234567',
})

export function fixtureIndex() {
  return {
    format: 1,
    title: FIXTURE_INDEX_TITLE,
    description: 'Loopback fixture for the DSH Linux desktop tests.',
    plugins: [{
      name: FIXTURE_PLUGIN.name,
      title: FIXTURE_PLUGIN.title,
      description: 'Listed by the loopback fixture index; never installed.',
      versions: [{
        version: FIXTURE_PLUGIN.version,
        publishTimestamp: Date.UTC(2026, 11, 1) / 1000,
        source: { type: 'git', url: FIXTURE_PLUGIN.repository, commit: FIXTURE_PLUGIN.commit },
      }],
    }],
  }
}

/**
 * Serve the fixture at `<url>` and record every request. Only GET /index.json
 * answers; after `maxRequests` every request gets 429, so a refetch loop shows
 * up as a test failure instead of an unbounded run.
 */
export async function startPluginIndex({ maxRequests = 40 } = {}) {
  const body = `${JSON.stringify(fixtureIndex(), null, 2)}\n`
  const requests = []
  const server = createServer((req, res) => {
    requests.push({ method: req.method, path: req.url })
    if (requests.length > maxRequests) { res.writeHead(429).end(); return }
    if (req.method !== 'GET' || req.url !== '/index.json') { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body)
  })
  server.keepAliveTimeout = 1000
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}/index.json`,
    maxRequests,
    requests: () => [...requests],
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
