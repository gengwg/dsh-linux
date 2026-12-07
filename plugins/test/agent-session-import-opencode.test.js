import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listOpenCodeSessions, parseOpenCodeExport, readOpenCodeSession } from '../src/agent-session-import/opencode.js'
import { discoverSessions, loadConversation } from '../src/agent-session-import/sources.js'

const infoV2 = { id: 'ses_v2', title: 'V2 title', projectID: 'project', location: { directory: '/tmp/v2' }, model: { providerID: 'anthropic', modelID: 'claude' }, time: { created: 1_000, updated: 2_000 }, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }
const v2 = {
  info: infoV2,
  messages: [
    { type: 'user', text: 'first question', time: { created: 1_000 } },
    { type: 'assistant', agent: 'build', model: { providerID: 'anthropic', modelID: 'claude' }, content: [
      { type: 'reasoning', text: 'thinking' },
      { type: 'text', text: 'before tool' },
      { type: 'tool', id: 'tool-1', name: 'bash', state: { status: 'completed', input: { command: 'pwd' }, content: [{ type: 'text', text: '/tmp/v2' }] } },
      { type: 'text', text: 'after tool' },
      { type: 'tool', id: 'tool-pending', name: 'read', state: { status: 'running', input: { path: 'x' } } },
    ], time: { created: 1_100 } },
    { type: 'synthetic', text: 'internal' },
    { type: 'system', text: 'internal' },
    { type: 'skill', text: 'internal' },
    { type: 'model-switched', model: 'other' },
    { type: 'user', text: 'second question', time: { created: 1_200 } },
    { type: 'assistant', content: [{ type: 'tool', id: 'tool-2', name: 'edit', state: { status: 'error', input: { path: 'x' }, content: [{ type: 'text', text: 'PARTIAL-STDOUT' }], error: { message: 'denied' } } }], time: { created: 1_300 } },
  ],
}
const v1 = {
  info: { id: 'ses_v1', slug: 'old', title: 'V1 title', projectID: 'project', directory: '/tmp/v1', version: '1.19.6', time: { created: 3_000, updated: 4_000 } },
  messages: [
    { info: { role: 'user', id: 'u1', time: { created: 3_000 } }, parts: [{ type: 'text', text: 'legacy question' }] },
    { info: { role: 'assistant', id: 'a1', parentID: 'u1', providerID: 'anthropic', modelID: 'claude', path: { cwd: '/tmp/v1', root: '/tmp/v1' }, time: { created: 3_100 } }, parts: [
      { type: 'reasoning', text: 'legacy thinking' },
      { type: 'text', text: 'legacy answer' },
      { type: 'tool', callID: 'call-1', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'ok' } },
      { type: 'tool', callID: 'call-2', tool: 'write', state: { status: 'error', input: { path: 'x' }, error: 'denied' } },
    ] },
  ],
}

test('V2 direct messages preserve text, reasoning and bounded read-only tool context', () => {
  const result = parseOpenCodeExport(v2)
  assert.equal(result.source, 'opencode')
  assert.equal(result.id, 'ses_v2')
  assert.equal(result.cwd, '/tmp/v2')
  assert.equal(result.title, 'V2 title')
  assert.equal(result.turns.length, 2)
  assert.deepEqual(result.turns[0].assistant[0], { type: 'reasoning', text: 'thinking' })
  const tool = result.turns[0].assistant.find((block) => block.text.includes('tool-1') || block.text.includes('bash'))
  assert.match(tool.text, /Input:[\s\S]*command.*pwd/)
  assert.match(tool.text, /Output:[\s\S]*\/tmp\/v2/)
  assert.ok(result.turns[0].assistant.some((block) => block.text.includes('status: running')))
  assert.match(result.warnings.join('\n'), /unfinished tool/)
  assert.ok(!JSON.stringify(result.turns).includes('internal'))
  assert.ok(!JSON.stringify(result).includes('providerID'))
  assert.match(result.turns[1].assistant[0].text, /denied/)
  assert.match(result.turns[1].assistant[0].text, /PARTIAL-STDOUT/)
})

test('V1 info/parts messages convert without retaining the source model', () => {
  const result = parseOpenCodeExport(v1)
  assert.equal(result.cwd, '/tmp/v1')
  assert.equal(result.turns.length, 1)
  assert.deepEqual(result.turns[0].assistant[0], { type: 'reasoning', text: 'legacy thinking' })
  assert.ok(result.turns[0].assistant.some((block) => block.text.includes('status: completed')))
  assert.ok(result.turns[0].assistant.some((block) => block.text.includes('status: error')))
  assert.ok(!JSON.stringify(result).includes('providerID'))
  assert.ok(!JSON.stringify(result).includes('modelID'))
})

