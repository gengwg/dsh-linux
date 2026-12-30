// Fallback page keys installed ahead of dsh's own key handlers.
//
// Ctrl+N, Ctrl+K, Ctrl+O and Ctrl+, are dsh shortcut defaults on Linux Web via
// scripts/patch-linux-shortcuts.mjs, so Settings edits them. Ctrl+B stays here
// while it is the default: the message box consumes Ctrl+B as bold before dsh's
// shortcut service sees it. A custom binding in Settings changes the button's
// aria-keyshortcuts and is left to the shortcut service.
//
// Type-to-focus, paste-to-composer (Ctrl+V, Ctrl+Shift+V) and approval focus
// (a new approval takes focus once; Ctrl+Shift+A returns to it) live in the
// dsh-linux client bundle so the official desktop app gets them too. The shell
// still sets window.__dshLinuxTypeToFocus for the DSH and tray menu switch.
export const installPageKeysScript = `(() => {
  if (window.__dshLinuxPageKeys) return
  window.__dshLinuxPageKeys = true
  const only = (event, code, shift) => event.ctrlKey && event.shiftKey === shift && !event.altKey && !event.metaKey && event.code === code
  const inDialog = (el) => el instanceof Element && !!el.closest('[role=dialog],[role=menu],[role=listbox]')
  window.addEventListener('keydown', (event) => {
    if (only(event, 'KeyB', false)) {
      const toggle = document.querySelector('[data-sidebar-toggle]')
      if (toggle?.getAttribute('aria-keyshortcuts') !== 'Control+B' || inDialog(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      // Holding the chord must not toggle the sidebar repeatedly.
      if (!event.repeat) toggle.click()
    }
  }, true)
})()`
