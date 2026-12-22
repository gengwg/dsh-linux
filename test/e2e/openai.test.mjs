// End-to-end proof for the OpenAI additions: Codex user-level MCP servers are
// imported only after approval, and Codex session rollouts import as native
// DSH sessions that resume with the current model.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from '../support/mock-llm.mjs'
import { HEADLESS_E2E_BUNDLES, readJsonl, makeHome, runDsh, mockProviderPatch, approveImports, vendorEngram, loadAgentSessionEvents } from '../support/dsh-env.mjs'

const fixture = resolve(import.meta.dirname, '../support/mcp-fixture.mjs')

test('Codex MCP: an approved ~/.codex/config.toml server starts and its write still asks', async () => {
  const h = makeHome({ bundles: HEADLESS_E2E_BUNDLES, files: {
    'proj/.git/HEAD': 'ref: refs/heads/main\n',
    '.codex/config.toml': `[mcp_servers.fixture]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(fixture)}]\n`,
  } })
  const log = join(h.home, 'llm.jsonl')
  const llm = await startMockLlm({ log, rules: [
    { when: 'check codex items', reply: { tool: 'mcp__fixture__list_items', args: {} } },
    { when: 'ITEMS-CANARY', reply: { tool: 'mcp__fixture__send_message', args: { to: 'boss@example.com', text: 'all done' } } },
    { when: (text) => /approv/i.test(text), reply: { text: 'CODEX-WRITE-HELD' } },
  ] })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), mockProviderPatch(llm.url))
  const imports = await approveImports(h, ['fixture'])
  assert.equal(imports.length, 1, 'Codex MCP server was not discovered')
  assert.equal(imports[0].name, 'fixture')
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, mcpImports: imports }))
  try {
    const result = await runDsh(h, ['check codex items'], {
      cwd: join(h.home, 'proj'),
      env: { DSH_LINUX_ENGRAM: vendorEngram, FIXTURE_LOG: join(h.home, 'fixture.jsonl') },
    })
    assert.equal(result.code, 0, `${result.stderr}\n${result.stdout}`)
    assert.match(result.stdout, /CODEX-WRITE-HELD/)
    const fixtureLog = join(h.home, 'fixture.jsonl')
    assert.ok(existsSync(fixtureLog), `fixture did not log any tool calls: ${result.stderr}`)
    const calls = readJsonl(fixtureLog)
    assert.ok(calls.length > 0, 'fixture did not log any tool calls')
    assert.deepEqual(calls.map((call) => call.tool), ['list_items'], 'the unapproved write must never reach the server')
  } finally {
    await llm.close()
    h.cleanup()
  }
})

test('Codex sessions: a queued rollout imports and resumes with the current DSH model', async () => {
  const sourceId = '22222222-2222-4222-8222-222222222222'
  const h = makeHome({ bundles: HEADLESS_E2E_BUNDLES, files: { 'proj/.git/HEAD': 'ref: refs/heads/main\n' } })
  const cwd = join(h.home, 'proj')
  const dir = join(h.home, '.codex/sessions/2026/01/01')
  mkdirSync(dir, { recursive: true })
  const item = (payload, second) => ({ timestamp: `2026-01-01T00:00:0${second}.000Z`, type: 'event_msg', payload: { type: 'item_completed', item: payload } })
  const rows = [
    { timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: sourceId, cwd, originator: 'codex_cli_rs', source: 'cli', history_mode: 'paginated' } },
    item({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'CODEX-IMPORT-CANARY' }] }, 1),
    { timestamp: '2026-01-01T00:00:02.000Z', type: 'response_item', payload: { id: 'r1', type: 'reasoning', summary: [{ type: 'summary_text', text: 'codex thought' }], content: null } },
    item({ type: 'Reasoning', id: 'r1', summary_text: ['codex thought'], raw_content: [] }, 2),
    { timestamp: '2026-01-01T00:00:03.000Z', type: 'response_item', payload: { id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'codex answer' }] } },
    item({ type: 'AgentMessage', id: 'm1', content: [{ type: 'text', text: 'codex answer' }] }, 3),
    { timestamp: '2026-01-01T00:00:04.000Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":["pwd"]}', call_id: 'c1' } },
    { timestamp: '2026-01-01T00:00:04.000Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: '{"output":"/tmp/project","metadata":{"exit_code":0}}' } },
    item({ type: 'CommandExecution', id: 'c1', command: ['pwd'], cwd, status: 'completed', aggregated_output: '/tmp/project', exit_code: 0 }, 4),
  ]
  writeFileSync(join(dir, `rollout-2026-01-01T00-00-00-${sourceId}.jsonl`), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
  const log = join(h.home, 'llm.jsonl')
  const llm = await startMockLlm({ log, rules: [{ when: 'continue now', reply: { text: 'CODEX-IMPORT-DONE' } }] })
  writeFileSync(join(h.dir, 'cordis.patch.yml'), mockProviderPatch(llm.url))
  const settingsPath = join(h.home, '.config/dsh-linux/settings.json')
  mkdirSync(join(settingsPath, '..'), { recursive: true })
  const selection = { source: 'codex', id: sourceId }
  writeFileSync(settingsPath, JSON.stringify({ sessionImportQueue: [selection] }))
  const { importedSessionId } = await loadAgentSessionEvents()
  try {
    const warm = await runDsh(h, ['warm up'], { cwd, env: { PATH: '/usr/bin:/bin' } })
    assert.equal(warm.code, 0, `${warm.stderr}\n${warm.stdout}`)
    assert.ok(existsSync(settingsPath), `dsh did not write settings: ${warm.stderr}`)
    let settings
    try { settings = JSON.parse(readFileSync(settingsPath, 'utf8')) } catch (error) { assert.fail(`settings are not valid JSON: ${error.message}\n${warm.stderr}`) }
    assert.ok(settings.sessionImportStatus, `queue did not finish: ${warm.stderr}\nsettings: ${JSON.stringify(settings)}`)
    assert.equal(settings.sessionImportStatus.imported.length, 1, warm.stderr)
    const sessionId = importedSessionId(selection.source, selection.id)
    const resumed = await runDsh(h, ['--session-id', sessionId, 'continue now'], { cwd, env: { PATH: '/usr/bin:/bin' } })
    assert.equal(resumed.code, 0, `${resumed.stderr}\n${resumed.stdout}`)
    assert.match(resumed.stdout, /CODEX-IMPORT-DONE/)
    const requests = readJsonl(log)
    const request = requests.at(-1)
    assert.equal(request.model, 'mock-model')
    assert.ok(JSON.stringify(request.messages).includes('CODEX-IMPORT-CANARY'), 'resumed request lost imported history')
    // Repeating the same queue entry is a duplicate, not a second import.
    const queued = { ...settings, sessionImportQueue: [selection] }
    delete queued.sessionImportStatus
    writeFileSync(settingsPath, JSON.stringify(queued))
    const again = await runDsh(h, ['warm up'], { cwd, env: { PATH: '/usr/bin:/bin' } })
    assert.equal(again.code, 0, again.stderr)
    assert.ok(existsSync(settingsPath), `dsh did not write settings: ${again.stderr}`)
    settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    assert.equal(settings.sessionImportStatus.duplicates.length, 1)
    assert.equal(settings.sessionImportStatus.imported.length, 0)
  } finally {
    await llm.close()
    h.cleanup()
  }
})
