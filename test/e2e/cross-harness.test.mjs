// The memory dsh writes is readable from another harness. dsh saves a memory
// through Engram; then the real opencode CLI, configured the way `engram setup
// opencode` configures it, finds that memory through its own MCP connection.
// Skips when opencode is not installed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync, spawn } from 'node:child_process'
import { startMockLlm } from '../support/mock-llm.mjs'
import { makeHome, runDsh, mockProviderPatch, vendorEngram } from '../support/dsh-env.mjs'

const opencode = spawnSync('sh', ['-c', 'command -v opencode'], { encoding: 'utf8' }).stdout.trim()

function run(cmd, args, opts) {
  return new Promise((res) => {
    const c = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    c.stdout.on('data', (d) => { out += d })
    c.stderr.on('data', (d) => { out += d })
    const t = setTimeout(() => c.kill('SIGKILL'), opts.timeoutMs ?? 180_000)
    c.on('close', (code) => { clearTimeout(t); res({ code, out }) })
  })
}

test('memory written in dsh is found from opencode', { skip: !opencode && 'opencode not installed' }, async () => {
  const canary = 'XH-CANARY-7: releases are cut on Tuesdays'
  const llm = await startMockLlm({ rules: [
    { when: 'remember the release day', reply: { tool: 'mcp__memory__mem_save', args: { title: 'Release day', content: canary, type: 'decision' } } },
    { when: 'Memory saved', reply: { text: 'SAVED' } },
    // opencode names MCP tools <server>_<tool>.
    { when: 'when do we release', reply: { tool: 'engram_mem_search', args: { query: 'releases Tuesdays', all_projects: true } } },
    { when: 'XH-CANARY-7', reply: { text: 'OPENCODE-RECALLED' } },
  ] })
  const h = makeHome({ bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-linux-bundle'], patch: mockProviderPatch(llm.url), files: { 'proj/.git/HEAD': 'ref: refs/heads/main\n' } })
  try {
    const saved = await runDsh(h, ['remember the release day'], { cwd: join(h.home, 'proj'), env: { DSH_LINUX_ENGRAM: vendorEngram } })
    assert.match(saved.stdout, /SAVED/, saved.stderr)

    // opencode config as `engram setup opencode` writes it, plus the scripted model.
    const cfgDir = join(h.home, '.config/opencode')
    mkdirSync(cfgDir, { recursive: true })
    writeFileSync(join(cfgDir, 'opencode.json'), JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      mcp: { engram: { type: 'local', command: [vendorEngram, 'mcp', '--tools=agent'], enabled: true, environment: { ENGRAM_NO_UPDATE_CHECK: '1' } } },
      provider: { mock: { npm: '@ai-sdk/openai-compatible', name: 'Mock', options: { baseURL: llm.url, apiKey: 'mock' }, models: { 'mock-model': { name: 'Mock' } } } },
      model: 'mock/mock-model',
      autoupdate: false,
      share: 'disabled',
    }))
    const r = await run(opencode, ['run', '--model', 'mock/mock-model', 'when do we release'], {
      cwd: join(h.home, 'proj'), env: { ...h.env(), OPENCODE_DISABLE_AUTOUPDATE: '1' }, timeoutMs: 240_000,
    })
    assert.match(r.out, /OPENCODE-RECALLED/, `opencode did not recall the dsh memory:\n${r.out.slice(-2000)}`)
  } finally {
    await llm.close()
    h.cleanup()
  }
})
