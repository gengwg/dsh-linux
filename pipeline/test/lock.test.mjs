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

test('local packages are dropped so npm reads their edited package.json, not the pins recorded at the last install', () => {
  const lock = { packages: {
    '': { name: 'runtime' },
    'node_modules/dsh-linux-bundle': { version: '0.3.0-beta.7', resolved: 'file:../bundle', dependencies: { '@deepseek-ai/dsh-subagent-acp': '0.2.2-rc.5' } },
    'node_modules/dsh-linux-bundle/node_modules/zod': { version: '4.1.0', resolved: 'https://registry.npmjs.org/zod/-/zod-4.1.0.tgz' },
    'node_modules/zod': { version: '4.1.0', resolved: 'https://registry.npmjs.org/zod/-/zod-4.1.0.tgz' },
  } }
  assert.deepEqual(Object.keys(dropFollowed(lock).packages), ['', 'node_modules/dsh-linux-bundle/node_modules/zod', 'node_modules/zod'])
})

test('a compat run for the pinned release keeps upstream pins and drops only local packages', () => {
  const lock = { packages: {
    '': { name: 'runtime' },
    'node_modules/@deepseek-ai/cordis': { version: '4.2.0' },
    'node_modules/@earendil-works/pi-ai': { version: '1.10.0' },
    'node_modules/dsh-linux-bundle': { version: '0.3.0-rc.4', resolved: 'file:../bundle' },
    'node_modules/zod': { version: '4.1.0' },
  } }
  assert.deepEqual(Object.keys(dropFollowed(lock, { follow: false }).packages), ['', 'node_modules/@deepseek-ai/cordis', 'node_modules/@earendil-works/pi-ai', 'node_modules/zod'])
})

test('the dsh-noca entry is dropped so npm applies the candidate override to its peer', () => {
  const lock = { packages: {
    '': { name: 'runtime' },
    'node_modules/dsh-noca': { version: '0.1.3', peerDependencies: { '@deepseek-ai/dsh-tools': '<0.5.0' } },
    'node_modules/zod': { version: '4.1.0' },
  } }
  assert.deepEqual(Object.keys(dropFollowed(lock).packages), ['', 'node_modules/zod'])
})
