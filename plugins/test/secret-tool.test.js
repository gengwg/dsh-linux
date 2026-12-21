import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SecretTool } from '../src/secret-tool.js'

function fakeSecretTool(t, { code, stderr = '' }) {
  const dir = mkdtempSync(join(tmpdir(), 'secret-tool-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = join(dir, 'secret-tool')
  writeFileSync(bin, `#!${process.execPath}\n${stderr ? `console.error(${JSON.stringify(stderr)})\n` : ''}process.exit(${code})\n`, { mode: 0o755 })
  return new SecretTool({ bin })
}

test('clear is idempotent for a missing item but reports real keyring failures', async (t) => {
  await fakeSecretTool(t, { code: 1 }).clear('ref', 'MISSING')
  await assert.rejects(fakeSecretTool(t, { code: 1, stderr: 'keyring is locked' }).clear('ref', 'API_KEY'), /keyring is locked/)
  await assert.rejects(fakeSecretTool(t, { code: 2 }).clear('record', 'API_KEY'), /exit 2/)
})

test('a helper closing stdin early does not crash the process', async () => {
  const tool = new SecretTool({ bin: process.execPath })
  const result = await tool.run(['-e', 'process.stdin.once("data", () => process.exit(1))'], 'x'.repeat(1024 * 1024))
  assert.equal(result.code, 1)
})
