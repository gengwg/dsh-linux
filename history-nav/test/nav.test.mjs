import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { clientConstants, setup } from './harness.mjs'

test('package, host, client, and bundle patch share the plugin name', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const host = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.ok(host.includes(`export const name = '${pkg.name}'`), 'host name matches package.json')
  assert.ok(client.includes(`id: '${pkg.name}'`), 'client loader id matches package.json')
  assert.ok(client.includes(`name: '${pkg.name}'`), 'client plugin name matches package.json')
  assert.ok(patch.includes(`name: ${pkg.name}`), 'bundle patch name matches package.json')
})

test('Alt+Left and Alt+Right walk session history and update the focused session', async () => {
  const s = setup({ sessions: ['a', 'b', 'c'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    s.openSession('c')
    await s.flush()

    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
    await s.flush()
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'c'])
    await s.flush()
  } finally { s.dispose() }
})

test('opening a session from a panel records one conversation entry, not the intermediate panel state', async () => {
  const s = setup({ sessions: ['a', 'b', 'c'], current: 'a', panel: 'plugins' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    s.openSession('c')
    await s.flush()

    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
    await s.flush()
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
    await s.flush()
    // The panel was part of a's history entry, so restoring a returns to it.
    assert.deepEqual(s.panelCalls.at(-1), 'plugins')
  } finally { s.dispose() }
})

test('panel and session entries round-trip through selectPanel and openSession', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    await s.flush()
    s.selectPanel('plugins')
    await s.flush()
    s.openSession('b')
    await s.flush()

    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
    await s.flush()
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
    await s.flush()

    // Open the panel again from b, go back to b's conversation, then forward to the panel.
    s.selectPanel('plugins')
    await s.flush()
    assert.equal(s.press('ArrowLeft'), true)
    assert.equal(s.panelCalls.at(-1), null)
    await s.flush()
    assert.equal(s.press('ArrowRight'), true)
    assert.equal(s.panelCalls.at(-1), 'plugins')
    await s.flush()
  } finally { s.dispose() }
})

test('Backspace goes back outside text fields but edits inside them', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()

    assert.equal(s.press('Backspace', { editing: true }), false)
    assert.equal(s.opened.length, 0)
    assert.equal(s.press('Backspace', { terminal: true }), false)
    assert.equal(s.opened.length, 0)
    assert.equal(s.press('Backspace', { interactive: true }), false)
    assert.equal(s.opened.length, 0)
    assert.equal(s.press('Backspace', { shadowInteractive: true }), false)
    assert.equal(s.opened.length, 0)
    assert.equal(s.press('Backspace'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
  } finally { s.dispose() }
})

test('a tabindex container does not suppress navigation from a plain target', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    assert.equal(s.press('ArrowLeft', { containerTabindex: true }), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
    await s.flush()
    s.openSession('b')
    await s.flush()
    assert.equal(s.press('Backspace', { containerTabindex: true }), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
  } finally { s.dispose() }
})

test('Alt+Arrows work from the composer on Linux and yield to word movement on Apple platforms', async () => {
  const linux = setup({ sessions: ['a', 'b'], current: 'a', platform: 'Linux x86_64' })
  try {
    await linux.flush()
    linux.openSession('b')
    await linux.flush()
    assert.equal(linux.press('ArrowLeft', { editing: true }), true)
    assert.deepEqual(linux.opened.at(-1), ['session', 'a'])
  } finally { linux.dispose() }

  const apple = setup({ sessions: ['a', 'b'], current: 'a', platform: 'MacIntel' })
  try {
    await apple.flush()
    apple.openSession('b')
    await apple.flush()
    assert.equal(apple.press('ArrowLeft', { editing: true }), false)
    assert.equal(apple.opened.length, 0)
    assert.equal(apple.press('ArrowLeft', { editing: false }), true)
    assert.deepEqual(apple.opened.at(-1), ['session', 'a'])
  } finally { apple.dispose() }

  const modern = setup({ sessions: ['a', 'b'], current: 'a', platform: 'Linux x86_64', userAgentDataPlatform: 'macOS' })
  try {
    await modern.flush()
    modern.openSession('b')
    await modern.flush()
    assert.equal(modern.press('ArrowLeft', { editing: true }), false)
    assert.equal(modern.opened.length, 0)
  } finally { modern.dispose() }

  // UA-CH Windows wins even if the UA string would look Apple.
  const windows = setup({ sessions: ['a', 'b'], current: 'a', platform: 'MacIntel', userAgentDataPlatform: 'Windows' })
  try {
    await windows.flush()
    windows.openSession('b')
    await windows.flush()
    assert.equal(windows.press('ArrowLeft', { editing: true }), true)
    assert.deepEqual(windows.opened.at(-1), ['session', 'a'])
  } finally { windows.dispose() }
})

