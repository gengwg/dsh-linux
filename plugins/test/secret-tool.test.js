import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SecretTool } from '../src/secret-tool.js'

test('a helper closing stdin early does not crash the process', async () => {
  const tool = new SecretTool({ bin: process.execPath })
  const result = await tool.run(['-e', 'process.stdin.once("data", () => process.exit(1))'], 'x'.repeat(1024 * 1024))
  assert.equal(result.code, 1)
})
