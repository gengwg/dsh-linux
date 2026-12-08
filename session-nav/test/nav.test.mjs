import { test } from 'node:test'
import assert from 'node:assert/strict'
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

test('dispose removes the listener', () => {
  const s = setup({ rows: sidebar, sessions, current: 'b' })
  s.dispose()
  assert.equal(s.listeners.size, 0)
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

test('duplicate sidebar rows do not repeatedly scan the session array', () => {
  const original = Array.prototype.includes
  let calls = 0
  Array.prototype.includes = function (...args) { calls++; return original.apply(this, args) }
  try {
    const s = setup({ rows: ['workspace:w1', ...Array(50).fill('session:a')], sessions: [{ id: 'a' }], current: 'a' })
    s.press('ArrowDown')
    assert.ok(calls < 10, `50 duplicate rows caused ${calls} membership scans`)
    s.dispose()
  } finally {
    Array.prototype.includes = original
  }
})
