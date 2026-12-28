import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KeyringCredentialProvider, keyringAvailable, maskCredential, recordKind } from '../src/keyring.js'
import { credentialRef, credentialKey } from '@deepseek-ai/dsh-credentials'

// A Context stand-in carrying only what CredentialProvider touches.
function fakeCtx() {
  const events = []
  const ctx = {
    events: { dispatch: (_kind, args) => { events.push(args); return [] } },
    logger: { warn: () => {} },
    get: () => undefined, set: () => {}, provide: () => {}, on: () => () => {}, effect: () => {},
    [Symbol.for('cordis.shadow')]: {},
  }
  return { ctx, events }
}

test('inner: keyring available in the private session', () => {
  assert.equal(keyringAvailable(), true)
})

test('inner: refs, env fallback, records', async () => {
  const { ctx } = fakeCtx()
  let p
  try { p = new KeyringCredentialProvider(ctx, { bin: 'secret-tool' }) } catch (e) {
    // Service construction needs a real Context; fall back to the prototype with own fields.
    p = Object.create(KeyringCredentialProvider.prototype)
    Object.assign(p, { ctx, config: { bin: 'secret-tool' }, locks: new Map(), recordKind: recordKind() })
    const { SecretTool } = await import('../src/keyring.js')
    p.store = new SecretTool()
  }
  const ref = credentialRef('DSH_LINUX_TEST_KEY')
  assert.equal(await p.resolve(ref), undefined)
  process.env.DSH_LINUX_TEST_KEY = 'from-env'
  assert.deepEqual(await p.resolve(ref), { value: 'from-env', source: 'env' })
  await p.set(ref, 'sk-test-1234567890abcdef')
  assert.deepEqual(await p.resolve(ref), { value: 'sk-test-1234567890abcdef', source: 'keyring' })
  const info = await p.describe(ref)
  assert.equal(info.source, 'keyring')
  assert.ok(!info.masked.includes('567890ab'))
  await p.unset(ref)
  assert.equal((await p.resolve(ref)).source, 'env')
  delete process.env.DSH_LINUX_TEST_KEY

  const key = credentialKey('mcp-client', 'notion')
  assert.equal(await p.readRecord(key), undefined)
  await p.modifyRecord(key, async (cur) => { assert.equal(cur, undefined); return { kind: 'grant', payload: { access: 'a', refresh: 'r' } } })
  assert.deepEqual(await p.readRecord(key), { kind: 'grant', payload: { access: 'a', refresh: 'r' } })
  await p.modifyRecord(key, async (cur) => ({ ...cur, payload: { ...cur.payload, access: 'b' } }))
  assert.equal((await p.readRecord(key)).payload.access, 'b')
  assert.deepEqual((await p.listRecords()).map((r) => r.key), ['mcp-client/notion'])
  await assert.rejects(p.modifyRecord(key, async () => ({ kind: 'nope' })), /malformed/)

  // The official app on the same keyring: it sees the API keys, but not our sign-ins.
  const official = Object.create(p, { recordKind: { value: recordKind('44.0.0') } })
  await p.set(ref, 'sk-shared-1234567890')
  assert.equal((await official.resolve(ref)).value, 'sk-shared-1234567890')
  await p.unset(ref)
  assert.deepEqual(await official.listRecords(), [])
  await official.modifyRecord(key, async (cur) => { assert.equal(cur, undefined); return { kind: 'grant', payload: { access: 'official' } } })
  assert.equal((await p.readRecord(key)).payload.access, 'b')
  await official.deleteRecord(key)
  assert.equal((await p.readRecord(key)).payload.access, 'b', 'signing out there leaves us signed in')
  await assert.rejects(p.set(ref, ''), /empty/)
  await p.deleteRecord(key)
  assert.equal(await p.readRecord(key), undefined)
})

test('inner: masking hides the middle', () => {
  assert.equal(maskCredential('short'), '•••••')
  const m = maskCredential('sk-abcdefghijklmnop')
  assert.ok(m.startsWith('sk-a') && m.endsWith('mnop') && m.includes('•'))
})
