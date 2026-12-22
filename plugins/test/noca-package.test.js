// The NOCA approval gate loads as an npm package. Pin the reviewed files so a
// tarball change cannot silently change the allow/ask decisions. These hashes
// are from dsh-noca v0.1.0, published from commit 0837380.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const REVIEWED_VERSION = '0.1.0'
const REVIEWED_COMMIT = '0837380b75766964481f49a48edd13f638d79c95'
const EXPECTED = {
  'LICENSE': '2e287fa529ef1dc09b83bcc108a557b385a755e7592bf81290ab4ec3f0ac3259',
  'README.md': 'b3e1b76453701c6a628bed3edb915e3367739fa590b049651665b40b6715da9f',
  'cordis.patch.yml': '67c5ca3cf7a1fc6f9b579ce8045b8dfbd7547fe541b17e122597cc71acaee893',
  'package.json': 'e2169618d8f6dba4b5b7f0cce99dcfaaff430410c2f94761cd2c4409ac69f2d1',
  'src/index.js': '1409496a2ec1e2934260b9619e16094fa68c3891fcc86f99d2f6689cce1a5ae1',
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
