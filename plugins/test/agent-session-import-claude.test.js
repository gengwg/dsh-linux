import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReadStream, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listClaudeSessions, readClaudeSession } from '../src/agent-session-import/claude-code.js'
import { discoverSessions, loadConversation, resolveSelections } from '../src/agent-session-import/sources.js'

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const time = (second) => `2026-01-01T00:00:${String(second).padStart(2, '0')}.000Z`
const user = (uuid, content, extra = {}) => ({ type: 'user', uuid, parentUuid: null, timestamp: time(1), cwd: '/tmp/project', message: { role: 'user', content }, ...extra })
const assistant = (uuid, content, extra = {}) => ({ type: 'assistant', uuid, parentUuid: null, timestamp: time(2), message: { id: 'message-1', role: 'assistant', content }, ...extra })

function home(t) {
  const value = mkdtempSync(join(tmpdir(), 'claude-import-'))
  t.after(() => rmSync(value, { recursive: true, force: true }))
  return value
}
function put(home, id, rows, project = 'project') {
  const dir = join(home, '.claude/projects', project)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${id}.jsonl`)
  writeFileSync(path, typeof rows === 'string' ? rows : `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
  return path
}

test('discovery uses transcript metadata, sorts recent files and ignores links and unrelated entries', async (t) => {
  const h = home(t)
  const older = put(h, ID, [{ type: 'summary', summary: 'Older title' }, user('u1', 'first prompt')])
  put(h, OTHER_ID, [{ type: 'summary', summary: 'Newer title' }, user('u1', 'other prompt')])
  utimesSync(older, new Date(1_000), new Date(1_000))
  writeFileSync(join(h, '.claude/projects/project/not-a-session.jsonl'), '{}\n')
  symlinkSync(older, join(h, '.claude/projects/project/33333333-3333-4333-8333-333333333333.jsonl'))
  mkdirSync(join(h, '.claude/projects/project', 'nested'))
  const found = await listClaudeSessions({ home: h })
  assert.deepEqual(found.map((session) => session.id), [OTHER_ID, ID])
  assert.deepEqual(found[1], {
    source: 'claude-code', id: ID, title: 'Older title', cwd: '/tmp/project', updatedAt: 1_000,
  })
  assert.equal((await listClaudeSessions({ home: h, limit: 1 })).length, 1)
})

