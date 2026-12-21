import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadClient, setup } from './harness.mjs'

const sidebar = [
  'workspace:w1', 'session:a', 'session:b', 'overflow:w1',
  'workspace:w2', 'session:c',
  'workspace:w3',
  'workspace:', 'session:d',
]
// Recency is deliberately the reverse of the sidebar: order bugs cannot pass.
const sessions = ['a', 'b', 'c', 'd'].map((id, index) => ({ id, updatedAt: index + 1 }))

test('declares its module name and services', () => {
  const { id, exports } = loadClient()
  assert.equal(id, 'dsh-session-nav')
  assert.equal(exports.name, 'dsh-session-nav')
  assert.deepEqual([...exports.inject].sort(), ['sessions', 'uiWorkspace', 'workspaces'])
})

test('Alt+Down and Alt+Up move through sessions in sidebar order', () => {
  const s = setup({ rows: sidebar, sessions, current: 'b' })
  assert.equal(s.press('ArrowDown'), true)
  assert.equal(s.press('ArrowUp'), true)
  assert.deepEqual(s.opened, [['session', 'c'], ['session', 'a']])
})

test('stops at either end and leaves the key alone there', () => {
  const top = setup({ rows: sidebar, sessions, current: 'a' })
  assert.equal(top.press('ArrowUp'), false)
  const bottom = setup({ rows: sidebar, sessions, current: 'd' })
  assert.equal(bottom.press('ArrowDown'), false)
  assert.deepEqual([...top.opened, ...bottom.opened], [])
})

test('ignores keys that are not plain Alt+Up/Down', () => {
  const s = setup({ rows: sidebar, sessions, current: 'b' })
  for (const opts of [{ alt: false }, { ctrl: true }, { meta: true }, { composing: true }, { prevented: true }, { inDialog: true }]) {
    s.press('ArrowDown', opts)
  }
  s.press('ArrowLeft')
  s.press('j')
  assert.deepEqual(s.opened, [])
})

test('an open menu blocks navigation even when focus stays on its trigger', () => {
  const s = setup({ rows: sidebar, sessions, current: 'b', menuOpen: true })
  assert.equal(s.press('ArrowDown'), false)
  assert.deepEqual(s.opened, [])
})

test('a synchronous navigation failure is contained and leaves the chord alone', (t) => {
  t.mock.method(console, 'warn', () => {})
  const s = setup({ rows: sidebar, sessions, current: 'b', failOpen: true })
  assert.equal(s.press('ArrowDown'), false)
  assert.deepEqual(s.opened, [])
  assert.equal(console.warn.mock.calls.length, 1)
})

test('from no current session, Alt+Down opens the first and Alt+Up the last', () => {
  const s = setup({ rows: sidebar, sessions })
  s.press('ArrowDown')
  s.press('ArrowUp')
  assert.deepEqual(s.opened, [['session', 'a'], ['session', 'd']])
})

test('without sidebar rows, falls back to recency and skips other blank sessions', () => {
  const s = setup({
    rows: [],
    sessions: [
      { id: 'old', updatedAt: 1 }, { id: 'new', updatedAt: 3 }, { id: 'mid', updatedAt: 2 },
      { id: 'sub', updatedAt: 4, origin: 'subagent' }, { id: 'empty', updatedAt: 5, blank: true },
    ],
    current: 'new',
  })
  s.press('ArrowDown')
  assert.deepEqual(s.opened, [['session', 'mid']])
})

test('the recency fallback skips every session that has an origin, as the sidebar does', () => {
  const s = setup({
    rows: [],
    sessions: [
      { id: 'new', updatedAt: 5 }, { id: 'side', updatedAt: 4, origin: 'side' },
      { id: 'sub', updatedAt: 3, origin: 'subagent' }, { id: 'mid', updatedAt: 2 },
    ],
    current: 'new',
  })
  s.press('ArrowDown')
  assert.deepEqual(s.opened, [['session', 'mid']])
})

