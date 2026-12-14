import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHome, runDsh } from '../../test/support/dsh-env.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']

test('the default bundle composes an enabled session navigation row', async () => {
  const h = makeHome({ bundles: BUNDLES })
  try {
    const result = await runDsh(h, ['--dump-config'])
    assert.equal(result.code, 0, result.stderr.slice(-1000))
    assert.match(result.stdout, /^- id: session-nav\n  name: dsh-session-nav$/m)
  } finally {
    h.cleanup()
  }
})
