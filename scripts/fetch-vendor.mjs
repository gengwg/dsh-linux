#!/usr/bin/env node
// Download the pinned third-party binaries in packaging/sources.json into
// vendor/<arch>/<name>/, verifying each archive's checksum before extracting
// it, and install vendor/<arch>/bin/pnpm, which runs pnpm on the bundled Node.
//   node scripts/fetch-vendor.mjs [x64|arm64]
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const arch = process.argv[2] ?? (process.arch === 'arm64' ? 'arm64' : 'x64')
const sources = JSON.parse(readFileSync(join(root, 'packaging/sources.json'), 'utf8'))
const cache = join(process.env.HOME, '.cache/dsh-linux-vendor')
mkdirSync(cache, { recursive: true })

for (const [name, src] of Object.entries(sources)) {
  if (name.startsWith('_')) continue
  const url = src.urls[arch]
  // An npm tarball is pinned by the registry's SRI integrity (sha512-<base64>).
  const want = src.sha256?.[arch] ?? src.integrity[arch]
  const [algo, encoding] = src.sha256 ? ['sha256', 'hex'] : [want.split('-')[0], 'base64']
  const dest = join(root, 'vendor', arch, name)
  const stamp = join(dest, '.sha256')
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === want) { console.log(`${name} ${src.version} ${arch}: present`); continue }
  const archive = join(cache, url.split('/').pop())
  if (!existsSync(archive)) {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${name}: GET ${url} -> ${res.status}`)
    writeFileSync(archive, Buffer.from(await res.arrayBuffer()))
  }
  const digest = createHash(algo).update(readFileSync(archive)).digest(encoding)
  const got = src.sha256 ? digest : `${algo}-${digest}`
  if (got !== want) { rmSync(archive); throw new Error(`${name}: checksum mismatch for ${url}: got ${got}, want ${want}`) }
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  execFileSync('tar', ['-xf', archive, '-C', dest, ...(/\.(tar\.xz|tgz)$/.test(archive) ? ['--strip-components=1'] : [])])
  writeFileSync(stamp, want)
  console.log(`${name} ${src.version} ${arch}: verified and extracted`)
}

const bin = join(root, 'vendor', arch, 'bin')
mkdirSync(bin, { recursive: true })
copyFileSync(join(root, 'packaging/pnpm.sh'), join(bin, 'pnpm'))
chmodSync(join(bin, 'pnpm'), 0o755)