test('dialogs, menus, and terminals suppress navigation', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    assert.equal(s.press('ArrowLeft', { inDialog: true }), false)
    s.setMenuOpen(true)
    assert.equal(s.press('ArrowLeft'), false)
    s.setMenuOpen(false)
    assert.equal(s.press('ArrowLeft', { terminal: true }), false)
    assert.equal(s.opened.length, 0)
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
  } finally { s.dispose() }
})

test('hidden, aria-hidden, and zero-layout menus do not suppress navigation', async () => {
  for (const variant of [{ hiddenMenu: true }, { ariaHiddenMenu: true }, { invisibleMenu: true }]) {
    const s = setup({ sessions: ['a', 'b'], current: 'a', ...variant })
    try {
      await s.flush()
      s.openSession('b')
      await s.flush()
      assert.equal(s.press('ArrowLeft'), true)
      assert.deepEqual(s.opened.at(-1), ['session', 'a'])
    } finally { s.dispose() }
  }
})

test('ambiguous mainView sessions are not recorded', async () => {
  const s = setup({ sessions: ['a', 'b', 'c'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    s.setAmbiguousMainView(true)
    s.openSession('c')
    await s.flush()
    s.setAmbiguousMainView(false)

    // c was not recorded; back targets a, which was the entry before b.
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
  } finally { s.dispose() }
})

test('consecutive duplicates collapse and new navigation truncates the forward branch', async () => {
  const s = setup({ sessions: ['a', 'b', 'c', 'd'], current: 'a' })
  try {
    await s.flush()
    s.setLocation({ sessionId: 'a' })
    await s.flush()
    assert.equal(s.press('ArrowLeft'), false)

    s.openSession('b')
    await s.flush()
    s.openSession('c')
    await s.flush()
    assert.equal(s.press('ArrowLeft'), true)
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
    await s.flush()
    s.openSession('d')
    await s.flush()
    assert.equal(s.press('ArrowRight'), false)
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
  } finally { s.dispose() }
})

test('missing session targets are dropped and skipped in the pressed direction', async () => {
  const s = setup({ sessions: ['a', 'b', 'c'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    s.openSession('c')
    await s.flush()
    s.removeSession('b')

    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
    await s.flush()

    // Forward now goes straight to c because b was removed.
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'c'])
    await s.flush()
  } finally { s.dispose() }
})

test('an unregistered panel entry is dropped and not restored', async () => {
  const s = setup({ sessions: ['a'], current: 'a' })
  try {
    await s.flush()
    s.selectPanel('plugins')
    await s.flush()
    assert.equal(s.press('ArrowLeft'), true)
    assert.equal(s.panelCalls.at(-1), null)
    await s.flush()

    s.removePanel('plugins')
    const callsBefore = s.panelCalls.length
    assert.equal(s.press('ArrowRight'), false)
    assert.equal(s.panelCalls.length, callsBefore)
    assert.equal(s.panelCalls.includes('plugins'), false)

    // Re-registering the panel must not revive the dropped entry.
    s.addPanel('plugins')
    assert.equal(s.press('ArrowRight'), false)
    assert.equal(s.panelCalls.length, callsBefore)
  } finally { s.dispose() }
})

test('dropping boundary entries keeps the cursor stable', async () => {
  const first = setup({ sessions: ['a', 'b', 'c'], current: 'a' })
  try {
    await first.flush()
    first.openSession('b')
    await first.flush()
    first.removeSession('a')
    assert.equal(first.press('ArrowLeft'), false)
    assert.equal(first.press('ArrowRight'), false)
    assert.equal(first.opened.length, 0)
  } finally { first.dispose() }

  const last = setup({ sessions: ['a', 'b', 'c'], current: 'a' })
  try {
    await last.flush()
    last.openSession('b')
    await last.flush()
    last.openSession('c')
    await last.flush()
    assert.equal(last.press('ArrowLeft'), true)
    await last.flush()
    last.removeSession('c')
    assert.equal(last.press('ArrowRight'), false)
    assert.equal(last.press('ArrowLeft'), true)
    assert.deepEqual(last.opened.at(-1), ['session', 'a'])
    assert.equal(last.press('ArrowRight'), true)
    assert.deepEqual(last.opened.at(-1), ['session', 'b'])
  } finally { last.dispose() }
})

test('an archived session entry is dropped and skipped', async () => {
  const s = setup({ sessions: ['a', 'b', 'c'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    s.openSession('c')
    await s.flush()
    s.setArchived(['b'])

    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
    await s.flush()
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'c'])
    await s.flush()
  } finally { s.dispose() }
})

test('a transient lookup error skips the entry without dropping it', async () => {
  const s = setup({ sessions: ['a', 'b', 'c'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    s.openSession('c')
    await s.flush()
    const calls = s.opened.length

    s.setSnapshotError(true)
    assert.equal(s.press('ArrowLeft'), false)
    assert.equal(s.opened.length, calls)
    s.setSnapshotError(false)

    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
    await s.flush()
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'c'])
  } finally { s.dispose() }
})

test('persistent lookup failures drop the entry after bounded retries', async () => {
  const s = setup({ sessions: ['a'], current: 'a' })
  try {
    await s.flush()
    s.selectPanel('plugins')
    await s.flush()
    assert.equal(s.press('ArrowLeft'), true)
    await s.flush()

    const slotsBefore = s.slotCalls.length
    s.setSlotsError(true)
    for (let attempt = 0; attempt < s.constants.MAX_LOOKUP_FAILURES; attempt += 1) {
      assert.equal(s.press('ArrowRight'), false)
    }
    assert.equal(s.slotCalls.length, slotsBefore + s.constants.MAX_LOOKUP_FAILURES)
    s.setSlotsError(false)
    // The panel entry was dropped after the bounded failures and is not
    // silently restored or retried once the registry recovers.
    const callsBefore = s.panelCalls.length
    const slotsAfter = s.slotCalls.length
    assert.equal(s.press('ArrowRight'), false)
    assert.equal(s.panelCalls.length, callsBefore)
    assert.equal(s.slotCalls.length, slotsAfter)
  } finally { s.dispose() }
})

test('a partial restore rolls back and drops the failed entry', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a', failSelectPanel: true })
  try {
    await s.flush()
    s.selectPanel('plugins')
    await s.flush()
    s.openSession('b')
    await s.flush()

    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened, [['session', 'a'], ['session', 'b'], ['session', 'a']])
    await s.flush()
    // The failed entry was rolled back, dropped, and skipped; forward still
    // reaches the conversation that was current before the failed restore.
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
  } finally { s.dispose() }
})

