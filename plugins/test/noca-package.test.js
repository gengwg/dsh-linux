// The NOCA approval gate loads as an npm package. Pin the reviewed files so a
// tarball change cannot silently change the allow/ask decisions. These hashes
// are from dsh-noca v0.1.3, published from commit 514f8a0.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const REVIEWED_VERSION = '0.1.3'
const REVIEWED_COMMIT = '514f8a0a2edd4065f21ab46f4be650f29c311a2a'
const EXPECTED = {
  'LICENSE': '2e287fa529ef1dc09b83bcc108a557b385a755e7592bf81290ab4ec3f0ac3259',
  'README.md': '07e51f81983e33790dfcfa932e109428fe17373075356e6ed25c52c17d0a6896',
  'cordis.patch.yml': '67c5ca3cf7a1fc6f9b579ce8045b8dfbd7547fe541b17e122597cc71acaee893',
  'package.json': '76c9aeba9aeef5faef624da394e483f979eb73db1735666df01c0ae0ad17c934',
  'src/index.js': '1fc3dea0e280657d5c962d38dd76308ab3f8e60c30b74ebcb616801d883a8e72',
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function filesUnder(root, prefix = '') {
  const files = []
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...filesUnder(root, rel))
    else files.push(rel)
  }
  return files.sort()
}

test(`dsh-noca ${REVIEWED_VERSION} installed files match the reviewed source (${REVIEWED_COMMIT.slice(0, 7)})`, () => {
  const packageRoot = dirname(dirname(createRequire(import.meta.url).resolve('dsh-noca')))
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-noca')
  assert.equal(pkg.version, REVIEWED_VERSION)
  const actual = Object.fromEntries(filesUnder(packageRoot).map((file) => [file, sha256(join(packageRoot, file))]))
  assert.deepEqual(actual, EXPECTED)
})
