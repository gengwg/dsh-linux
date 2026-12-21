/**
 * dsh-history-nav, browser half: Alt+Left / Alt+Right move back / forward
 * through visited sessions and global main panels; Backspace goes back only
 * outside text editing.
 *
 * A plain keydown listener, not DSH's shortcuts service: the service reserves
 * arrow keys and Backspace on Linux, even for bindings a user sets. Current
 * location comes from documented services: the session retained by the main
 * view in `sessions.list` and `layout.panelInfo.activePanelId`. Restores call
 * `uiWorkspace.openSession` and `layout.selectPanel`.
 *
 * Hand-written in the module-loader form DSH client bundles use; there is no
 * build step.
 */
window.__ModuleLoader__.load({
  id: 'dsh-history-nav',
  factory() {
    const joinSelectors = selectors => selectors.join(', ')
    const OVERLAY = joinSelectors([
      // modal dialogs
      '[role="dialog"]', '[role="alertdialog"]',
      // menus and list boxes
      '[role="menu"]', '[data-menu-popup]', '[role="listbox"]',
    ])
    const MENU = joinSelectors([
      // menu popups
      '[role="menu"]', '[data-menu-popup]',
    ])
    const VISIBLE_MENU = `${MENU}:not([hidden]):not([aria-hidden="true"])`
    const TERMINAL = '.xterm'
    const EDITING = joinSelectors([
      // native text entry
      'input', 'textarea', 'select',
      // ARIA text widgets
      '[role="textbox"]', '[role="searchbox"]', '[role="combobox"]',
      // rich text editors
      '[contenteditable="true"]', '[contenteditable=""]', '[contenteditable="plaintext-only"]',
      // terminal
      TERMINAL,
    ])
    // Backspace is only ours on plain surfaces; buttons, links, ARIA widgets,
    // drawn controls and custom tab stops may use it for their own actions.
    const INTERACTIVE = joinSelectors([
      // native and drawn controls
      'button', 'a', 'summary', 'canvas',
      // interactive ARIA widget roles
      '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="switch"]',
      '[role="radio"]', '[role="slider"]', '[role="spinbutton"]',
      '[role="textbox"]', '[role="searchbox"]', '[role="combobox"]',
      '[role="listbox"]', '[role="option"]', '[role="menu"]', '[role="menuitem"]',
      '[role="tab"]', '[role="tree"]', '[role="treeitem"]', '[role="grid"]', '[role="gridcell"]',
      // custom editors
      '[contenteditable]',
    ])
    const MAX_ENTRIES = 100
    const MAX_LOOKUP_FAILURES = 3
    // Restore failed mid-way and rollback failed; stack now points at landing.
    const RESTORE_RESYNCED = Symbol('resynced')
    // Lookup was transiently unavailable; keep entry and move past it.
    const LOOKUP_TRANSIENT = Symbol('skip')
    const CHECK_OK = 'ok'
    const CHECK_INVALID = 'invalid'
    const CHECK_TRANSIENT = 'transient'

    // Apple platforms bind Option+Arrow to word movement in editable fields,
    // so Alt+Arrow must yield there; Linux and Windows have no such default.
    // Evaluated once at load: UA-CH uses "macOS" / "Windows" / "Linux"; the UA
    // fallback looks for Macintosh / OS X / iOS markers. Both paths are tested.
    const isAppleOS = (() => {
      if (typeof navigator === 'undefined') return false
      const platform = navigator.userAgentData?.platform
      if (typeof platform === 'string' && platform !== '') return /mac|ipod|iphone|ipad/i.test(platform)
      // UA-CH is unavailable in older Chromium/Electron builds; sniff the UA.
      const agent = navigator.userAgent
      return typeof agent === 'string' && /macintosh|mac os x|ipod|iphone|ipad/i.test(agent)
    })()

    function entryKey(entry) {
      return JSON.stringify([entry.panelId ?? null, entry.sessionId ?? null])
    }

    function apply(ctx) {
      const entries = []
      // Keyed by entry object so non-adjacent duplicate locations do not share
      // retries; a successful restore deletes its counter when committing, so
      // replacing entries[at] with the landing object resets it intentionally.
      const lookupFailures = new Map()
      const warned = new Set()
      let index = -1
      let applying = false
      let scheduled = false
      let pendingRecord = false
      let disposed = false

      function warnOnce(key, message, error) {
        if (warned.has(key)) return
        warned.add(key)
        console.warn(`dsh-history-nav: ${message}`, error)
      }

      function readLocation() {
        let panelId = null
        try {
          const active = ctx.layout.panelInfo.getSnapshot().activePanelId
          warned.delete('layout')
          if (typeof active === 'string' && active !== '') panelId = active
        } catch (error) {
          warnOnce('layout', 'layout panel state unavailable', error)
          panelId = null
        }
        let sessionId = null
        try {
          // DSH retains one session as mainView; skip ambiguous switches.
          const list = ctx.sessions.list.getSnapshot()
          warned.delete('sessions')
          const current = Object.values(list.byId).filter(s => (s?.retainedBy?.mainView ?? 0) > 0)
          if (current.length > 1) {
            warnOnce('ambiguous', 'multiple mainView sessions; ignoring session location')
          } else {
            warned.delete('ambiguous')
            if (current.length === 1 && typeof current[0].id === 'string' && current[0].id !== '') {
              sessionId = current[0].id
            }
          }
        } catch (error) {
          warnOnce('sessions', 'session list unavailable', error)
          sessionId = null
        }
        return { panelId, sessionId }
      }

      function hasLocation(location) {
        return location.panelId !== null || location.sessionId !== null
      }

      function removeEntries(start, count) {
        const removed = entries.splice(start, count)
        for (const entry of removed) lookupFailures.delete(entry)
        return removed.length
      }

      function pushCurrent() {
        const location = readLocation()
        if (!hasLocation(location)) return
        const top = entries[index]
        if (top !== undefined && entryKey(top) === entryKey(location)) return
        removeEntries(index + 1, entries.length - index - 1)
        entries.push(location)
        if (entries.length > MAX_ENTRIES) removeEntries(0, entries.length - MAX_ENTRIES)
        index = entries.length - 1
      }

      function record() {
        if (applying) return
        pushCurrent()
      }

      // One navigation action can change the session and clear the panel in
      // separate synchronous writes; coalesce them to the final location.
      // Notifications fired while a restore applies are deferred until the
      // restore has committed its landing/index, then recorded normally.
      function scheduleRecord() {
        if (applying) {
          pendingRecord = true
          return
        }
        if (scheduled) return
        scheduled = true
        queueMicrotask(() => {
          scheduled = false
          if (disposed) return
          record()
        })
      }

      function panelRegistered(panelId) {
        try {
          const mainPanels = ctx.slots.entries('main')
          if (!Array.isArray(mainPanels)) return CHECK_TRANSIENT
          warned.delete('slots')
          return mainPanels.some(entry => entry?.options?.key === panelId) ? CHECK_OK : CHECK_INVALID
        } catch (error) {
          warnOnce('slots', 'main panel registry unavailable', error)
          return CHECK_TRANSIENT
        }
      }

      function validEntry(entry) {
        if (entry.sessionId !== null) {
          try {
            const list = ctx.sessions.list.getSnapshot()
            warned.delete('session')
            if (list?.byId?.[entry.sessionId] === undefined) return CHECK_INVALID
          } catch (error) {
            warnOnce('session', 'session lookup failed', error)
            return CHECK_TRANSIENT
          }
          try {
            const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds
            warned.delete('archived')
            if (Array.isArray(archived) && archived.includes(entry.sessionId)) return CHECK_INVALID
          } catch (error) {
            warnOnce('archived', 'archived session lookup failed', error)
            return CHECK_TRANSIENT
          }
        }
        if (entry.panelId !== null) {
          const registered = panelRegistered(entry.panelId)
          if (registered !== CHECK_OK) return registered
        }
        return CHECK_OK
      }

      function resetHistory() {
        console.warn('dsh-history-nav: resync state invalid; resetting history')
        entries.length = 0
        index = -1
        lookupFailures.clear()
        scheduleRecord()
        return RESTORE_RESYNCED
      }

      function resyncAfterRollbackFailure(partial, at) {
        if (index < 0 || index >= entries.length || at < 0 || at >= entries.length || at === index) {
          return resetHistory()
        }
        // Removing `at` shifts the cursor left when at < index.
        const current = at < index ? index - 1 : index
        const key = entryKey(partial)
        const remaining = entries.slice(0, at).concat(entries.slice(at + 1))
        const next = remaining[current + 1]
        const insert = next === undefined || entryKey(next) !== key
        const landing = current + 1
        const rebuilt = insert
          ? [...remaining.slice(0, landing), partial, ...remaining.slice(landing)]
          : remaining
        if (current < 0 || current >= remaining.length || landing < 0 || landing >= rebuilt.length) {
          return resetHistory()
        }
        const failedEntry = entries[at]
        entries.length = 0
        entries.push(...rebuilt)
        lookupFailures.delete(failedEntry)
        index = landing
        return RESTORE_RESYNCED
      }

      function restoreLocation(target) {
        if (target.sessionId !== null && readLocation().sessionId !== target.sessionId) {
          ctx.uiWorkspace.openSession(target.sessionId)
        }
        // Re-read after opening a session, which clears the active panel.
        const currentPanel = readLocation().panelId
        if (target.panelId !== null) {
          if (currentPanel !== target.panelId) ctx.layout.selectPanel(target.panelId)
        } else if (currentPanel !== null) {
          ctx.layout.selectPanel(null)
        }
      }

      // Restore one entry. Notifications fired while applying are deferred by
      // scheduleRecord's pendingRecord flag until the landing/index commit; on
      // failure the UI is rolled back to `before`, and if rollback fails the
      // failed target is dropped and the landing is inserted after the current
      // entry without truncating the forward branch.
      function applyEntry(entry, at) {
        const valid = validEntry(entry)
        if (valid === CHECK_INVALID) return false
        if (valid === CHECK_TRANSIENT) return LOOKUP_TRANSIENT
        const before = readLocation()
        applying = true
        try {
          try {
            restoreLocation(entry)
          } catch (error) {
            console.warn('dsh-history-nav: restore failed', error)
            // If the session moved before the panel failed, put the UI back so
            // the failed entry can be dropped without rewriting or consuming it.
            let partial = readLocation()
            if (hasLocation(partial) && entryKey(partial) !== entryKey(before)) {
              try {
                restoreLocation(before)
              } catch (rollbackError) {
                console.warn('dsh-history-nav: restore rollback failed', rollbackError)
              }
              partial = readLocation()
            }
            if (hasLocation(partial) && entryKey(partial) !== entryKey(before)) {
              // Rollback failed too: drop the failed target, then record the
              // actual landing right after the current entry while keeping the
              // existing forward branch intact.
              return resyncAfterRollbackFailure(partial, at)
            }
            return false
          }
          const landing = readLocation()
          // Keep the cursor on this entry but store where the UI actually landed,
          // so a later record() sees the top match and adds no phantom entry.
          if (hasLocation(landing) && entryKey(landing) !== entryKey(entries[at])) entries[at] = landing
          index = at
          return true
        } finally {
          applying = false
          if (pendingRecord) {
            pendingRecord = false
            if (!disposed) scheduleRecord()
          }
        }
      }

      function step(direction) {
        try {
          let target = index + direction
          while (target >= 0 && target < entries.length) {
            const entry = entries[target]
            const applied = applyEntry(entry, target)
            if (applied === true) {
              lookupFailures.delete(entry)
              return { handled: true, error: null }
            }
            if (applied === RESTORE_RESYNCED) {
              // The UI moved to the resynced landing even though the requested
              // entry failed; log it and consume the key so the default action
              // cannot run on top of a changed location.
              console.warn('dsh-history-nav: restore failed; stack resynced to current location', entry)
              return { handled: true, error: null }
            }
            if (applied === LOOKUP_TRANSIENT) {
              const failures = (lookupFailures.get(entry) ?? 0) + 1
              if (failures < MAX_LOOKUP_FAILURES) {
                lookupFailures.set(entry, failures)
                target += direction
                continue
              }
              lookupFailures.delete(entry)
            } else {
              lookupFailures.delete(entry)
            }
            // Invariant: after removal, index points at the same logical entry
            // as before. Backward steps shift index and target left; forward
            // keeps target to inspect the entry shifted into that slot.
            removeEntries(target, 1)
            if (target < index) index -= 1
            if (direction < 0) target -= 1
          }
          return { handled: false, error: null }
        } catch (error) {
          // Unexpected step errors consume the key so a partial attempt cannot
          // let a browser default or another handler act on top of it.
          return { handled: true, error }
        }
      }

      function eventPath(event) {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : null
        if (Array.isArray(path) && path.length > 0) return path
        return event.target == null ? [] : [event.target]
      }

      function pathMatches(event, selector) {
        return eventPath(event).some(node => node?.closest?.(selector) != null)
      }

      function editingEvent(event) {
        return eventPath(event).some(node => node?.isContentEditable === true || node?.closest?.(EDITING) != null)
      }

      // Backspace is only ours when focus is on the page body/documentElement
      // (or absent in the fake DOM); any focused widget keeps its key.
      function plainFocus() {
        const active = document.activeElement
        return active == null || active === document.body || active === document.documentElement
      }

      function inOverlay(event) {
        if (pathMatches(event, OVERLAY)) return true
        for (const menu of document.querySelectorAll(VISIBLE_MENU)) {
          if (typeof menu.getClientRects === 'function' && menu.getClientRects().length === 0) continue
          return true
        }
        return false
      }

      function onKeyDown(event) {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
        if (event.ctrlKey || event.metaKey) return
        if (pathMatches(event, TERMINAL)) return
        let direction
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          if (!event.altKey || event.shiftKey) return
          if (editingEvent(event)) {
            if (isAppleOS) return
          } else if (!pathMatches(event, INTERACTIVE) && !plainFocus()) {
            return
          }
          direction = event.key === 'ArrowLeft' ? -1 : 1
        } else if (event.key === 'Backspace') {
          if (event.altKey || event.shiftKey) return
          if (editingEvent(event) || pathMatches(event, INTERACTIVE) || !plainFocus()) return
          direction = -1
        } else {
          return
        }
        // Overlay detection runs only after key-shape filtering so unrelated
        // keys never trigger the menu DOM scan.
        if (inOverlay(event)) return
        const { handled, error } = step(direction)
        if (error) {
          console.warn(`dsh-history-nav: navigation failed (${event.key})`, error)
          // Keep the existing stack; clear all retry counters so stale
          // transient state from the failed step cannot affect the next
          // navigation, and record the current location so history survives.
          // The key is consumed because step reported handled on error.
          lookupFailures.clear()
          scheduleRecord()
        }
        if (handled) event.preventDefault()
      }

      ctx.effect(() => {
        scheduleRecord()
        const offs = []
        try {
          offs.push(ctx.sessions.list.subscribe(scheduleRecord))
          offs.push(ctx.layout.panelInfo.subscribe(scheduleRecord))
        } catch (error) {
          for (const off of offs) {
            try { off() } catch (cleanupError) { console.warn('dsh-history-nav: subscription cleanup failed', cleanupError) }
          }
          throw error
        }
        window.addEventListener('keydown', onKeyDown)
        return () => {
          disposed = true
          window.removeEventListener('keydown', onKeyDown)
          const errors = []
          for (const off of offs) {
            try { off() } catch (error) { errors.push(error) }
          }
          for (const error of errors) console.warn('dsh-history-nav: subscription cleanup failed', error)
        }
      }, 'history-nav: keys')
    }

    return {
      name: 'dsh-history-nav',
      inject: ['sessions', 'workspaces', 'uiWorkspace', 'layout', 'slots'],
      apply,
      // Consumed by history-nav/test/harness.mjs so selector/constant
      // contracts are not duplicated in tests.
      selectors: { OVERLAY, MENU, VISIBLE_MENU, EDITING, TERMINAL, INTERACTIVE },
      constants: { MAX_ENTRIES, MAX_LOOKUP_FAILURES },
    }
  },
})