test('when rollback fails, the reached location becomes a new entry', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a', failSelectPanel: true, failOpenAfter: 1 })
  try {
    await s.flush()
    s.selectPanel('plugins')
    await s.flush()
    s.openSession('b')
    await s.flush()

    // Backward resync: target is at = index - 1.
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened, [['session', 'a']])
    await s.flush()
    assert.equal(s.press('ArrowRight'), false)

    // The failed target was dropped: two Back presses reach b then a directly,
    // without retrying the failing panel entry.
    s.setFailures({ failOpen: false, failOpenAfter: Infinity })
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
    await s.flush()
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened, [['session', 'a'], ['session', 'b'], ['session', 'a']])
  } finally { s.dispose() }
})

test('a navigation notification queued before a restore still settles', async () => {
  const s = setup({ sessions: ['a', 'b', 'c', 'd'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    s.openSession('c')
    await s.flush()
    s.openSession('d')
    assert.equal(s.press('ArrowLeft'), true)
    await s.flush()
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'c'])
    // No extra entry was recorded for the queued d notification.
    assert.equal(s.press('ArrowRight'), false)
  } finally { s.dispose() }
})

test('rollback failure on a forward step drops the failed target', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    s.selectPanel('plugins')
    await s.flush()
    assert.equal(s.press('ArrowLeft'), true)
    await s.flush()
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])

    // Forward resync: target is at = index + 1.
    s.setFailures({ failSelectPanel: true, failOpenAfter: 2 })
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
    await s.flush()

    s.setFailures({ failOpen: false, failSelectPanel: false, failOpenAfter: Infinity })
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
    await s.flush()
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
  } finally { s.dispose() }
})

test('rollback failure reuses an existing landing entry when present', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    s.selectPanel('plugins')
    await s.flush()
    s.selectPanel(null)
    await s.flush()
    assert.equal(s.press('ArrowLeft'), true)
    await s.flush()
    assert.equal(s.press('ArrowLeft'), true)
    await s.flush()

    // Back at a, forward target is b+plugins; b already follows it in history.
    s.setFailures({ failSelectPanel: true, failOpenAfter: 2 })
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
    await s.flush()

    s.setFailures({ failOpen: false, failSelectPanel: false, failOpenAfter: Infinity })
    assert.equal(s.press('ArrowRight'), false)
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
  } finally { s.dispose() }
})

test('rollback failure keeps the forward branch reachable', async () => {
  const s = setup({ sessions: ['a', 'b', 'c'], current: 'a', failSelectPanel: true, failOpenAfter: 2 })
  try {
    await s.flush()
    s.selectPanel('plugins')
    await s.flush()
    s.openSession('b')
    await s.flush()
    s.openSession('c')
    await s.flush()

    assert.equal(s.press('ArrowLeft'), true)
    await s.flush()
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])

    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'a'])
    await s.flush()

    s.setFailures({ failOpen: false, failSelectPanel: false, failOpenAfter: Infinity })
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'c'])
  } finally { s.dispose() }
})

