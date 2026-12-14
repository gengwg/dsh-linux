import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHome, runDsh } from '../../test/support/dsh-env.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const MARKET = '@deepseek-ai/dsh-experimental-plugin-market-bundle'

test('the market bundle composes an enabled default-market row with no missing-row warning', async () => {
  const h = makeHome({ bundles: [...BUNDLES, MARKET] })
  try {
    const result = await runDsh(h, ['--dump-config'])
    assert.equal(result.code, 0, result.stderr.slice(-1000))
    // The whole row, up to the next top-level row: id, name, and the inject
    // list, with no `disabled:` line.
    const row = result.stdout.slice(
      result.stdout.indexOf('- id: dsh-linux-plugin-market-default'),
      result.stdout.indexOf('\n- id: ', result.stdout.indexOf('dsh-linux-plugin-market-default')),
    )
    assert.match(row, /^- id: dsh-linux-plugin-market-default$/m)
    assert.match(row, /^  name: dsh-linux-plugins\/plugin-market-default$/m)
    assert.match(row, /^  inject:\n    - pluginMarket\n    - profileContext$/m)
    assert.doesNotMatch(row, /disabled:/)
    assert.doesNotMatch(result.stderr, /patch: entry .* not found/)
  } finally {
    h.cleanup()
  }
})

test('without the market bundle the row still composes but warns nothing', async () => {
  const h = makeHome({ bundles: BUNDLES })
  try {
    const result = await runDsh(h, ['--dump-config'])
    assert.equal(result.code, 0, result.stderr.slice(-1000))
    // The row is always present (it lives in our bundle); with the market
    // absent its inject never resolves, so it is inert and emits no warning.
    assert.match(result.stdout, /^- id: dsh-linux-plugin-market-default$/m)
    assert.doesNotMatch(result.stderr, /patch: entry .* not found/)
    assert.doesNotMatch(result.stderr, /missing/i)
  } finally {
    h.cleanup()
  }
})
