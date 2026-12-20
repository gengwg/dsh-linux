// dsh's own plugin compatibility preflight, run against the runtime under test
// ($DSH_LINUX_RUNTIME). Without DSH_LINUX_COMPAT_SPEC it is the known-bad
// control: a plugin declaring an old dsh must be refused and nothing installed.
// With it, that package must install cleanly. A failure says whether dsh's
// preflight refused the package or the install broke for another reason (no
// pnpm, network): only the first means the package is incompatible.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { makeHome, runDsh } from '../../test/support/dsh-env.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const spec = process.env.DSH_LINUX_COMPAT_SPEC
// The package the pipeline expects this curated install to land on. The identity
// is read from the installed tree, never from the registry: a curated entry must
// resolve to the exact admitted name and version, and nothing else.
const expectedName = process.env.DSH_LINUX_COMPAT_NAME
const expectedVersion = process.env.DSH_LINUX_COMPAT_VERSION
// Reviewed Git build scripts can be allow-listed per exact pnpm key; the
// preflight writes them into the throwaway profile's pnpm-workspace.yaml.
let allowBuilds = []
if (process.env.DSH_LINUX_COMPAT_ALLOW_BUILDS) {
  try {
    allowBuilds = JSON.parse(process.env.DSH_LINUX_COMPAT_ALLOW_BUILDS)
  } catch {
    throw new Error('DSH_LINUX_COMPAT_ALLOW_BUILDS must be a JSON array')
  }
  if (!Array.isArray(allowBuilds)) throw new Error('DSH_LINUX_COMPAT_ALLOW_BUILDS must be a JSON array')
}

test(spec ? `compatible: ${spec}` : 'incompatible plugin is refused', async () => {
  const h = makeHome({ bundles: BUNDLES })
  try {
    if (allowBuilds.length > 0) {
      const lines = allowBuilds.map((key) => `  ${JSON.stringify(key)}: true`)
      writeFileSync(join(h.dir, 'pnpm-workspace.yaml'), `allowBuilds:\n${lines.join('\n')}\n`)
    }
    const target = spec ?? resolve(import.meta.dirname, '../../test/fixtures/incompatible-plugin')
    const r = await runDsh(h, ['add', target], { plugin: true, timeoutMs: 300_000 })
    const out = `${r.stdout}${r.stderr}`
    const refused = /installation rejected: .* is incompatible with dsh/.test(out)
    if (spec) {
      if (r.code !== 0) assert.fail(`${refused ? 'refused by dsh preflight' : 'install failed'}: ${out.slice(-1500)}`)
      // A curated install must land on the admitted package identity: the same
      // name and exact version the curated entry named, read back from what dsh
      // actually installed. Local path fixtures name no version and skip this.
      if (expectedName) {
        const pkg = JSON.parse(readFileSync(join(h.dir, 'node_modules', expectedName, 'package.json'), 'utf8'))
        assert.equal(pkg.name, expectedName)
        assert.equal(pkg.version, expectedVersion)
      }
    } else {
      assert.notEqual(r.code, 0)
      assert.ok(refused, out.slice(-1500))
      assert.match(out, /nothing was installed/)
      assert.ok(!existsSync(join(h.dir, 'node_modules/dsh-linux-fixture-incompatible')))
    }
  } finally { h.cleanup() }
})
