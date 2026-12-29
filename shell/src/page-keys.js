// Fallback page keys installed ahead of dsh's own key handlers.
//
// A new approval card takes keyboard focus once unless another editor or dialog
// is active; Ctrl+Shift+A returns to it.
// dsh answers Enter (allow once) and Esc (reject) only while the card has focus.
// Moving focus away does not retrigger auto-focus, so Enter outside the card is safe.
//
// Ctrl+N, Ctrl+K, Ctrl+O and Ctrl+, are dsh shortcut defaults on Linux Web via
// scripts/patch-linux-shortcuts.mjs, so Settings edits them. Ctrl+B stays here
// while it is the default: the message box consumes Ctrl+B as bold before dsh's
// shortcut service sees it. A custom binding in Settings changes the button's
// aria-keyshortcuts and is left to the shortcut service.
//
// Type-to-focus and paste-to-composer (Ctrl+V, Ctrl+Shift+V) live in the
// dsh-linux client bundle so the official desktop app gets them too. The shell
// still sets window.__dshLinuxTypeToFocus for the DSH and tray menu switch.
export const installPageKeysScript = `(() => {
  if (window.__dshLinuxPageKeys) return
  window.__dshLinuxPageKeys = true
  const only = (event, code, shift) => event.ctrlKey && event.shiftKey === shift && !event.altKey && !event.metaKey && event.code === code
  const inDialog = (el) => el instanceof Element && !!el.closest('[role=dialog],[role=menu],[role=listbox]')
  const typing = (el) => el instanceof Element && (el.isContentEditable || !!el.closest('input,textarea,select'))
  const approvalSelector = '[data-approval-key]:not([aria-busy="true"]) [data-approval-scroll]'
  const focusApproval = (target) => {
    target.scrollIntoView({ block: 'nearest' })
    target.focus()
  }
  const focusedApprovals = new WeakSet()
  const focusNewApproval = () => {
    const target = document.querySelector(approvalSelector)
    if (!target || focusedApprovals.has(target)) return
    focusedApprovals.add(target)
    const active = document.activeElement
    if (inDialog(active) || (typing(active) && active.getClientRects().length)) return
    focusApproval(target)
  }
  new MutationObserver(focusNewApproval).observe(document.body, { childList: true, subtree: true })
  focusNewApproval()
  window.addEventListener('keydown', (event) => {
    if (only(event, 'KeyB', false)) {
      const toggle = document.querySelector('[data-sidebar-toggle]')
      if (toggle?.getAttribute('aria-keyshortcuts') !== 'Control+B' || inDialog(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      // Holding the chord must not toggle the sidebar repeatedly.
      if (!event.repeat) toggle.click()
      return
    }
    if (!only(event, 'KeyA', true)) return
    if (inDialog(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    const target = document.querySelector(approvalSelector)
    if (target) focusApproval(target)
  }, true)
})()`