test('the recency fallback tolerates missing updatedAt values', () => {
  const s = setup({ rows: [], sessions: [{ id: 'new' }, { id: 'old' }], current: 'new' })
  s.press('ArrowDown')
  assert.deepEqual(s.opened, [['session', 'old']])
})

test('the recency fallback skips archived sessions', () => {
  const s = setup({
    rows: [],
    sessions: [{ id: 'new', updatedAt: 3 }, { id: 'archived', updatedAt: 2 }, { id: 'old', updatedAt: 1 }],
    current: 'new', archived: ['archived'],
  })
  s.press('ArrowDown')
  assert.deepEqual(s.opened, [['session', 'old']])
})

test('sidebar navigation skips archived rows even when they are displayed', () => {
  const s = setup({
    rows: ['workspace:w1', 'session:new', 'session:archived', 'session:old'],
    sessions: [{ id: 'new' }, { id: 'archived' }, { id: 'old' }],
    current: 'new', archived: ['archived'],
  })
  s.press('ArrowDown')
  assert.deepEqual(s.opened, [['session', 'old']])
})

test('sidebar navigation skips blank rows except the current session', () => {
  const s = setup({
    rows: ['workspace:w1', 'session:new', 'session:empty', 'session:old'],
    sessions: [{ id: 'new' }, { id: 'empty', blank: true }, { id: 'old' }],
    current: 'new',
  })
  s.press('ArrowDown')
  assert.deepEqual(s.opened, [['session', 'old']])
})

test('a current session hidden from the sidebar falls back to recency order', () => {
  const s = setup({
    rows: ['workspace:w1', 'session:a', 'session:b'],
    sessions: [{ id: 'current', updatedAt: 4 }, { id: 'next', updatedAt: 3 }, { id: 'a', updatedAt: 2 }, { id: 'b', updatedAt: 1 }],
    current: 'current',
  })
  s.press('ArrowDown')
  assert.deepEqual(s.opened, [['session', 'next']])
})

test('workspace navigation finds the current membership when its row is hidden', () => {
  const s = setup({
    rows: ['workspace:w1', 'workspace:w2', 'session:b'],
    sessions: [{ id: 'a' }, { id: 'b' }],
    current: 'a',
    workspaceItems: [{ workspaceId: 'w1', sessionIds: ['a'] }, { workspaceId: 'w2', sessionIds: ['b'] }],
  })
  assert.equal(s.press('ArrowDown', { shift: true }), true)
  assert.deepEqual(s.opened, [['session', 'b']])
})

test('session rows before any workspace stay in the leading group', () => {
  const s = setup({
    rows: ['session:a', 'session:b', 'workspace:w1', 'session:c'],
    sessions: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], current: 'a',
  })
  s.press('ArrowDown')
  s.press('ArrowDown', { shift: true })
  assert.deepEqual(s.opened, [['session', 'b'], ['session', 'c']])
})

test('a session repeated under another workspace appears only once in flattened order', () => {
  const s = setup({
    rows: ['workspace:w1', 'session:a', 'workspace:w2', 'session:a', 'session:b'],
    sessions: [{ id: 'a' }, { id: 'b' }], current: 'a',
  })
  s.press('ArrowDown')
  assert.deepEqual(s.opened, [['session', 'b']])
})

test('Alt+Shift skips an archived first session in the target workspace', () => {
  const s = setup({
    rows: ['workspace:w1', 'session:a', 'workspace:w2', 'session:archived', 'session:b'],
    sessions: [{ id: 'a' }, { id: 'archived' }, { id: 'b' }],
    current: 'a', archived: ['archived'],
  })
  s.press('ArrowDown', { shift: true })
  assert.deepEqual(s.opened, [['session', 'b']])
})

