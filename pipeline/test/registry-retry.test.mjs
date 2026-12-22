import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auditSignatures, retryTransient, transientRegistryFailure } from '../registry-retry.mjs'

// The body npm got from registry.npmjs.org during the v0.3.0-rc.7 release runs.
const GLITCH = 'npm error invalid json response body at https://registry.npmjs.org/-/npm/v1/attestations/@smithy%2fcore@3.41.1 reason: Unexpected token \'O\', "OK" is not valid JSON'
const VERDICT = 'audited 900 packages in 3s\n\n1 package has an invalid registry signature:'

test('registry transport faults are transient and signature verdicts are not', () => {
  assert.equal(transientRegistryFailure(GLITCH), true)
  assert.equal(transientRegistryFailure('npm error code ECONNRESET'), true)
  assert.equal(transientRegistryFailure('npm error code E503'), true)
  assert.equal(transientRegistryFailure(VERDICT), false)
  assert.equal(transientRegistryFailure('3 packages have missing attestations'), false)
  assert.equal(transientRegistryFailure('1 package has a \x1b[33mmissing\x1b[39m registry signature but the registry is providing signing keys:'), false)
  assert.equal(transientRegistryFailure(`npm error code EINTEGRITYSIGNATURE\n${GLITCH}`), false)
  assert.equal(transientRegistryFailure(`${GLITCH}\n1 package has missing registry signatures`), false)
})

function scripted(...results) {
  let calls = 0
  return { run: () => results[Math.min(calls++, results.length - 1)], calls: () => calls }
}

test('a transient fault is retried until the command passes', () => {
  const s = scripted({ status: 1, stderr: GLITCH }, { status: 0, stdout: 'audited 900 packages' })
  const pauses = []
  const { result, attempts } = retryTransient(s.run, { pauseMs: 10, pause: (ms) => pauses.push(ms) })
  assert.equal(result.status, 0)
  assert.equal(attempts, 2)
  assert.deepEqual(pauses, [10])
})

test('a signature verdict fails on the first attempt', () => {
  const s = scripted({ status: 1, stdout: VERDICT })
  const { result, attempts } = retryTransient(s.run, { pause: () => {} })
  assert.equal(result.status, 1)
  assert.equal(attempts, 1)
})

test('a persistent transient fault stops after the attempt limit', () => {
  const s = scripted({ status: 1, stderr: GLITCH })
  const { result, attempts } = retryTransient(s.run, { attempts: 3, pause: () => {} })
  assert.equal(result.status, 1)
  assert.equal(attempts, 3)
  assert.equal(s.calls(), 3)
})

test('a bad reply stuck at the registry\'s edge cache is retried through its other hostname', () => {
  const calls = []
  const npm = (args) => { calls.push(args); return args.some((a) => a.includes('registry.npmjs.com')) ? { status: 0 } : { status: 1, stderr: GLITCH } }
  const { result, attempts } = auditSignatures(npm, { pause: () => {} })
  assert.equal(result.status, 0)
  assert.equal(attempts, 2)
  assert.deepEqual(calls[0], ['audit', 'signatures'])
})

test('a signature verdict is not retried through the other hostname', () => {
  const calls = []
  const { result } = auditSignatures((args) => { calls.push(args); return { status: 1, stdout: VERDICT } }, { pause: () => {} })
  assert.equal(result.status, 1)
  assert.equal(calls.length, 1)
})
