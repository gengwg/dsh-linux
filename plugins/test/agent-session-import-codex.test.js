import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listCodexSessions, readCodexSession } from '../src/agent-session-import/codex.js'
import { discoverSessions, loadConversation, resolveSelections } from '../src/agent-session-import/sources.js'

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const time = (second) => `2026-01-01T00:00:${String(second).padStart(2, '0')}.000Z`
const row = (type, payload, second = 1) => ({ timestamp: time(second), type, payload })
const meta = (id = ID) => row('session_meta', { id, timestamp: time(0), cwd: '/tmp/project', originator: 'codex_cli_rs', cli_version: '0.153.4', source: 'cli', model_provider: 'openai' }, 0)
const prompt = (text = 'question', second = 1) => row('event_msg', { type: 'user_message', message: text, images: null, local_images: [], text_elements: [] }, second)
const response = (payload, second = 2) => row('response_item', payload, second)
const answer = (text = 'answer') => response({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })

function home(t) {
  const value = mkdtempSync(join(tmpdir(), 'codex-import-'))
  t.after(() => rmSync(value, { recursive: true, force: true }))
  return value
}
function put(home, id, rows, day = '2026/01/01') {
  const dir = join(home, '.codex/sessions', day)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `rollout-2026-01-01T00-00-00-${id}.jsonl`)
  writeFileSync(path, typeof rows === 'string' ? rows : `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
  return path
}
const missingOpenCode = async () => { const error = new Error('not installed'); error.code = 'ENOENT'; throw error }

test('discovery reads rollout metadata, sorts recent sessions, limits results and ignores links', async (t) => {
  const h = home(t)
  const older = put(h, ID, [meta(), prompt('first prompt'), answer()])
  put(h, OTHER_ID, [meta(OTHER_ID), prompt('other prompt'), answer()], '2026/01/02')
  utimesSync(older, new Date(1_000), new Date(1_000))
  writeFileSync(join(h, '.codex/sessions/2026/01/01/not-a-rollout.jsonl'), '{}\n')
  symlinkSync(older, join(h, '.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-33333333-3333-4333-8333-333333333333.jsonl'))
  const found = await listCodexSessions({ home: h })
  assert.deepEqual(found.map((session) => session.id), [OTHER_ID, ID])
  assert.deepEqual(found[1], { source: 'codex', id: ID, title: 'first prompt', cwd: '/tmp/project', updatedAt: 1_000 })
  assert.equal((await listCodexSessions({ home: h, limit: 1 })).length, 1)
})

test('real user events, assistant text, reasoning and function tools normalize without duplicating display events', async (t) => {
  const h = home(t)
  put(h, ID, [
    meta(),
    response({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>not a user turn</environment_context>' }] }),
    row('turn_context', { cwd: '/tmp/project', model: 'gpt-5.2-codex' }),
    prompt('## My request for Codex:\n\nfirst question'),
    response({ id: 'rs_1', type: 'reasoning', summary: [{ type: 'summary_text', text: 'considering' }], content: null, encrypted_content: null }),
    row('event_msg', { type: 'agent_reasoning', text: 'considering' }),
    response({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'before tool' }] }),
    row('event_msg', { type: 'agent_message', message: 'before tool' }),
    response({ id: 'fc_1', type: 'function_call', name: 'shell', arguments: '{"command":"pwd"}', call_id: 'call-1' }),
    response({ type: 'function_call_output', call_id: 'call-1', output: '{"output":"/tmp/project","metadata":{"exit_code":0}}' }, 3),
    answer('after tool'),
  ])
  const result = await readCodexSession({ home: h, id: ID })
  assert.equal(result.source, 'codex')
  assert.equal(result.title, 'first question')
  assert.equal(result.cwd, '/tmp/project')
  assert.equal(result.updatedAt, Date.parse(time(3)))
  assert.equal(result.turns.length, 1)
  assert.equal(result.turns[0].user, 'first question')
  assert.deepEqual(result.turns[0].assistant.slice(0, 2), [{ type: 'reasoning', text: 'considering' }, { type: 'text', text: 'before tool' }])
  const tool = result.turns[0].assistant.find((block) => block.text.includes('shell'))
  assert.match(tool.text, /Input:[\s\S]*command.*pwd/)
  assert.match(tool.text, /Output:[\s\S]*\/tmp\/project/)
  assert.match(result.turns[0].assistant.at(-1).text, /after tool/)
  assert.ok(!JSON.stringify(result.turns).includes('environment_context'))
})

test('custom tools and MCP lifecycle events are imported as text-only activity', async (t) => {
  const h = home(t)
  put(h, ID, [meta(), prompt(), response({ type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch', call_id: 'patch-1' }), response({ type: 'custom_tool_call_output', call_id: 'patch-1', output: 'Done!' }),
    row('event_msg', { type: 'mcp_tool_call_begin', call_id: 'mcp-1', invocation: { server: 'docs', tool: 'search', arguments: { q: 'x' } } }),
    row('event_msg', { type: 'mcp_tool_call_end', call_id: 'mcp-1', invocation: { server: 'docs', tool: 'search', arguments: { q: 'x' } }, result: { Ok: { content: [{ type: 'text', text: 'found' }], is_error: false } } })])
  const result = await readCodexSession({ home: h, id: ID })
  assert.match(result.turns[0].assistant[0].text, /apply_patch[\s\S]*Done!/)
  assert.match(result.turns[0].assistant[1].text, /docs\.search[\s\S]*found/)
})

test('malformed JSON and unterminated tails fail the whole session', async (t) => {
  const h = home(t)
  put(h, ID, '{not json}\n')
  await assert.rejects(readCodexSession({ home: h, id: ID }), /malformed JSON/)
  put(h, ID, JSON.stringify(meta()))
  await assert.rejects(readCodexSession({ home: h, id: ID }), /unterminated/)
})

test('unknown visible content and missing project directories fail closed', async (t) => {
  const h = home(t)
  put(h, ID, [meta(), prompt(), response({ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'no' }] })])
  await assert.rejects(readCodexSession({ home: h, id: ID }), /unsupported visible content: refusal/)
  put(h, ID, [meta(), row('event_msg', { type: 'user_message', message: 'question', images: ['https://example.com/image.png'] })])
  await assert.rejects(readCodexSession({ home: h, id: ID }), /unsupported visible content: user attachment/)
  put(h, ID, [row('session_meta', { id: ID, cwd: 'relative' }), prompt()])
  await assert.rejects(readCodexSession({ home: h, id: ID }), /project directory/)
})

test('duplicate thread IDs resolve to the newest copy without hiding other sessions', async (t) => {
  const h = home(t)
  const older = put(h, ID, [meta(), prompt('first copy'), answer()])
  const newer = put(h, ID, [row('session_meta', { id: ID, cwd: '/tmp/conflict' }), prompt('conflicting'), answer()], '2026/01/02')
  utimesSync(older, new Date(1_000), new Date(1_000))
  utimesSync(newer, new Date(2_000), new Date(2_000))
  const listed = await listCodexSessions({ home: h })
  assert.equal(listed.length, 1)
  assert.equal(listed[0].cwd, '/tmp/conflict')
  const result = await readCodexSession({ home: h, id: ID })
  assert.equal(result.cwd, '/tmp/conflict')
  assert.equal(result.turns[0].user, 'conflicting')
})

test('a forked source session_meta is ignored instead of replacing the thread identity', async (t) => {
  const h = home(t)
  put(h, ID, [meta(), meta(OTHER_ID), prompt(), answer()])
  assert.equal((await readCodexSession({ home: h, id: ID })).id, ID)
  assert.equal((await listCodexSessions({ home: h }))[0].id, ID)
})

test('symlinks and oversized streams are refused and the stream closes', async (t) => {
  const h = home(t)
  const path = put(h, ID, [meta(), prompt()])
  const link = join(h, '.codex/sessions/2026/01/01/link.jsonl')
  symlinkSync(path, link)
  await assert.rejects(readCodexSession({ home: h, id: ID, io: { lstat: async () => ({ isFile: () => false, isSymbolicLink: () => true }) } }), /regular file/)
  let closed = false
  const io = {
    stat: async () => ({ size: 0, mtimeMs: 0 }),
    createReadStream: () => (async function* () { try { yield 'x'.repeat(64 * 1024 * 1024 + 1) } finally { closed = true } })(),
  }
  await assert.rejects(readCodexSession({ home: h, id: ID, io }), /too large/)
  assert.equal(closed, true)
})

test('a rollout that changes during reading is quarantined', async (t) => {
  const h = home(t)
  const path = put(h, ID, [meta(), prompt(), answer()])
  let calls = 0
  const { stat } = await import('node:fs/promises')
  const io = { stat: async (...args) => { if (++calls === 2) writeFileSync(path, `${JSON.stringify(meta())}\n`); return stat(...args) } }
  await assert.rejects(readCodexSession({ home: h, id: ID, io }), /changed during import/)
})

test('CODEX_HOME registers discovery, fresh selection and conversation loading', async (t) => {
  const h = home(t)
  put(h, ID, [meta(), prompt(), answer()])
  const env = { HOME: h, CODEX_HOME: join(h, '.codex') }
  const found = await discoverSessions({ env, exec: missingOpenCode })
  assert.equal(found.sessions[0].source, 'codex')
  const selected = await resolveSelections({ env, exec: missingOpenCode, selections: [{ source: 'codex', id: ID }] })
  assert.equal(selected[0].cwd, '/tmp/project')
  assert.equal((await loadConversation({ env, selection: selected[0] })).turns[0].user, 'question')
})

test('paginated item_completed history preserves time and imports user, reasoning and tools once', async (t) => {
  const h = home(t)
  put(h, ID, [
    row('session_meta', { id: ID, cwd: '/tmp/project', history_mode: 'paginated' }, 0),
    row('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: 'user-1', content: [{ type: 'text', text: 'new question', text_elements: [] }] } }, 1),
    row('event_msg', { type: 'item_completed', item: { type: 'Reasoning', id: 'reason-1', summary_text: ['summary'], raw_content: [] } }, 2),
    row('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', id: 'message-1', content: [{ type: 'text', text: 'new answer' }] } }, 3),
    row('event_msg', { type: 'item_completed', item: { type: 'CommandExecution', id: 'command-1', command: ['pwd'], cwd: '/tmp/project', status: 'completed', aggregated_output: '/tmp/project', exit_code: 0 } }, 4),
  ])
  const result = await readCodexSession({ home: h, id: ID })
  assert.equal(result.turns[0].time, Date.parse(time(1)))
  assert.equal(result.turns[0].user, 'new question')
  assert.deepEqual(result.turns[0].assistant.slice(0, 2), [{ type: 'reasoning', text: 'summary' }, { type: 'text', text: 'new answer' }])
  assert.match(result.turns[0].assistant[2].text, /shell[\s\S]*\/tmp\/project/)
  assert.equal((await listCodexSessions({ home: h }))[0].title, 'new question')
})

test('unknown event payloads and over 50000 records are refused', async (t) => {
  const h = home(t)
  put(h, ID, [meta(), prompt(), row('event_msg', { type: 'future_visible_event', text: 'cannot ignore' })])
  await assert.rejects(readCodexSession({ home: h, id: ID }), /unsupported visible content: future_visible_event/)
  put(h, ID, [meta(), prompt(), ...Array.from({ length: 50_001 }, () => row('turn_context', { cwd: '/tmp/project', model: 'gpt' }))])
  await assert.rejects(readCodexSession({ home: h, id: ID }), /too many records/)
})

test('legacy event-only reasoning and local shell output remain importable', async (t) => {
  const h = home(t)
  put(h, ID, [
    meta(), prompt('old question'),
    row('event_msg', { type: 'agent_reasoning', text: 'old reasoning' }, 2),
    row('event_msg', { type: 'agent_message', message: 'old answer' }, 3),
    response({ type: 'local_shell_call', id: 'shell-1', call_id: 'shell-1', status: 'completed', action: { type: 'exec', command: ['pwd'] } }, 4),
    response({ type: 'function_call_output', call_id: 'shell-1', output: '/tmp/project' }, 5),
  ])
  const result = await readCodexSession({ home: h, id: ID })
  assert.deepEqual(result.turns[0].assistant.slice(0, 2), [{ type: 'reasoning', text: 'old reasoning' }, { type: 'text', text: 'old answer' }])
  assert.match(result.turns[0].assistant[2].text, /local_shell[\s\S]*\/tmp\/project/)
})

test('duplicate rollouts resolve deterministically to the newest file', async (t) => {
  const h = home(t)
  const older = put(h, ID, [meta(), prompt('older content'), answer()])
  const duplicate = join(h, '.codex/sessions/2026/01/02')
  mkdirSync(duplicate, { recursive: true })
  const newer = join(duplicate, `rollout-2026-01-01T00-00-00-${ID}.jsonl`)
  writeFileSync(newer, `${[meta(), prompt('newer content'), answer()].map(JSON.stringify).join('\n')}\n`)
  utimesSync(older, new Date(1_000), new Date(1_000))
  utimesSync(newer, new Date(2_000), new Date(2_000))
  assert.equal((await listCodexSessions({ home: h })).length, 1)
  assert.equal((await listCodexSessions({ home: h }))[0].title, 'newer content')
  assert.equal((await readCodexSession({ home: h, id: ID })).turns[0].user, 'newer content')
  // Equal mtimes still pick one file deterministically by path.
  utimesSync(newer, new Date(1_000), new Date(1_000))
  assert.equal((await readCodexSession({ home: h, id: ID })).turns[0].user, 'newer content')
})

test('modern paginated rollouts import response_item and item_completed copies once', async (t) => {
  const h = home(t)
  const item = (payload, second) => row('event_msg', { type: 'item_completed', item: payload }, second)
  put(h, ID, [
    row('session_meta', { id: ID, cwd: '/tmp/project', history_mode: 'paginated' }, 0),
    item({ type: 'UserMessage', id: 'user-1', content: [{ type: 'text', text: 'modern question', text_elements: [] }] }, 1),
    response({ id: 'r1', type: 'reasoning', summary: [{ type: 'summary_text', text: 'plan' }], content: null, encrypted_content: null }, 2),
    item({ type: 'Reasoning', id: 'r1', summary_text: ['plan'], raw_content: [] }, 2),
    response({ id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'modern answer' }] }, 3),
    item({ type: 'AgentMessage', id: 'm1', content: [{ type: 'text', text: 'modern answer' }] }, 3),
    response({ id: 'fc1', type: 'function_call', name: 'shell', arguments: '{"command":["ls"]}', call_id: 'call-1' }, 4),
    response({ type: 'function_call_output', call_id: 'call-1', output: '{"output":"x","metadata":{"exit_code":0}}' }, 4),
    item({ type: 'CommandExecution', id: 'call-1', command: ['ls'], cwd: '/tmp/project', status: 'completed', aggregated_output: 'x', exit_code: 0 }, 4),
    response({ id: 'ct1', type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch', call_id: 'patch-1' }, 5),
    response({ type: 'custom_tool_call_output', call_id: 'patch-1', output: 'Done!' }, 5),
    item({ type: 'FileChange', id: 'patch-1', changes: { '/tmp/project/a.js': { type: 'update', unified_diff: '@@' } }, status: 'completed', stdout: '', stderr: '' }, 5),
    item({ type: 'ImageView', id: 'view-1', path: '/tmp/project/a.png' }, 6),
    item({ type: 'EnteredReviewMode', id: 'review-1', target: { type: 'uncommittedChanges' }, user_facing_hint: '' }, 6),
  ])
  const result = await readCodexSession({ home: h, id: ID })
  assert.equal(result.turns.length, 1)
  assert.equal(result.title, 'modern question')
  assert.equal(result.turns[0].user, 'modern question')
  const blocks = result.turns[0].assistant
  assert.equal(blocks.filter((block) => block.type === 'reasoning').length, 1)
  assert.equal(blocks.filter((block) => block.type === 'text' && block.text === 'modern answer').length, 1)
  const shells = blocks.filter((block) => block.type === 'text' && block.text.includes('shell'))
  assert.equal(shells.length, 1, 'shell activity was imported twice')
  assert.match(shells[0].text, /Output:[\s\S]*"output":"x"/)
  const patches = blocks.filter((block) => block.type === 'text' && block.text.includes('apply_patch'))
  assert.equal(patches.length, 1, 'apply_patch was imported twice')
  assert.match(patches[0].text, /Done!/)
})

test('compaction summaries carry into the next prompt and trailing ones warn', async (t) => {
  const h = home(t)
  const item = (payload, second) => row('event_msg', { type: 'item_completed', item: payload }, second)
  put(h, ID, [
    row('session_meta', { id: ID, cwd: '/tmp/project', history_mode: 'paginated' }, 0),
    item({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'first question' }] }, 1),
    item({ type: 'AgentMessage', id: 'a1', content: [{ type: 'text', text: 'first answer' }] }, 2),
    row('compacted', { message: 'COMPACT-SUMMARY-CANARY', replacement_history: [] }, 3),
    item({ type: 'UserMessage', id: 'u2', content: [{ type: 'text', text: 'second question' }] }, 4),
    item({ type: 'AgentMessage', id: 'a2', content: [{ type: 'text', text: 'second answer' }] }, 5),
  ])
  const result = await readCodexSession({ home: h, id: ID })
  assert.equal(result.turns.length, 2)
  assert.equal(result.turns[0].user, 'first question')
  assert.match(result.turns[1].user, /COMPACT-SUMMARY-CANARY[\s\S]*second question/)
  assert.equal(result.title, 'first question')
  assert.deepEqual(result.warnings, [])
  put(h, ID, [
    row('session_meta', { id: ID, cwd: '/tmp/project', history_mode: 'paginated' }, 0),
    item({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'only question' }] }, 1),
    item({ type: 'AgentMessage', id: 'a1', content: [{ type: 'text', text: 'only answer' }] }, 2),
    row('compacted', { message: 'TRAILING-SUMMARY', replacement_history: [] }, 3),
  ])
  const trailing = await readCodexSession({ home: h, id: ID })
  assert.ok(trailing.warnings.some((warning) => /trailing compact summary/.test(warning)))
})

test('modern metadata records, legacy duplicates and tool image output do not fail import', async (t) => {
  const h = home(t)
  const item = (payload, second) => row('event_msg', { type: 'item_completed', item: payload }, second)
  put(h, ID, [
    row('session_meta', { id: ID, cwd: '/tmp/project', history_mode: 'paginated' }, 0),
    item({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'question' }] }, 1),
    response({ type: 'additional_tools', role: 'system', tools: [] }, 2),
    response({ type: 'configuration_update', reasoning: { effort: 'high' } }, 2),
    response({ type: 'image_generation_call', id: 'img-1', status: 'completed', result: '' }, 2),
    row('event_msg', { type: 'raw_response_completed', guardian: {}, response: {} }, 2),
    response({ type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'https://example.com/x.png' }] }, 2),
    item({ type: 'ImageGeneration', id: 'img-2', status: 'completed', result: '' }, 2),
    item({ type: 'Extension', kind: 'clock.sleep', id: 'sleep-1', durationMs: 1000 }, 2),
    item({ type: 'HookPrompt', id: 'hook-1', fragments: [] }, 2),
    item({ type: 'CollabAgentToolCall', id: 'collab-1', tool: 'spawn_agent', status: 'completed' }, 2),
    item({ type: 'Plan', id: 'plan-1', text: 'step 1' }, 2),
    item({ type: 'FunctionCallOutput', id: 'out-1', name: 'shell', output: 'x' }, 2),
    item({ type: 'ExitedReviewMode', id: 'review-2', review_output: null }, 2),
    response({ type: 'function_call', name: 'view_image', arguments: '{}', call_id: 'img-call' }, 3),
    response({ type: 'function_call_output', call_id: 'img-call', output: [{ type: 'input_text', text: 'caption' }, { type: 'input_image', image_url: 'https://example.com/x.png' }] }, 3),
    item({ type: 'AgentMessage', id: 'a1', content: [{ type: 'text', text: 'done' }] }, 3),
  ])
  const result = await readCodexSession({ home: h, id: ID })
  const activity = result.turns[0].assistant.find((block) => block.text?.includes('view_image'))
  assert.match(activity.text, /caption/)
  assert.match(activity.text, /\[image output omitted\]/)
  assert.match(result.turns[0].assistant.at(-1).text, /done/)
})

test('legacy patch, MCP and search display events do not duplicate response items', async (t) => {
  const h = home(t)
  put(h, ID, [
    meta(),
    prompt('legacy question'),
    response({ id: 'ct1', type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch', call_id: 'patch-1' }, 2),
    response({ type: 'custom_tool_call_output', call_id: 'patch-1', output: 'Done!' }, 2),
    row('event_msg', { type: 'patch_apply_end', call_id: 'patch-1', stdout: '', stderr: '' }, 2),
    response({ id: 'ws1', type: 'web_search_call', status: 'completed', action: { type: 'search', query: 'q' } }, 3),
    row('event_msg', { type: 'web_search_end', call_id: 'ws1', query: 'q', action: { type: 'search', query: 'q' } }, 3),
    response({ type: 'function_call', name: 'mcp__docs__search', arguments: '{"q":"x"}', call_id: 'mcp-1' }, 4),
    response({ type: 'function_call_output', call_id: 'mcp-1', output: '{"content":"found"}' }, 4),
    row('event_msg', { type: 'mcp_tool_call_end', call_id: 'mcp-1', invocation: { server: 'docs', tool: 'search', arguments: { q: 'x' } }, result: { Ok: { content: [{ type: 'text', text: 'found' }], is_error: false } } }, 4),
    item_completed_answer('done'),
  ])
  const result = await readCodexSession({ home: h, id: ID })
  const texts = result.turns[0].assistant.map((block) => block.text)
  assert.equal(texts.filter((text) => text.includes('apply_patch')).length, 1)
  assert.equal(texts.filter((text) => text.includes('web_search')).length, 1)
  assert.equal(texts.filter((text) => text.includes('mcp__docs__search')).length, 1)
  assert.match(result.turns[0].assistant.at(-1).text, /done/)
})

test('distinct items with identical text in one turn are kept; only legacy copies dedupe', async (t) => {
  const h = home(t)
  const item = (payload, second) => row('event_msg', { type: 'item_completed', item: payload }, second)
  put(h, ID, [
    row('session_meta', { id: ID, cwd: '/tmp/project', history_mode: 'paginated' }, 0),
    item({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'question' }] }, 1),
    response({ id: 'r1', type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking' }], content: null }, 2),
    response({ id: 'r2', type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking' }], content: null }, 2),
    response({ id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Part' }] }, 3),
    response({ id: 'm2', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Part' }] }, 3),
    row('event_msg', { type: 'agent_message', message: 'Part' }, 3),
    item({ type: 'AgentMessage', id: 'm2', content: [{ type: 'text', text: 'Part' }] }, 3),
    item({ type: 'AgentMessage', id: 'm3', content: [{ type: 'text', text: 'Part' }] }, 3),
  ])
  const result = await readCodexSession({ home: h, id: ID })
  const blocks = result.turns[0].assistant
  assert.equal(blocks.filter((block) => block.type === 'reasoning').length, 2)
  assert.equal(blocks.filter((block) => block.type === 'text' && block.text === 'Part').length, 3)
})

test('McpToolCall item results and errors import', async (t) => {
  const h = home(t)
  const item = (payload, second) => row('event_msg', { type: 'item_completed', item: payload }, second)
  put(h, ID, [
    row('session_meta', { id: ID, cwd: '/tmp/project', history_mode: 'paginated' }, 0),
    item({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'use mcp' }] }, 1),
    item({ type: 'McpToolCall', id: 'm1', server: 'docs', tool: 'search', arguments: { q: 'x' }, status: 'completed', result: { content: [{ type: 'text', text: 'MCP-OUTPUT-CANARY' }, { type: 'image', data: 'x', mimeType: 'image/png' }] } }, 2),
    item({ type: 'McpToolCall', id: 'm2', server: 'docs', tool: 'write', arguments: {}, status: 'failed', error: { message: 'MCP-ERROR-CANARY' } }, 3),
    item({ type: 'AgentMessage', id: 'a1', content: [{ type: 'text', text: 'done' }] }, 4),
  ])
  const result = await readCodexSession({ home: h, id: ID })
  const text = result.turns[0].assistant.map((block) => block.text).join('\n')
  assert.match(text, /MCP-OUTPUT-CANARY/)
  assert.match(text, /\[image output omitted\]/)
  assert.match(text, /MCP-ERROR-CANARY/)
})

function item_completed_answer(text) {
  return row('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', id: 'final-1', content: [{ type: 'text', text }] } }, 9)
}
