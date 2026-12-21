/**
 * dsh-session-nav, browser half: Alt+Up / Alt+Down open the previous / next
 * session as the sidebar shows them; Alt+Shift+Up / Alt+Shift+Down move to the
 * previous / next workspace.
 *
 * A plain keydown listener, not DSH's shortcuts service: the service reserves
 * arrow keys on Linux, even for bindings a user sets. Sessions open through the
 * official `uiWorkspace` service. The order comes from the sidebar rows'
 * `data-row-key` attributes (what you see, including manual order and grouping);
 * when no rows are rendered it falls back to the session list by recency.
 *
 * Hand-written in the module-loader form DSH client bundles use; there is no
 * build step.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-nav',
  factory() {
    const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
    // DSH sidebar DOM contract: rows carry session:/workspace: ids in data-row-key.
    const SIDEBAR_ROW_SELECTOR = '[data-row-key]'
    const WORKSPACE_PREFIX = 'workspace:'
    const SESSION_PREFIX = 'session:'

    /** Sidebar rows in visual order, as `{ workspace, sessions }` groups. */
    function sidebarGroups() {
      const groups = []
      const seenSessions = new Set()
      for (const el of document.querySelectorAll(SIDEBAR_ROW_SELECTOR)) {
        const key = el.dataset.rowKey
        if (key.startsWith(WORKSPACE_PREFIX)) groups.push({ workspace: key.slice(WORKSPACE_PREFIX.length), sessions: [] })
        else if (key.startsWith(SESSION_PREFIX)) {
          // Sessions before any workspace row belong to the Ungrouped section.
          if (groups.length === 0) groups.push({ workspace: undefined, sessions: [] })
          const group = groups[groups.length - 1]
          const id = key.slice(SESSION_PREFIX.length)
          if (!seenSessions.has(id)) { seenSessions.add(id); group.sessions.push(id) }
        }
      }
      return groups
    }

    function stepTarget(order, at, direction) {
      if (at === -1) return direction > 0 ? order[0] : order[order.length - 1]
      return order[at + direction]
    }

    function apply(ctx) {
      const snapshot = () => ctx.sessions.list.getSnapshot()
      const archivedSessions = () => new Set(ctx.workspaces.list.getSnapshot().archivedSessionIds)
      const currentId = list => Object.values(list.byId).find(s => (s.retainedBy?.mainView ?? 0) > 0)?.id
      const navigable = (s, current, archived) => s !== undefined && s.origin === undefined && !archived.has(s.id) && (!s.blank || s.id === current)

      /** Sidebar membership: top-level, unarchived, and no blank session but the current one. */
      function byRecency(list, current, archived) {
        return list.ids
          .map(id => list.byId[id])
          .filter(s => navigable(s, current, archived))
          .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || (a.id < b.id ? -1 : 1))
          .map(s => s.id)
      }

      function stepSession(direction) {
        const list = snapshot()
        const current = currentId(list)
        const archived = archivedSessions()
        const fromSidebar = sidebarGroups().flatMap(g => g.sessions).filter(id => navigable(list.byId[id], current, archived))
        const order = fromSidebar.length > 0 && (current === undefined || fromSidebar.includes(current))
          ? fromSidebar
          : byRecency(list, current, archived)
        const at = order.indexOf(current)
        const target = stepTarget(order, at, direction)
        if (target === undefined) return false
        ctx.uiWorkspace.openSession(target)
        return true
      }

      function stepWorkspace(direction) {
        const groups = sidebarGroups()
        const list = snapshot()
        const current = currentId(list)
        let at = groups.findIndex(g => g.sessions.includes(current))
        if (at === -1) {
          const owner = current === undefined ? undefined : (ctx.workspaces.list.getSnapshot().items ?? []).find(item => item.sessionIds?.includes(current))
          if (owner !== undefined) at = groups.findIndex(g => g.workspace === owner.workspaceId)
          else if (current !== undefined && list.byId[current]?.origin === undefined) at = groups.findIndex(g => !g.workspace)
        }
        if (at === -1) return false
        const target = groups[at + direction]
        if (target === undefined) return false
        const archived = archivedSessions()
        const first = target.sessions.find(id => navigable(list.byId[id], current, archived))
        if (first !== undefined) {
          ctx.uiWorkspace.openSession(first)
          return true
        }
        // Collapsed or empty: connecting the workspace opens or creates its session.
        // The Ungrouped section ('') is not a workspace.
        if (!target.workspace) return false
        ctx.uiWorkspace.openWorkspace(target.workspace).catch(error => console.warn('dsh-session-nav: open workspace failed', error))
        return true
      }

      function onKeyDown(event) {
        if (event.defaultPrevented || event.isComposing || !event.altKey || event.ctrlKey || event.metaKey) return
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        if (event.target?.closest?.(OVERLAY)) return
        // DSH menus can leave focus on their trigger rather than inside the menu.
        if (document.querySelector('[role="menu"]')) return
        const direction = event.key === 'ArrowDown' ? 1 : -1
        let handled = false
        try {
          handled = event.shiftKey ? stepWorkspace(direction) : stepSession(direction)
        } catch (error) {
          // The action did not start, so leave the page's default key behavior intact.
          console.warn('dsh-session-nav: navigation failed', error)
        }
        if (handled) event.preventDefault()
      }

      ctx.effect(() => {
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, 'session-nav: keys')
    }

    return { name: 'dsh-session-nav', inject: ['sessions', 'uiWorkspace', 'workspaces'], apply }
  },
})