test('a rollback-failure insert at the history cap keeps the cursor on the landing', async () => {
  const { MAX_ENTRIES } = clientConstants()
  const sessions = Array.from({ length: MAX_ENTRIES + 2 }, (_, index) => `s${index}`)
  const s = setup({ sessions, current: 's0', failSelectPanel: true, failOpenAfter: 1 })
  try {
    let recorded = 0
    await s.flush()
    recorded += 1
    // Build s0..lastPlain before the panel entry, then panel(+plugins), then current.
    while (recorded < MAX_ENTRIES - 2) {
      s.openSession(`s${recorded}`)
      await s.flush()
      recorded += 1
    }
    const panelSession = `s${recorded - 1}`
    s.selectPanel('plugins')
    await s.flush()
    recorded += 1
    const currentSession = `s${recorded}`
    s.openSession(currentSession)
    await s.flush()
    recorded += 1
    assert.equal(recorded, MAX_ENTRIES)

    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', panelSession])
    await s.flush()

    // Backward resync removed the failed target and inserted the landing
    // after currentSession; the stack remains capped.
    s.setFailures({ failOpen: false, failSelectPanel: false, failOpenAfter: Infinity })
    assert.equal(s.press('ArrowRight'), false)
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', currentSession])
  } finally { s.dispose() }
})

test('navigation stops at both ends without preventing the default key action', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    await s.flush()
    assert.equal(s.press('ArrowLeft'), false)
    assert.equal(s.press('ArrowRight'), false)
    s.openSession('b')
    await s.flush()
    assert.equal(s.press('ArrowRight'), false)
    assert.equal(s.press('ArrowLeft'), true)
    await s.flush()
    assert.equal(s.press('ArrowLeft'), false)
  } finally { s.dispose() }
})

test('modifier and composition key shapes are ignored', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    const cases = [
      ['ArrowLeft', { ctrl: true }],
      ['ArrowLeft', { meta: true }],
      ['ArrowLeft', { shift: true }],
      ['ArrowLeft', { composing: true }],
      ['ArrowLeft', { activeUnknown: true }],
      ['Backspace', { activeUnknown: true }],
      ['ArrowLeft', { prevented: true }],
      ['Backspace', { alt: true }],
      ['Backspace', { prevented: true }],
    ]
    for (const [key, options] of cases) {
      assert.equal(s.press(key, options), false, `${key} ${JSON.stringify(options)} must be ignored`)
    }
    assert.equal(s.opened.length, 0)
  } finally { s.dispose() }
})

test('disposal removes the keydown listener', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    await s.flush()
    assert.equal(s.listeners.has('keydown'), true)
  } finally { s.dispose() }
  assert.equal(s.listeners.has('keydown'), false)
})

test('a lookup-delete throw is tolerated and navigation still completes', async () => {
  const s = setup({ sessions: ['a', 'b', 'c'], current: 'a' })
  try {
    await s.flush()
    s.openSession('b')
    await s.flush()
    s.openSession('c')
    await s.flush()

    s.setLookupDeleteFailure(true)
    assert.equal(s.press('ArrowLeft'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'b'])
    assert.equal(s.lookupDeleteFailures, 1)

    s.setLookupDeleteFailure(false)
    await s.flush()
    assert.equal(s.press('ArrowRight'), true)
    assert.deepEqual(s.opened.at(-1), ['session', 'c'])
  } finally { s.dispose() }
})

test('disposal cancels a pending record microtask', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    s.openSession('b')
    const snapshotsBefore = s.snapshotCalls.length
    s.dispose()
    await s.flush()
    assert.equal(s.snapshotCalls.length, snapshotsBefore)
  } finally {
    if (s.listeners.has('keydown')) s.dispose()
  }

  // Control: the same queued change records a snapshot when not disposed.
  const live = setup({ sessions: ['a', 'b'], current: 'a' })
  try {
    live.openSession('b')
    const before = live.snapshotCalls.length
    await live.flush()
    assert.equal(live.snapshotCalls.length, before + 1)
  } finally { live.dispose() }
})

test('disposal still removes the listener when a disposer throws', async () => {
  const s = setup({ sessions: ['a', 'b'], current: 'a', failDispose: true })
  try {
    await s.flush()
    assert.equal(s.listeners.has('keydown'), true)
    assert.throws(() => s.dispose(), /dispose failed/)
  } finally {
    if (s.listeners.has('keydown')) {
      try {
        s.dispose()
      } catch (error) {
        if (!/dispose failed/.test(error.message)) throw error
      }
    }
  }
  assert.equal(s.listeners.has('keydown'), false)
})