test('discovery reads only as many transcripts as it returns, newest first', async (t) => {
  const h = home(t)
  const ids = [1, 2, 3, 4].map((n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`)
  for (const [i, id] of ids.entries()) {
    const path = put(h, id, i === 3 ? '{damaged}\n' : [user('u1', `prompt ${i}`)])
    utimesSync(path, new Date(1_000 * (i + 1)), new Date(1_000 * (i + 1)))
  }
  const read = []
  const io = { createReadStream: (path, options) => { read.push(path.split('/').at(-1).slice(0, 1)); return createReadStream(path, options) } }
  assert.deepEqual((await listClaudeSessions({ home: h, limit: 2, io })).map((session) => session.id), [ids[2], ids[1]])
  assert.deepEqual(read, ['4', '3', '2'], 'a damaged transcript does not use up the limit')
})

test('a session id in two project folders resolves to its newest copy and hides nothing', async (t) => {
  const h = home(t)
  const older = put(h, ID, [user('u1', 'old copy')], 'before-move')
  put(h, ID, [user('u1', 'new copy')], 'after-move')
  put(h, OTHER_ID, [user('u1', 'other prompt')])
  utimesSync(older, new Date(1_000), new Date(1_000))
  assert.deepEqual((await listClaudeSessions({ home: h })).map((session) => session.title).sort(), ['new copy', 'other prompt'])
  assert.equal((await readClaudeSession({ home: h, id: ID })).turns[0].user, 'new copy')
})

test('main-thread text, reasoning, tools and compaction become normalized turns without duplication', async (t) => {
  const h = home(t)
  const thinking = assistant('a1', [{ type: 'thinking', thinking: 'considering', signature: 'sig' }, { type: 'text', text: 'before tool' }])
  const rows = [
    { type: 'summary', summary: 'Synthetic title' },
    user('u1', 'first question'),
    thinking,
    thinking,
    assistant('a2', [{ type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'pwd' } }]),
    user('u2', [{ type: 'tool_result', tool_use_id: 'call-1', content: '/tmp/project' }]),
    assistant('a3', [{ type: 'text', text: 'after tool' }]),
    assistant('side', [{ type: 'text', text: 'child only' }], { isSidechain: true }),
    { type: 'system', subtype: 'compact_boundary', uuid: 'boundary', timestamp: time(3) },
    user('summary', 'condensed history', { isCompactSummary: true }),
    user('u3', 'second question'),
    assistant('a4', [{ type: 'text', text: 'second answer' }], { parentUuid: 'u3' }),
  ]
  put(h, ID, rows)
  const result = await readClaudeSession({ home: h, id: ID })
  assert.equal(result.title, 'Synthetic title')
  assert.equal(result.turns.length, 2)
  assert.deepEqual(result.turns[0].assistant.filter((block) => block.type === 'reasoning'), [{ type: 'reasoning', text: 'considering' }])
  assert.equal(result.turns[0].assistant.filter((block) => block.text === 'considering').length, 1)
  const tool = result.turns[0].assistant.find((block) => block.text.includes('call-1') || block.text.includes('Bash'))
  assert.match(tool.text, /Input:[\s\S]*command.*pwd/)
  assert.match(tool.text, /Output:[\s\S]*\/tmp\/project/)
  assert.ok(!JSON.stringify(result.turns).includes('child only'))
  assert.match(result.turns[1].user, /Imported compact summary[\s\S]*condensed history[\s\S]*second question/)
  assert.equal(result.turns[1].assistant[0].text, 'second answer')
})

test('a trailing compact summary is omitted with a warning instead of a fake turn', async (t) => {
  const h = home(t)
  put(h, ID, [user('u1', 'question'), assistant('a1', [{ type: 'text', text: 'answer' }]), user('summary', 'trailing summary', { isCompactSummary: true })])
  const result = await readClaudeSession({ home: h, id: ID })
  assert.equal(result.turns.length, 1)
  assert.match(result.warnings[0], /trailing compact summary/)
})

test('malformed JSON and unterminated tails fail the whole session', async (t) => {
  const h = home(t)
  put(h, ID, '{not json}\n')
  await assert.rejects(readClaudeSession({ home: h, id: ID }), /malformed JSON/)
  put(h, ID, JSON.stringify(user('u1', 'question')))
  await assert.rejects(readClaudeSession({ home: h, id: ID }), /unterminated/)
})

test('identical UUIDs dedup but conflicting UUID payloads fail closed', async (t) => {
  const h = home(t)
  put(h, ID, [user('same', 'one'), user('same', 'two')])
  await assert.rejects(readClaudeSession({ home: h, id: ID }), /conflicting duplicate UUID/)
})

test('unknown visible content and missing project directories are not silently dropped', async (t) => {
  const h = home(t)
  put(h, ID, [user('u1', [{ type: 'image', source: { type: 'base64', data: 'abc' } }])])
  await assert.rejects(readClaudeSession({ home: h, id: ID }), /unsupported visible content: image/)
  put(h, ID, [user('u1', 'question', { cwd: undefined })])
  await assert.rejects(readClaudeSession({ home: h, id: ID }), /project directory/)
})

test('a transcript that changes during reading is quarantined', async (t) => {
  const h = home(t)
  const path = put(h, ID, [user('u1', 'question'), assistant('a1', [{ type: 'text', text: 'answer' }])])
  let calls = 0
  const { stat } = await import('node:fs/promises')
  const io = {
    stat: async (...args) => {
      calls++
      if (calls === 2) writeFileSync(path, `${JSON.stringify(user('changed', 'changed question'))}\n`)
      return stat(...args)
    },
  }
  await assert.rejects(readClaudeSession({ home: h, id: ID, io }), /changed during import/)
})

test('streamed bytes are capped during iteration and the reader closes immediately', async (t) => {
  const h = home(t)
  put(h, ID, [user('u1', 'question')])
  let closed = false
  const io = {
    stat: async () => ({ size: 0, mtimeMs: 0 }),
    createReadStream: () => (async function* () {
      try { yield 'x'.repeat(64 * 1024 * 1024 + 1) } finally { closed = true }
    })(),
  }
  await assert.rejects(readClaudeSession({ home: h, id: ID, io }), /too large/)
  assert.equal(closed, true)
})

test('shared selection revalidates IDs and dispatches the Claude loader', async (t) => {
  const h = home(t)
  put(h, ID, [user('u1', 'question'), assistant('a1', [{ type: 'text', text: 'answer' }])])
  const env = { HOME: h }
  const exec = async () => { const error = new Error('not installed'); error.code = 'ENOENT'; throw error }
  const discovered = await discoverSessions({ env, exec })
  assert.equal(discovered.sessions.length, 1)
  const selected = await resolveSelections({ env, exec, selections: [{ source: 'claude-code', id: ID }] })
  assert.equal(selected[0].cwd, '/tmp/project')
  const loaded = await loadConversation({ env, selection: selected[0] })
  assert.equal(loaded.turns[0].user, 'question')
  await assert.rejects(resolveSelections({ env, exec, selections: [{ source: 'claude-code', id: OTHER_ID }] }), /no longer available/)
  await assert.rejects(resolveSelections({ env, exec, selections: [{ source: 'claude-code', id: ID }, { source: 'claude-code', id: ID }] }), /duplicate selection/)
  await assert.rejects(resolveSelections({ env, exec, selections: Array.from({ length: 101 }, (_, i) => ({ source: 'claude-code', id: String(i) })) }), /at most 100/)
})
