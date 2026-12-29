import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { freePort } from '../../test/support/cdp.mjs'
import { dshBin, makeHome, runDsh, vendorNode } from '../../test/support/dsh-env.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const MARKET = '@deepseek-ai/dsh-experimental-plugin-market-bundle'

test('the market bundle composes an enabled default-market row with no missing-row warning', async () => {
  const h = makeHome({ bundles: [...BUNDLES, MARKET] })
  try {
    const result = await runDsh(h, ['--dump-config'])
    assert.equal(result.code, 0, result.stderr.slice(-1000))
    // The whole row, up to the next top-level row: id and name, with no
    // `disabled:` line.
    const row = result.stdout.slice(
      result.stdout.indexOf('- id: dsh-linux-plugin-market-default'),
      result.stdout.indexOf('\n- id: ', result.stdout.indexOf('dsh-linux-plugin-market-default')),
    )
    assert.match(row, /^- id: dsh-linux-plugin-market-default$/m)
    assert.match(row, /^  name: dsh-linux-plugins\/plugin-market-default$/m)
    assert.doesNotMatch(row, /disabled:/)
    assert.doesNotMatch(result.stderr, /patch: entry .* not found/)
  } finally {
    h.cleanup()
  }
})

// --dump-config composes rows without starting them, so only a real start shows
// a row that waits for a service from an optional bundle.
test('without the optional bundles every row starts without a warning', async () => {
  const h = makeHome({ bundles: BUNDLES })
  const env = h.env()
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS']) delete env[key]
  const host = spawn(vendorNode, [dshBin, '--profile', h.profile, '--no-open', '--port', String(await freePort())], { env, cwd: h.home, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = new Promise((resolve) => host.once('close', resolve))
  const timer = setTimeout(() => host.kill('SIGKILL'), 60_000)
  let output = ''
  try {
    await new Promise((resolve) => {
      const read = (data) => { output += data; if (/^dsh web: http/m.test(output)) resolve() }
      host.stdout.on('data', read)
      host.stderr.on('data', read)
      void closed.then(resolve)
    })
    // The address and the warning are printed independently; read both to the end.
    host.kill('SIGTERM')
    await closed
    assert.match(output, /^dsh web: http/m)
    assert.doesNotMatch(output, /did not activate/)
  } finally {
    host.kill('SIGTERM')
    await closed
    clearTimeout(timer)
    h.cleanup()
  }
})
