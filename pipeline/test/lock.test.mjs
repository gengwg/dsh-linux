// What a pipeline build keeps from the last shipped lockfile, and what it lets
// move to the newest version in range.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dropFollowed } from '../lock.mjs'

test('upstream dsh packages and the pi-ai model catalog are dropped; other third-party pins stay', () => {
  const lock = { packages: {
    '': { name: 'runtime' },
    'node_modules/@deepseek-ai/dsh': { version: '0.2.2-rc.5' },
    'node_modules/@deepseek-ai/dsh-llm-pi-ai': { version: '0.2.2-rc.5' },
    'node_modules/@earendil-works/pi-ai': { version: '1.3.0' },
    'node_modules/@deepseek-ai/dsh/node_modules/@earendil-works/pi-ai': { version: '1.3.0' },
    'node_modules/@earendil-works/pi-ai-extra': { version: '2.0.0' },
    'node_modules/zod': { version: '4.1.0' },
  } }
  assert.deepEqual(Object.keys(dropFollowed(lock).packages), ['', 'node_modules/@earendil-works/pi-ai-extra', 'node_modules/zod'])
})