test('empty, ambiguous and unknown visible exports fail closed', () => {
  assert.throws(() => parseOpenCodeExport({ info: infoV2, messages: [] }), /no user turns/)
  assert.throws(() => parseOpenCodeExport({ info: {}, messages: [{}] }), /unsupported OpenCode export/)
  assert.throws(() => parseOpenCodeExport({ ...v2, messages: [{ type: 'user', text: 'q' }, { type: 'assistant', content: [{ type: 'mystery' }] }] }), /unsupported visible content: mystery/)
  assert.throws(() => parseOpenCodeExport({ ...v2, info: { ...infoV2, location: { directory: 'relative' } } }), /project directory/)
})

test('current discovery uses the public all-projects operation and accepts wrapped rows', async () => {
  const calls = []
  const exec = async (args) => {
    calls.push(args)
    return { stdout: JSON.stringify({ data: [{ id: 'ses_v2', title: 'V2 title', location: { directory: '/tmp/v2' }, time: { created: 1_000, updated: 2_000 } }], cursor: {} }), stderr: '' }
  }
  const found = await listOpenCodeSessions({ env: {}, limit: 50, exec })
  assert.deepEqual(found, [{ source: 'opencode', id: 'ses_v2', title: 'V2 title', cwd: '/tmp/v2', updatedAt: 2_000 }])
  assert.deepEqual(calls[0], ['--standalone', 'api', 'get', '/api/session', '--param', 'limit=50', '--param', 'parentID=null'])
})

test('V1 JSON-index fallback is used only when the API operation is unavailable', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'opencode-import-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, '.local/share/opencode/storage/session/project')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'ses_v1.json'), JSON.stringify(v1.info))
  const exec = async () => { throw new Error('unknown command: api') }
  const found = await listOpenCodeSessions({ env: { HOME: home }, exec })
  assert.deepEqual(found, [{ source: 'opencode', id: 'ses_v1', title: 'V1 title', cwd: '/tmp/v1', updatedAt: 4_000 }])
})

test('export uses V2 capability detection and shared dispatch', async () => {
  const calls = []
  const exec = async (args) => {
    calls.push(args)
    if (args.join(' ') === 'session export --help') return { stdout: 'export help', stderr: '' }
    if (args.join(' ') === 'session export ses_v2') return { stdout: JSON.stringify(v2), stderr: '' }
    throw new Error(`unexpected ${args.join(' ')}`)
  }
  const result = await readOpenCodeSession({ env: {}, id: 'ses_v2', exec })
  assert.equal(result.turns.length, 2)
  const loaded = await loadConversation({ env: {}, selection: { source: 'opencode', id: 'ses_v2' }, exec })
  assert.equal(loaded.id, 'ses_v2')
  assert.deepEqual(calls.filter((args) => args.at(-1) === 'ses_v2').map((args) => args[0]), ['session', 'session'])
})

test('legacy export is a capability fallback, never an operational-error retry', async () => {
  const calls = []
  const exec = async (args) => {
    calls.push(args)
    if (args.join(' ') === 'session export --help') throw new Error('unknown subcommand export')
    if (args.join(' ') === 'export ses_v1') return { stdout: JSON.stringify(v1), stderr: 'Exporting session\n' }
    throw new Error(`unexpected ${args.join(' ')}`)
  }
  assert.equal((await readOpenCodeSession({ env: {}, id: 'ses_v1', exec })).id, 'ses_v1')
  const failing = async (args) => {
    if (args.join(' ') === 'session export --help') return { stdout: 'help', stderr: '' }
    if (args.join(' ') === 'session export ses_v2') throw new Error('session not found')
    throw new Error('legacy command must not run')
  }
  await assert.rejects(readOpenCodeSession({ env: {}, id: 'ses_v2', exec: failing }), /session not found/)
})

test('aggregate discovery includes OpenCode summaries', async () => {
  const home = mkdtempSync(join(tmpdir(), 'opencode-empty-home-'))
  try {
    const exec = async () => ({ stdout: JSON.stringify([{ id: 'ses_v2', title: 'V2 title', directory: '/tmp/v2', updated: 2_000 }]), stderr: '' })
    const result = await discoverSessions({ env: { HOME: home }, exec })
    assert.equal(result.sessions[0].source, 'opencode')
  } finally { rmSync(home, { recursive: true, force: true }) }
})
