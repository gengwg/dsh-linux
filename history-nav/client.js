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
    const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-menu-popup], [role="listbox"]'
    const MENU = '[role="menu"], [data-menu-popup]'
    const EDITING = 'input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"], [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], .xterm'
    const TERMINAL = '.xterm'
    const MAX_ENTRIES = 100
    const RESYNCED = 'resynced'

    function entryKey(entry) {
      return `${entry.panelId ?? ''}|${entry.sessionId ?? ''}`
    }

    function isApplePlatform() {
      return typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform)
    }

    function apply(ctx) {
      const entries = []
      const warned = new Set()
      let index = -1
      let applying = false
      let scheduled = false

      function warnOnce(key, message, error) {
        if (warned.has(key)) return
        warned.add(key)
        console.warn(`dsh-history-nav: ${message}`, error)
      }

      function readLocation() {
        let panelId = null
        try {
          const active = ctx.layout.panelInfo.getSnapshot().activePanelId
          if (typeof active === 'string' && active !== '') panelId = active
        } catch (error) {
          warnOnce('layout', 'layout panel state unavailable', error)
          panelId = null
        }
        let sessionId = null
        try {
          // DSH retains at most one session as mainView; find() matches it.
          const list = ctx.sessions.list.getSnapshot()
          const current = Object.values(list.byId).find(s => (s?.retainedBy?.mainView ?? 0) > 0)
          if (typeof current?.id === 'string' && current.id !== '') sessionId = current.id
        } catch (error) {
          warnOnce('sessions', 'session list unavailable', error)
          sessionId = null
        }
        return { panelId, sessionId }
      }

      function hasLocation(location) {
        return location.panelId !== null || location.sessionId !== null
      }

      function pushCurrent() {
        const location = readLocation()
        if (!hasLocation(location)) return
        const top = entries[index]
        if (top !== undefined && entryKey(top) === entryKey(location)) return
        entries.length = index + 1
        entries.push(location)
        if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
        index = entries.length - 1
      }

      function record() {
        if (applying) return
        pushCurrent()
      }

      // One navigation action can change the session and clear the panel in
      // separate synchronous writes; coalesce them to the final location.
      // A restore's notifications queue this microtask while applying is true;
      // step() commits index to its landing before it runs, so record() sees
      // the top match and leaves the forward branch intact.
      function scheduleRecord() {
        if (scheduled) return
        scheduled = true
        queueMicrotask(() => {
          scheduled = false
          record()
        })
      }

      function panelRegistered(panelId) {
        try {
          const mainPanels = ctx.slots.entries('main')
          if (!Array.isArray(mainPanels)) return false
          return mainPanels.some(entry => entry?.options?.key === panelId)
        } catch (error) {
          warnOnce('slots', 'main panel registry unavailable', error)
          return false
        }
      }

      function validEntry(entry) {
        if (entry.sessionId !== null) {
          try {
            const list = ctx.sessions.list.getSnapshot()
            if (list?.byId?.[entry.sessionId] === undefined) return false
            const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds
            if (Array.isArray(archived) && archived.includes(entry.sessionId)) return false
          } catch (error) {
            warnOnce('entry', 'history entry validation failed', error)
            return false
          }
        }
        if (entry.panelId !== null && !panelRegistered(entry.panelId)) return false
        return true
      }

      function applyEntry(entry, at) {
        if (!validEntry(entry)) return false
        const before = readLocation()
        applying = true
        try {
          if (entry.sessionId !== null && entry.sessionId !== before.sessionId) {
            ctx.uiWorkspace.openSession(entry.sessionId)
          }
          if (entry.panelId !== null) {
            if (readLocation().panelId !== entry.panelId) ctx.layout.selectPanel(entry.panelId)
          } else if (readLocation().panelId !== null) {
            ctx.layout.selectPanel(null)
          }
        } catch (error) {
          console.warn('dsh-history-nav: restore failed', error)
          // If the session moved before the panel failed, put the UI back so
          // the failed entry can be dropped without rewriting or consuming it.
          let partial = readLocation()
          if (hasLocation(partial) && entryKey(partial) !== entryKey(before)) {
            try {
              if (before.sessionId !== null && partial.sessionId !== before.sessionId) {
                ctx.uiWorkspace.openSession(before.sessionId)
              }
              if (before.panelId !== null) {
                if (readLocation().panelId !== before.panelId) ctx.layout.selectPanel(before.panelId)
              } else if (readLocation().panelId !== null) {
                ctx.layout.selectPanel(null)
              }
            } catch (rollbackError) {
              console.warn('dsh-history-nav: restore rollback failed', rollbackError)
            }
            partial = readLocation()
          }
          if (hasLocation(partial) && entryKey(partial) !== entryKey(before)) {
            // Rollback failed too; record that actual location as a new entry
            // instead of silently leaving the stack out of sync.
            const top = entries[index]
            if (top === undefined || entryKey(top) !== entryKey(partial)) {
              entries.length = index + 1
              entries.push(partial)
              index = entries.length - 1
            }
            return RESYNCED
          }
          return false
        } finally {
          applying = false
        }
        const landing = readLocation()
        // Keep the cursor on this entry but store where the UI actually landed,
        // so a later record() sees the top match and adds no phantom entry.
        if (hasLocation(landing) && entryKey(landing) !== entryKey(entries[at])) entries[at] = landing
        return true
      }

      function step(direction) {
        let target = index + direction
        while (target >= 0 && target < entries.length) {
          const applied = applyEntry(entries[target], target)
          if (applied === true) {
            index = target
            return true
          }
          if (applied === RESYNCED) return true
          entries.splice(target, 1)
          if (target < index) index -= 1
          if (direction < 0) target -= 1
        }
        return false
      }

      function editingTarget(target) {
        return target?.closest?.(EDITING) != null
      }

      function inOverlay(event) {
        if (event.target?.closest?.(OVERLAY) != null) return true
        for (const menu of document.querySelectorAll(MENU)) {
          if (menu.hidden || menu.getAttribute?.('aria-hidden') === 'true') continue
          if (typeof menu.getClientRects === 'function' && menu.getClientRects().length === 0) continue
          return true
        }
        return false
      }

      function onKeyDown(event) {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
        if (event.ctrlKey || event.metaKey) return
        if (event.target?.closest?.(TERMINAL) != null) return
        if (inOverlay(event)) return
        let direction
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          if (!event.altKey || event.shiftKey) return
          if (isApplePlatform() && editingTarget(event.target)) return
          direction = event.key === 'ArrowLeft' ? -1 : 1
        } else if (event.key === 'Backspace') {
          if (event.altKey || event.shiftKey) return
          if (editingTarget(event.target)) return
          direction = -1
        } else {
          return
        }
        let handled = false
        try {
          handled = step(direction)
        } catch (error) {
          console.warn('dsh-history-nav: navigation failed', error)
        }
        if (handled) event.preventDefault()
      }

      ctx.effect(() => {
        scheduleRecord()
        const offSessions = ctx.sessions.list.subscribe(scheduleRecord)
        const offPanel = ctx.layout.panelInfo.subscribe(scheduleRecord)
        window.addEventListener('keydown', onKeyDown)
        return () => {
          window.removeEventListener('keydown', onKeyDown)
          offPanel()
          offSessions()
        }
      }, 'history-nav: keys')
    }

    return {
      name: 'dsh-history-nav',
      inject: ['sessions', 'workspaces', 'uiWorkspace', 'layout', 'slots'],
      apply,
      selectors: { OVERLAY, MENU, EDITING, TERMINAL },
    }
  },
})