test('Alt+Shift+Down opens the first session of the next workspace', () => {
  const s = setup({ rows: sidebar, sessions, current: 'a' })
  assert.equal(s.press('ArrowDown', { shift: true }), true)
  assert.deepEqual(s.opened, [['session', 'c']])
})

test('Alt+Shift moves to a collapsed or empty workspace by opening it', () => {
  const s = setup({ rows: sidebar, sessions, current: 'c' })
  s.press('ArrowDown', { shift: true })
  assert.deepEqual(s.opened, [['workspace', 'w3']])
})

test('workspace navigation finds a hidden current session in collapsed Ungrouped', () => {
  const s = setup({
    rows: ['workspace:w1', 'workspace:w3', 'workspace:'],
    sessions: [{ id: 'd' }], current: 'd', workspaceItems: [],
  })
  assert.equal(s.press('ArrowUp', { shift: true }), true)
  assert.deepEqual(s.opened, [['workspace', 'w3']])
})

test('Alt+Shift+Up from Ungrouped reaches the workspace above', () => {
  const s = setup({ rows: sidebar, sessions, current: 'd' })
  s.press('ArrowUp', { shift: true })
  assert.deepEqual(s.opened, [['workspace', 'w3']])
})

test('Alt+Shift never tries to open the Ungrouped section itself', () => {
  const s = setup({ rows: ['workspace:w1', 'session:a', 'workspace:'], sessions: [{ id: 'a' }], current: 'a' })
  assert.equal(s.press('ArrowDown', { shift: true }), false)
  assert.deepEqual(s.opened, [])
})

test('workspace navigation has no Ungrouped anchor without a current session', () => {
  const s = setup({ rows: ['workspace:w1', 'workspace:'], sessions: [] })
  assert.equal(s.press('ArrowDown', { shift: true }), false)
  assert.equal(s.press('ArrowUp', { shift: true }), false)
  assert.deepEqual(s.opened, [])
})

test('dispose removes the listener', () => {
  const s = setup({ rows: sidebar, sessions, current: 'b' })
  assert.equal(typeof s.listeners.get('keydown'), 'function')
  s.dispose()
  assert.equal(s.listeners.has('keydown'), false)
})

test('dispose restores the previous global document', () => {
  const previous = globalThis.document
  const marker = { previous: true }
  globalThis.document = marker
  try {
    const s = setup({ rows: sidebar, sessions, current: 'b' })
    s.dispose()
    assert.equal(globalThis.document, marker)
  } finally {
    globalThis.document = previous
  }
})

test('dispose restores the document even when a disposer throws', () => {
  const previous = globalThis.document
  try {
    const s = setup({ rows: sidebar, sessions, current: 'b', failDispose: true })
    assert.throws(() => s.dispose(), /dispose failed/)
    assert.equal(globalThis.document, previous)
  } finally {
    globalThis.document = previous
  }
})

test('a failing test still restores the document through the harness after hook', () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-nav-harness-'))
  const file = join(dir, 'failure.test.mjs')
  try {
    writeFileSync(file, `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from ${JSON.stringify(new URL('./harness.mjs', import.meta.url).href)}
test('intentional failure', () => { setup({ rows: [] }); throw new Error('intentional') })
test('document is restored', () => { assert.equal(globalThis.document, undefined) })
`)
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { env, encoding: 'utf8', timeout: 15_000 })
    assert.equal(result.error, undefined, String(result.error))
    assert.equal(result.status, 1, `expected the intentional failure to exit 1, got ${result.status}\n${result.stderr}`)
    assert.match(result.stdout, /ok \d+ - document is restored/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('duplicate sidebar rows yield each session once', () => {
  const s = setup({
    rows: ['workspace:w1', 'session:a', 'session:a', 'session:b'],
    sessions: [{ id: 'a' }, { id: 'b' }], current: 'a',
  })
  try {
    s.press('ArrowDown')
    assert.deepEqual(s.opened, [['session', 'b']])
  } finally {
    s.dispose()
  }
})
